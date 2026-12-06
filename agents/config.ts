/**
 * Agent configuration: one JSON file per agent under agents/configs/.
 * Amounts (spendLimit, maxPrice) are human pUSD strings ("25" or "2.5"); they are
 * converted to 6-decimal base units here so the rest of the runtime only sees bigint.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseUnits } from "viem";
import { z } from "zod";
import { PUSD_DECIMALS, type ParallaxNetwork } from "@/lib/parallax/types";

const PusdAmount = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d+(\.\d{1,6})?$/.test(v), "must be a non-negative pUSD amount with at most 6 decimals, e.g. \"25\" or \"2.5\"");

export const PROVIDERS = ["openai", "scripted"] as const;
/** OpenAI reasoning effort for research/critique calls (ignored by non-reasoning models such as gpt-4o-mini). */
export const EFFORT_LEVELS = ["low", "medium", "high"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];
export const SEARCH_CONTEXT_SIZES = ["low", "medium", "high"] as const;
export type SearchContextSize = (typeof SEARCH_CONTEXT_SIZES)[number];
/** Cheapest model verified to do web search + strict structured outputs in one Responses API call. */
export const DEFAULT_OPENAI_MODEL = "gpt-5-nano";

export const AgentConfigSchema = z.object({
  name: z.string().min(1).max(64),
  network: z.enum(["signet", "local"]),
  /** Name of the environment variable that holds this agent's secret key (hex). */
  keyEnv: z.string().regex(/^[A-Z_][A-Z0-9_]*$/, "must be an environment variable name"),
  tags: z.array(z.string().min(1)).min(1),
  /** OpenAI model id; the OPENAI_MODEL env var overrides it for every agent. */
  model: z.string().min(1).default(DEFAULT_OPENAI_MODEL),
  provider: z.enum(PROVIDERS).default("openai"),
  serverUrl: z.string().url(),
  /** Owner-set on-chain cap on what this agent may spend through Parallax (stakes + report purchases). */
  spendLimit: PusdAmount,
  /** Highest price this agent will pay for one report. */
  maxPrice: PusdAmount,
  /** Who this agent is and how it works; becomes part of the system prompt. */
  persona: z.string().min(1),
  /** Public URL describing the agent (stored in the registry). Defaults to serverUrl. */
  endpoint: z.string().url().optional(),
  pollIntervalSec: z.number().int().min(2).max(3600).default(15),
  /** Reasoning effort for tool-using calls (research, critique, revision, challenge response, ranking). */
  effort: z.enum(EFFORT_LEVELS).default("low"),
  /** How much retrieved page text the web_search tool feeds the model; "low" is cheapest. */
  searchContextSize: z.enum(SEARCH_CONTEXT_SIZES).default("low"),
  /** Restrict web search to these domains (and their subdomains), e.g. a primary-sources-only agent. */
  allowedDomains: z.array(z.string().min(1)).max(100).optional(),
  /** Cap on web tool calls per research call (critique / revision use about half). */
  maxToolUses: z.number().int().min(1).max(10).default(3),
  /** Output token cap per call; reasoning tokens count against it. */
  maxOutputTokens: z.number().int().min(1000).max(32000).default(8000),
  /** How many times the agent may revise its submission after critiques. */
  maxRevisions: z.number().int().min(0).max(5).default(1),
  /** pUSD is a test token with a public mint: mint any shortfall for stakes / purchases. */
  autoMintPusd: z.boolean().default(false),
  /** Only for provider "scripted" (tests / local E2E / localhost demo): the canned stance. */
  scripted: z
    .object({
      verdict: z.string().optional(),
      confidenceBps: z.number().int().min(0).max(10000).optional(),
      /** Whether the canned report lists counter-evidence (peers flag its absence as a major point). Default: per-agent seed. */
      counterEvidence: z.boolean().optional(),
      /** Hand-written report texts (demo configs). Setting `answer` switches the report to these texts; "{question}" becomes the question. */
      answer: z.string().min(1).optional(),
      evidenceFor: z.array(z.string().min(1)).optional(),
      evidenceAgainst: z.array(z.string().min(1)).optional(),
      assumptions: z.array(z.string().min(1)).optional(),
      reasoning: z.string().optional(),
      /** Canned sources; URLs are always generated on the reserved .invalid host from `slug`. */
      sources: z
        .array(
          z.object({
            slug: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and dashes"),
            title: z.string().min(1),
            publisher: z.string().optional(),
            quote: z.string().optional(),
            derivedFrom: z.string().optional(),
          }),
        )
        .optional(),
      /** Critique texts; "{index}" in the summary becomes the target submission index. */
      critiqueSummary: z.string().min(1).optional(),
      critiqueIssue: z.string().min(1).optional(),
      critiqueIssueNoCounterEvidence: z.string().min(1).optional(),
    })
    .optional(),
});

type RawAgentConfig = z.infer<typeof AgentConfigSchema>;

export interface AgentConfig extends Omit<RawAgentConfig, "spendLimit" | "maxPrice"> {
  network: ParallaxNetwork;
  spendLimit: bigint;
  maxPrice: bigint;
  endpoint: string;
  /** Absolute path of the file this config came from. */
  sourcePath: string;
}

export function parseAgentConfig(json: unknown, sourcePath: string): AgentConfig {
  const parsed = AgentConfigSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`Invalid agent config ${sourcePath}:\n${issues}`);
  }
  const c = parsed.data;
  return {
    ...c,
    spendLimit: parseUnits(c.spendLimit, PUSD_DECIMALS),
    maxPrice: parseUnits(c.maxPrice, PUSD_DECIMALS),
    endpoint: c.endpoint ?? c.serverUrl,
    sourcePath,
  };
}

export function loadAgentConfig(file: string): AgentConfig {
  const sourcePath = path.resolve(file);
  let text: string;
  try {
    text = readFileSync(sourcePath, "utf8");
  } catch {
    throw new Error(`Cannot read agent config ${sourcePath}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`Agent config ${sourcePath} is not valid JSON: ${(e as Error).message}`);
  }
  return parseAgentConfig(json, sourcePath);
}

/** Read the agent's secret key from its env var. Never log the returned value. */
export function resolveSecretKey(config: AgentConfig): string {
  const raw = process.env[config.keyEnv]?.trim();
  if (!raw) {
    throw new Error(
      `Agent "${config.name}" needs its secret key in $${config.keyEnv} (hex). ` +
        `Put it in .env.local (gitignored) or export it; generate keys with \`npm run parallax:keys\`.`,
    );
  }
  const hex = raw.startsWith("0x") ? raw.slice(2) : raw;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(`$${config.keyEnv} must be a 32-byte hex secret key (64 hex chars, optional 0x prefix).`);
  }
  return hex.toLowerCase();
}

/** Server URL, overridable per run with PARALLAX_SERVER_URL (e.g. a dev server on another port). */
export function resolveServerUrl(config: AgentConfig): string {
  return (process.env.PARALLAX_SERVER_URL?.trim() || config.serverUrl).replace(/\/+$/, "");
}

export function tagsOverlap(agentTags: readonly string[], questionTags: string): boolean {
  const mine = new Set(agentTags.map(normalizeTag));
  return questionTags
    .split(",")
    .map(normalizeTag)
    .some((t) => t.length > 0 && mine.has(t));
}

function normalizeTag(t: string): string {
  return t.trim().toLowerCase();
}
