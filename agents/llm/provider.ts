/**
 * What an agent's "brain" must do at each phase of a Parallax question.
 * The runner owns everything on-chain and around documents (ids, hashes, timestamps);
 * a provider only produces the research content.
 */
import type { ChallengeDoc, CritiqueDoc, CriteriaDoc, SubmissionReport } from "@/lib/parallax/types";

/** The research fields of a submission (everything the runner does not fill in). */
export type ResearchDraft = Pick<
  SubmissionReport,
  "verdict" | "confidenceBps" | "answer" | "evidenceFor" | "evidenceAgainst" | "assumptions" | "reasoning" | "sources"
>;

/** The content fields of a critique. */
export type CritiqueDraft = Pick<CritiqueDoc, "summary" | "points">;

export interface QuestionBrief {
  questionId: string;
  question: string;
  tags: string;
  /** Unix seconds: when commits close (research must finish before then). */
  commitDeadline: number;
}

/** Everything a provider knows about the question it is working on. */
export interface QuestionContext {
  question: QuestionBrief;
  /** The funder's published criteria (null if it could not be fetched / verified). */
  criteria: CriteriaDoc | null;
}

export interface PeerReport {
  /** Submission index on-chain. */
  index: number;
  report: SubmissionReport;
}

export interface Revision {
  report: ResearchDraft;
  /** What changed and why (published with the revision). */
  changeNote: string;
}

export interface ResearchProvider {
  /** Model id recorded in submissions, e.g. "gpt-5-nano". */
  readonly model: string;
  research(ctx: QuestionContext): Promise<ResearchDraft>;
  critique(target: PeerReport, own: SubmissionReport, ctx: QuestionContext): Promise<CritiqueDraft>;
  /** null = the critiques do not change the conclusion; keep the submission as is. */
  revise(own: SubmissionReport, critiquesReceived: CritiqueDoc[], ctx: QuestionContext): Promise<Revision | null>;
  /** Rank every report in `others` best first; returns their submission indexes. */
  rank(others: PeerReport[], ctx: QuestionContext): Promise<number[]>;
  respondToChallenge(own: SubmissionReport, challenge: ChallengeDoc, ctx: QuestionContext): Promise<Revision>;
}

/** Thrown when the model declines a request (a refusal output instead of the structured answer). */
export class ProviderRefusalError extends Error {
  constructor(
    readonly task: string,
    readonly category: string | null,
  ) {
    super(`The model declined the ${task} request${category ? ` (category: ${category})` : ""}.`);
    this.name = "ProviderRefusalError";
  }
}

/** Ranking must be a permutation of the peer indexes; anything else would revert on-chain. */
export function assertRanking(ranking: number[], others: PeerReport[]): number[] {
  const expected = new Set(others.map((o) => o.index));
  const seen = new Set<number>();
  for (const i of ranking) {
    if (!expected.has(i) || seen.has(i)) throw new Error(`Invalid ranking ${JSON.stringify(ranking)}: expected a permutation of [${[...expected].join(", ")}]`);
    seen.add(i);
  }
  if (seen.size !== expected.size) throw new Error(`Invalid ranking ${JSON.stringify(ranking)}: must rank all of [${[...expected].join(", ")}]`);
  return ranking;
}
