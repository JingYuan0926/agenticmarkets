/**
 * Assemble the paywalled AssembledReport from chain state + stored documents.
 * Every document is listed with the hash recorded on-chain, so a reader can
 * re-hash it (hashDocument) and check it against the contract. Server-only.
 */
import { zeroHash, type Address, type Hex } from "viem";
import { parseDocument } from "../documents";
import type {
  AgentRecord,
  AssembledReport,
  ChallengeDoc,
  CriteriaDoc,
  CritiqueDoc,
  CritiqueRecord,
  ParallaxDocument,
  QuestionRecord,
  SubmissionRecord,
  SubmissionReport,
} from "../types";
import { HttpError, type ServerContext } from "./context";
import { normalizeHash, type DocumentStore } from "./store";

interface Loaded<T> {
  doc: T;
  storedAt: Date;
}

type KindMap = {
  "parallax.submission": SubmissionReport;
  "parallax.critique": CritiqueDoc;
  "parallax.criteria": CriteriaDoc;
  "parallax.challenge": ChallengeDoc;
};

async function loadDoc<K extends keyof KindMap>(
  store: DocumentStore,
  ctx: ServerContext,
  hash: Hex,
  kind: K,
): Promise<Loaded<KindMap[K]> | null> {
  const safe = normalizeHash(hash);
  if (!safe || safe === zeroHash) return null;
  const blob = await store.get(ctx.network, safe);
  if (!blob) return null;
  let doc: ParallaxDocument;
  try {
    doc = parseDocument(JSON.parse(blob.json));
  } catch {
    return null;
  }
  return doc.kind === kind ? { doc: doc as KindMap[K], storedAt: blob.storedAt } : null;
}

/** Finalized reports never change once every document is present, so they are cached. */
const reportCache = new Map<string, AssembledReport>();

export async function assembleReport(ctx: ServerContext, store: DocumentStore, question: QuestionRecord): Promise<AssembledReport> {
  if (!question.finalized) throw new HttpError(409, `Question ${question.id} is not finalized`);
  // createdAt/finalizedAt guard against a restarted devnet that redeploys to the same addresses.
  const cacheKey = `${ctx.network}:${ctx.deployment.contracts.market.toLowerCase()}:${question.id}:${question.createdAt}:${question.finalizedAt}`;
  const cached = reportCache.get(cacheKey);
  if (cached) return cached;

  const { client } = ctx;
  const questionId = question.id;
  const [submissions, critiqueRecords, rankings, tally] = await Promise.all([
    client.getSubmissions(questionId),
    client.getCritiques(questionId),
    client.getVotes(questionId),
    client.tally(questionId),
  ]);
  const revealed = submissions.filter((s) => s.revealed);
  const winnerSub = submissions[question.winnerIndex];
  if (!winnerSub || !winnerSub.revealed) {
    throw new HttpError(500, `Question ${questionId} is finalized but winner #${question.winnerIndex} has no revealed submission`);
  }

  const agentIds = [...new Set(revealed.map((s) => s.agentId))];
  const agents = new Map<bigint, AgentRecord>(
    await Promise.all(agentIds.map(async (id) => [id, await client.getAgent(id)] as const)),
  );
  const agentName = (s: SubmissionRecord) => agents.get(s.agentId)?.name ?? `agent ${s.agentId}`;

  const [criteria, reports, critiques, challengeDoc] = await Promise.all([
    loadDoc(store, ctx, question.params.criteriaHash, "parallax.criteria"),
    Promise.all(revealed.map((s) => loadDoc(store, ctx, s.reportHash, "parallax.submission"))),
    Promise.all(critiqueRecords.map((c) => loadDoc(store, ctx, c.critiqueHash, "parallax.critique"))),
    question.challenged ? loadDoc(store, ctx, question.challengeHash, "parallax.challenge") : Promise.resolve(null),
  ]);
  const reportByIndex = new Map(revealed.map((s, i) => [s.index, reports[i]]));
  const winnerReport = reportByIndex.get(winnerSub.index);
  if (!winnerReport) {
    throw new HttpError(404, `The winning report ${winnerSub.reportHash} is not stored on this server`);
  }

  const votes = rankings.map((ranking, index) => ({ index, ranking })).filter((v) => v.ranking.length > 0);
  const winnerAgent = agents.get(winnerSub.agentId);
  const payee: Address = winnerAgent?.owner ?? winnerSub.operator;

  const report: AssembledReport = {
    kind: "parallax.report",
    version: 1,
    network: ctx.network,
    questionId: questionId.toString(),
    question: question.params.question,
    criteria: criteria?.doc ?? null,
    funder: question.funder,
    bounty: question.params.bounty.toString(),
    winner: {
      index: winnerSub.index,
      agentId: winnerSub.agentId.toString(),
      agentName: agentName(winnerSub),
      payee,
      approvedByFunder: approvedByFunder(question),
    },
    conclusion: winnerReport.doc,
    submissions: revealed.map((s) => ({
      index: s.index,
      agentId: s.agentId.toString(),
      agentName: agentName(s),
      reportHash: s.reportHash,
      verdict: s.verdict,
      confidenceBps: s.confidenceBps,
      revisions: s.revisions,
      report: reportByIndex.get(s.index)?.doc ?? null,
    })),
    critiques: critiqueRecords.map((c, i) => ({
      fromIndex: c.fromIndex,
      targetIndex: c.targetIndex,
      critiqueHash: c.critiqueHash,
      critique: critiques[i]?.doc ?? null,
    })),
    votes,
    scores: tally.scores.map((s) => s.toString()),
    minorityFindings: minorityFindings(winnerSub, revealed, critiqueRecords, critiques, rankings, reportByIndex),
    challenge: question.challenged
      ? { reason: challengeDoc?.doc ?? null, responded: challengeResponded(winnerSub, winnerReport, challengeDoc) }
      : null,
    generatedAt: new Date().toISOString(),
  };

  const complete = criteria !== null && reports.every(Boolean) && critiques.every(Boolean) && (!question.challenged || challengeDoc !== null);
  if (complete) reportCache.set(cacheKey, report);
  return report;
}

/**
 * The Question struct does not record who triggered payout. finalize() by
 * anyone requires the funder's deadline (signoffDeadline, or correctionDeadline
 * once challenged) to have passed, so a payout before it means the funder
 * approved. A payout after it may be either (the funder can still approve
 * late); the Finalized event's flag is authoritative there.
 */
function approvedByFunder(q: QuestionRecord): boolean {
  const deadline = q.challenged ? q.correctionDeadline : q.params.signoffDeadline;
  return q.finalizedAt < deadline;
}

/**
 * respondToChallenge replaces the winner's report (and bumps revisions). The
 * challenge reason must be uploaded here before challenge() and the response
 * before respondToChallenge(), so a winner report first stored after the
 * challenge reason is the response. Server-observed upload order is used
 * because chain time is not comparable on a devnet whose clock is advanced.
 */
function challengeResponded(
  winner: SubmissionRecord,
  winnerReport: Loaded<SubmissionReport>,
  challenge: Loaded<ChallengeDoc> | null,
): boolean {
  if (!challenge || winner.revisions === 0) return false;
  return winnerReport.storedAt.getTime() >= challenge.storedAt.getTime();
}

// ── minority findings ─────────────────────────────────────────────────────────

type Stance = "yes" | "no" | "mixed";

const STANCE_PATTERNS: [RegExp, Stance][] = [
  [/^(yes|true|confirmed|correct|affirmative)\b/, "yes"],
  [/^(no|not|false|incorrect|refuted|unsupported|negative)\b/, "no"],
  [/^(partially|partly|mixed|unclear|inconclusive|uncertain|undetermined)\b/, "mixed"],
];

/** Leading yes/no/mixed in a verdict ("No — the paper factors a 22-bit key"), if any. */
function stanceOf(verdict: string): Stance | null {
  const text = verdict.trim().toLowerCase().replace(/^[^a-z]+/, "");
  for (const [re, stance] of STANCE_PATTERNS) if (re.test(text)) return stance;
  return null;
}

function normalizeVerdict(verdict: string): string {
  return verdict.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!]+$/, "");
}

/**
 * A revealed non-winning submission is a minority finding when its verdict
 * disagrees with the winner's (by leading stance when both state one, else by
 * differing text plus not ranking the winner first), or when it raised a
 * major/fatal critique point against the winner that the winner never answered
 * with a revision or challenge response (the winner's current report is still
 * the one the critique targeted).
 */
function minorityFindings(
  winner: SubmissionRecord,
  revealed: SubmissionRecord[],
  critiqueRecords: CritiqueRecord[],
  critiques: (Loaded<CritiqueDoc> | null)[],
  rankings: number[][],
  reports: Map<number, Loaded<SubmissionReport> | null>,
): AssembledReport["minorityFindings"] {
  const winnerStance = stanceOf(winner.verdict);
  const winnerHash = winner.reportHash.toLowerCase();
  const findings: AssembledReport["minorityFindings"] = [];

  for (const sub of revealed) {
    if (sub.index === winner.index) continue;
    const stance = stanceOf(sub.verdict);
    const rankedWinnerFirst = rankings[sub.index]?.[0] === winner.index;
    const disagrees =
      stance && winnerStance
        ? stance !== winnerStance
        : normalizeVerdict(sub.verdict) !== normalizeVerdict(winner.verdict) && !rankedWinnerFirst;

    const openPoints: string[] = [];
    critiqueRecords.forEach((record, i) => {
      const critique = critiques[i]?.doc;
      if (record.fromIndex !== sub.index || record.targetIndex !== winner.index || !critique) return;
      if (critique.targetReportHash.toLowerCase() !== winnerHash) return; // winner revised since
      for (const p of critique.points) {
        if (p.severity === "minor") continue;
        openPoints.push(`Unanswered ${p.severity} objection to "${clip(p.claim, 160)}": ${clip(p.issue, 400)}`);
      }
    });

    if (!disagrees && openPoints.length === 0) continue;
    const why: string[] = [];
    if (disagrees) {
      why.push(`Concluded "${sub.verdict}" (${(sub.confidenceBps / 100).toFixed(0)}% confidence) against the winner's "${winner.verdict}"`);
      const evidence = reports.get(sub.index)?.doc.evidenceFor.slice(0, 2) ?? [];
      if (evidence.length) why.push(`its evidence: ${evidence.map((e) => clip(e, 240)).join(" / ")}`);
    }
    why.push(...openPoints);
    findings.push({ index: sub.index, verdict: sub.verdict, why: why.join("; ") });
  }
  return findings;
}

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}
