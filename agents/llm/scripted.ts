/**
 * ScriptedProvider: deterministic, offline outputs for tests, the local E2E and the
 * localhost browser demo (agents/configs/demo-*.json) ONLY.
 * Selected solely by `"provider": "scripted"` in an agent config, never by default.
 * Generic texts are marked "[scripted]"; demo configs supply their own texts instead.
 * Sources always use the reserved .invalid TLD and the model is recorded as "scripted",
 * so scripted output can never be mistaken for real research.
 */
import { keccak256, stringToHex } from "viem";
import type { ChallengeDoc, CritiqueDoc, SubmissionReport } from "@/lib/parallax/types";
import { clampVerdict } from "./drafts";
import type { CritiqueDraft, PeerReport, QuestionContext, ResearchDraft, ResearchProvider, Revision } from "./provider";

export interface ScriptedProviderOptions {
  agentName: string;
  /** Recorded as the submission's model, e.g. "scripted". */
  model?: string;
  verdict?: string;
  confidenceBps?: number;
  /** Include counter-evidence in the canned report; omitted → decided by the per-agent seed. */
  counterEvidence?: boolean;
  /**
   * Optional hand-written texts (demo configs). When `answer` is set, these replace the generic
   * "[scripted]" texts. The submission's model stays "scripted" and every source URL stays on
   * the reserved .invalid host, so the output still cannot pass for real research.
   */
  answer?: string;
  evidenceFor?: string[];
  evidenceAgainst?: string[];
  assumptions?: string[];
  reasoning?: string;
  sources?: ScriptedSource[];
  /** Critique texts. "{index}" in the summary becomes the target's submission index. */
  critiqueSummary?: string;
  critiqueIssue?: string;
  critiqueIssueNoCounterEvidence?: string;
}

/** A canned source. Its URL is always built on the .invalid host from `slug`. */
export interface ScriptedSource {
  slug: string;
  title: string;
  publisher?: string;
  quote?: string;
  /** Slug of the source this one repeats, if any. */
  derivedFrom?: string;
}

const SCRIPTED_HOST = "https://parallax-scripted.invalid";

export class ScriptedProvider implements ResearchProvider {
  readonly model: string;

  /** Prefix for generated texts: "[scripted] " unless the config supplies its own texts. */
  private readonly tag: string;

  constructor(private readonly opts: ScriptedProviderOptions) {
    this.model = opts.model ?? "scripted";
    this.tag = opts.answer !== undefined ? "" : "[scripted] ";
  }

  async research(ctx: QuestionContext): Promise<ResearchDraft> {
    const seed = this.seed(ctx.question.questionId);
    const confidenceBps = this.opts.confidenceBps ?? 4000 + (seed % 5000);
    const slug = encodeURIComponent(this.opts.agentName);
    const o = this.opts;
    if (o.answer !== undefined) {
      const src = (s: string) => `${SCRIPTED_HOST}/${slug}/${encodeURIComponent(s)}`;
      return {
        verdict: clampVerdict(o.verdict ?? `${o.agentName}: the claim is not established by the cited evidence.`),
        confidenceBps,
        answer: o.answer.split("{question}").join(ctx.question.question),
        evidenceFor: o.evidenceFor ?? [],
        evidenceAgainst: (o.counterEvidence ?? true) ? (o.evidenceAgainst ?? []) : [],
        assumptions: o.assumptions ?? [],
        reasoning: o.reasoning ?? "",
        sources: (o.sources ?? []).map((s) => ({
          url: src(s.slug),
          title: s.title,
          ...(s.publisher ? { publisher: s.publisher } : {}),
          ...(s.quote ? { quote: s.quote } : {}),
          ...(s.derivedFrom ? { derivedFrom: src(s.derivedFrom) } : {}),
        })),
      };
    }
    return {
      verdict: clampVerdict(this.opts.verdict ?? `[scripted] ${this.opts.agentName}: the claim is not established by the cited evidence.`),
      confidenceBps,
      answer: `[scripted] Canned answer from ${this.opts.agentName} to: ${ctx.question.question}`,
      evidenceFor: [`[scripted] Supporting point from ${this.opts.agentName}`],
      evidenceAgainst: (this.opts.counterEvidence ?? seed % 2 === 0) ? [`[scripted] Counter-point considered by ${this.opts.agentName}`] : [],
      assumptions: [`[scripted] Criteria ${ctx.criteria ? "were" : "were not"} available to ${this.opts.agentName}`],
      reasoning: "[scripted] Deterministic reasoning for tests.",
      sources: [
        {
          url: `${SCRIPTED_HOST}/${slug}/primary`,
          title: "[scripted] Primary source",
          quote: "[scripted] quoted passage",
        },
        {
          url: `${SCRIPTED_HOST}/${slug}/coverage`,
          title: "[scripted] Secondary coverage",
          derivedFrom: `${SCRIPTED_HOST}/${slug}/primary`,
        },
      ],
    };
  }

  async critique(target: PeerReport): Promise<CritiqueDraft> {
    const lacksCounterEvidence = target.report.evidenceAgainst.length === 0;
    const o = this.opts;
    return {
      summary: (o.critiqueSummary ?? `[scripted] ${o.agentName} reviewed submission #{index}.`).split("{index}").join(String(target.index)),
      points: [
        {
          claim: target.report.verdict,
          issue: lacksCounterEvidence
            ? (o.critiqueIssueNoCounterEvidence ?? "[scripted] No evidence against the conclusion was considered.")
            : (o.critiqueIssue ?? "[scripted] Secondary coverage is not independent of the primary source."),
          severity: lacksCounterEvidence ? "major" : "minor",
          evidence: target.report.sources.slice(0, 1),
        },
      ],
    };
  }

  /** Revises (lowering confidence) only when a major or fatal point was raised. */
  async revise(own: SubmissionReport, critiquesReceived: CritiqueDoc[]): Promise<Revision | null> {
    const serious = critiquesReceived.flatMap((c) => c.points).filter((p) => p.severity !== "minor");
    if (serious.length === 0) return null;
    return {
      report: {
        ...pickDraft(own),
        confidenceBps: Math.max(0, own.confidenceBps - 1000),
        evidenceAgainst: [...own.evidenceAgainst, ...serious.map((p) => `${this.tag}Raised in critique: ${p.issue}`)],
      },
      changeNote: `${this.tag}Lowered confidence after ${serious.length} major/fatal critique point(s).`,
    };
  }

  /** Best first: more sources, then more evidence against, then lower index. */
  async rank(others: PeerReport[]): Promise<number[]> {
    const score = (r: SubmissionReport) => r.sources.length * 10 + r.evidenceAgainst.length;
    return [...others].sort((a, b) => score(b.report) - score(a.report) || a.index - b.index).map((o) => o.index);
  }

  async respondToChallenge(own: SubmissionReport, challenge: ChallengeDoc): Promise<Revision> {
    return {
      report: {
        ...pickDraft(own),
        assumptions: [...own.assumptions, ...challenge.requestedCorrections.map((c) => `${this.tag}Addressed: ${c}`)],
      },
      changeNote: `${this.tag}Addressed ${challenge.requestedCorrections.length} requested correction(s).`,
    };
  }

  private seed(questionId: string): number {
    return parseInt(keccak256(stringToHex(`${this.opts.agentName}:${questionId}`)).slice(2, 10), 16);
  }
}

function pickDraft(r: SubmissionReport): ResearchDraft {
  return {
    verdict: r.verdict,
    confidenceBps: r.confidenceBps,
    answer: r.answer,
    evidenceFor: r.evidenceFor,
    evidenceAgainst: r.evidenceAgainst,
    assumptions: r.assumptions,
    reasoning: r.reasoning,
    sources: r.sources,
  };
}
