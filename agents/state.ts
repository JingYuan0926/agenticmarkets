/**
 * Durable per-agent state (agents/.state/<agent>.json, gitignored).
 *
 * The commit-reveal scheme makes this file load-bearing: the salt and the exact
 * committed report exist nowhere else until reveal, so they are written to disk
 * BEFORE the commit transaction is sent. Every other field is a cache that lets a
 * restarted agent skip LLM calls it already paid for; on-chain state always wins.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Address, Hex } from "viem";
import type { CritiqueDoc, ParallaxNetwork, SubmissionReport } from "@/lib/parallax/types";
import type { ResearchDraft } from "./llm/provider";

export interface StoredReport {
  report: SubmissionReport;
  hash: Hex;
  /** Set once uploaded to the report server. */
  uri?: string;
}

export interface QuestionState {
  questionId: string;
  /** LLM research output, kept so a crash between research and commit does not re-run research. */
  draft?: ResearchDraft;
  /** The exact report + salt behind our on-chain commitment. */
  committed?: StoredReport & { salt: Hex };
  index?: number;
  revealed?: boolean;
  /** Our latest report (the committed one, or the latest revision / challenge response). */
  current?: StoredReport;
  /** A revision or challenge response whose transaction may or may not have landed. */
  pending?: StoredReport & { action: "revise" | "respondToChallenge" };
  /** Critiques we wrote, keyed by `${targetIndex}:${targetReportHash}`, so a failed upload/tx retries without a new LLM call. */
  critiqueDrafts: Record<string, CritiqueDoc>;
  /** Hashes of critiques of our submission that we already weighed for a revision. */
  consideredCritiques: Hex[];
  revisions: number;
  ranking?: number[];
  challengeResponded?: boolean;
  /** Final outcome already logged (finalized / cancelled). */
  closed?: boolean;
}

interface AgentStateFile {
  version: 1;
  agent: string;
  address?: Address;
  questions: Record<string, QuestionState>;
}

export function defaultStateDir(): string {
  const override = process.env.PARALLAX_AGENT_STATE_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(path.dirname(fileURLToPath(import.meta.url)), ".state");
}

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "agent";
}

export class AgentStateStore {
  readonly file: string;
  private data: AgentStateFile;

  constructor(agentName: string, dir: string = defaultStateDir()) {
    this.file = path.join(dir, `${slugify(agentName)}.json`);
    this.data = this.read(agentName);
  }

  private read(agentName: string): AgentStateFile {
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as AgentStateFile;
      if (parsed.version !== 1 || typeof parsed.questions !== "object") throw new Error("unsupported state version");
      return parsed;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, agent: agentName, questions: {} };
      throw new Error(`Agent state ${this.file} is unreadable (${(e as Error).message}); move it aside to start fresh.`);
    }
  }

  setAddress(address: Address): void {
    if (this.data.address && this.data.address.toLowerCase() !== address.toLowerCase()) {
      throw new Error(
        `Agent state ${this.file} belongs to ${this.data.address}, but the configured key is ${address}. ` +
          `Use the original key or move the state file aside.`,
      );
    }
    if (!this.data.address) {
      this.data.address = address;
      this.save();
    }
  }

  question(network: ParallaxNetwork, questionId: bigint): QuestionState {
    const key = `${network}:${questionId}`;
    let q = this.data.questions[key];
    if (!q) {
      q = { questionId: questionId.toString(), critiqueDrafts: {}, consideredCritiques: [], revisions: 0 };
      this.data.questions[key] = q;
    }
    return q;
  }

  /** The question's state if this agent has ever acted on it (does not create an entry). */
  peek(network: ParallaxNetwork, questionId: bigint): QuestionState | undefined {
    return this.data.questions[`${network}:${questionId}`];
  }

  /** Atomic write (temp file + rename) so a crash never leaves a half-written salt. */
  save(): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
