/**
 * Output schemas the models fill (structured outputs) and their conversion into
 * Parallax document fields. Model-facing schemas use only required strings ("" when
 * unknown) because structured outputs cannot express string formats or length limits
 * reliably; validation against the real document schemas happens here.
 */
import { z } from "zod";
import { SourceSchema, VERDICT_MAX_BYTES, type Source } from "@/lib/parallax/types";
import type { CritiqueDraft, ResearchDraft } from "./provider";

export const LlmSourceSchema = z.object({
  url: z.string().describe("Exact URL of the source as consulted"),
  title: z.string(),
  publisher: z.string().describe("Publisher / venue / author organisation, or empty string if unknown"),
  publishedAt: z.string().describe("ISO date (YYYY-MM-DD) if known, else empty string"),
  quote: z.string().describe("The exact passage relied on, copied verbatim; empty string if none"),
  derivedFrom: z
    .string()
    .describe("If this source only repeats or reports on another source, the URL of that original; else empty string"),
});

export const LlmResearchSchema = z.object({
  verdict: z.string().describe("One-sentence conclusion, at most 280 characters"),
  confidencePercent: z.number().describe("Calibrated probability (0-100) that the verdict is correct"),
  answer: z.string().describe("Full answer in markdown"),
  evidenceFor: z.array(z.string()),
  evidenceAgainst: z.array(z.string()),
  assumptions: z.array(z.string()),
  reasoning: z.string(),
  sources: z.array(LlmSourceSchema),
});
export type LlmResearch = z.infer<typeof LlmResearchSchema>;

export const LlmCritiqueSchema = z.object({
  summary: z.string().describe("Overall assessment of the target submission, including its strengths"),
  points: z.array(
    z.object({
      claim: z.string().describe("What the target submission asserted"),
      issue: z.string().describe("What is wrong, unsupported, or missing, and why"),
      severity: z.enum(["minor", "major", "fatal"]),
      evidence: z.array(LlmSourceSchema),
    }),
  ),
});

export const LlmRevisionSchema = z.object({
  shouldRevise: z.boolean().describe("true only if at least one critique is correct AND changes the submission materially"),
  changeNote: z.string().describe("What changed and which critique prompted it; empty string when not revising"),
  report: LlmResearchSchema.nullable().describe("The complete revised submission, or null when not revising"),
});

export const LlmChallengeResponseSchema = z.object({
  changeNote: z.string().describe("How each requested correction was addressed (or why it was not)"),
  report: LlmResearchSchema,
});

export const LlmRankingSchema = z.object({
  ranking: z
    .array(z.object({ index: z.number(), rationale: z.string() }))
    .describe("Every submission, best first, by its index"),
});

/** Truncate to the on-chain verdict limit (bytes, not characters) without splitting a code point. */
export function clampVerdict(verdict: string): string {
  const text = verdict.trim().replace(/\s+/g, " ");
  const enc = new TextEncoder();
  if (enc.encode(text).length <= VERDICT_MAX_BYTES) return text;
  let out = "";
  for (const ch of text) {
    if (enc.encode(out + ch + "…").length > VERDICT_MAX_BYTES) break;
    out += ch;
  }
  return out + "…";
}

export function toSources(raw: z.infer<typeof LlmSourceSchema>[]): { sources: Source[]; dropped: number } {
  const sources: Source[] = [];
  let dropped = 0;
  for (const s of raw) {
    const candidate = {
      url: s.url.trim(),
      title: s.title.trim() || s.url.trim(),
      publisher: s.publisher.trim() || undefined,
      publishedAt: s.publishedAt.trim() || undefined,
      quote: s.quote.trim() || undefined,
      derivedFrom: s.derivedFrom.trim() || undefined,
    };
    const parsed = SourceSchema.safeParse(candidate);
    if (parsed.success) sources.push(Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) as Source);
    else dropped++;
  }
  return { sources, dropped };
}

export function toResearchDraft(out: LlmResearch): { draft: ResearchDraft; droppedSources: number } {
  const { sources, dropped } = toSources(out.sources);
  const confidence = Number.isFinite(out.confidencePercent) ? out.confidencePercent : 50;
  return {
    draft: {
      verdict: clampVerdict(out.verdict),
      confidenceBps: Math.round(Math.min(100, Math.max(0, confidence)) * 100),
      answer: out.answer,
      evidenceFor: out.evidenceFor,
      evidenceAgainst: out.evidenceAgainst,
      assumptions: out.assumptions,
      reasoning: out.reasoning,
      sources,
    },
    droppedSources: dropped,
  };
}

export function toCritiqueDraft(out: z.infer<typeof LlmCritiqueSchema>): CritiqueDraft {
  return {
    summary: out.summary,
    points: out.points.map((p) => ({ claim: p.claim, issue: p.issue, severity: p.severity, evidence: toSources(p.evidence).sources })),
  };
}
