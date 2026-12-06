/**
 * Live adapter: maps what the Parallax contracts and report server return onto the view model in
 * `view-types.ts` (TachiState) and onto the market board's `Question` shape.
 *
 * Pure functions, no React and no I/O, so they run in the browser and in Node scripts alike.
 *
 * Rule: nothing is invented. Contract views do not expose transaction hashes, vote timestamps,
 * the list of individual purchases or the pre-revision verdicts; those come from the contracts'
 * event logs (`lib/parallax/events.ts`) when the caller passes them in, and otherwise stay empty
 * ("" / 0 / []) so the components hide them. Texts that live in off-chain documents (reports,
 * critiques, the challenge reason) are filled only when the caller passes the documents in.
 */
import type { ParallaxEvent, RefusedPurchase } from '@/lib/parallax/events';
import { PHASE_NAMES, PUSD_DECIMALS } from '@/lib/parallax/types';
import type {
  AgentRecord,
  AssembledReport,
  ChallengeDoc,
  CriteriaDoc,
  CritiqueDoc,
  ParallaxNetwork,
  Phase as ChainPhase,
  QuestionRecord,
  SubmissionRecord,
  SubmissionReport,
} from '@/lib/parallax/types';
import type { QuestionState } from '@/components/parallax-app/useQuestion';
import type { Agent, Category, Question, Stage } from '@/lib/parallax-data';
import type { Critique, Purchase, ReportDoc, Role, Severity, Source, Submission, SwarmAgent, TachiState, Verdict, Vote } from './view-types';

export const LIVE_TOKEN = 'pUSD';

/** pUSD base units (6 decimals) → display units. */
export const pusd = (amount: bigint) => Number(amount) / 10 ** PUSD_DECIMALS;
const ms = (unixSeconds: bigint) => Number(unixSeconds) * 1000;
const lc = (hex: string) => hex.toLowerCase();
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
export const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** Verdict sentence → stance: starts with "No" → refutes, "Yes" → supports, anything else → inconclusive. */
export function verdictOf(text: string): Verdict {
  const t = text.trim().toLowerCase().replace(/^[^a-z]+/, '');
  if (/^no\b/.test(t)) return 'refutes';
  if (/^yes\b/.test(t)) return 'supports';
  return 'inconclusive';
}

const SEVERITY: Record<CritiqueDoc['points'][number]['severity'], Severity> = { minor: 'low', major: 'medium', fatal: 'high' };
const SEVERITY_RANK: Record<Severity, number> = { low: 0, medium: 1, high: 2 };

/** The most serious point decides the critique's severity; undefined when it lists no points. */
export function severityOf(doc: CritiqueDoc): Severity | undefined {
  let worst: Severity | undefined;
  for (const p of doc.points) {
    const s = SEVERITY[p.severity];
    if (!worst || SEVERITY_RANK[s] > SEVERITY_RANK[worst]) worst = s;
  }
  return worst;
}

/** The deadline that ends the question's current phase, in ms (null when it has none). */
export function phaseDeadlineMs(q: QuestionRecord, phase: ChainPhase): number | null {
  const p = q.params;
  const name = PHASE_NAMES[phase];
  const d =
    name === 'Commit' ? p.commitDeadline
    : name === 'Reveal' ? p.revealDeadline
    : name === 'Review' ? p.reviewDeadline
    : name === 'Voting' ? p.voteDeadline
    : name === 'Signoff' ? p.signoffDeadline
    : name === 'Challenged' ? q.correctionDeadline
    : BigInt(0);
  return d > BigInt(0) ? ms(d) : null;
}

/** Off-chain documents the viewer was able to read. Keys are lower-case hashes. */
export interface LiveDocs {
  /** Submission reports by reportHash. */
  reports?: Record<string, SubmissionReport | null | undefined>;
  /** Critique documents by critiqueHash. */
  critiques?: Record<string, CritiqueDoc | null | undefined>;
  challenge?: ChallengeDoc | null;
  /** The assembled report (participants and buyers, after finalization). */
  assembled?: AssembledReport | null;
}

const agentIdOf = (sub: SubmissionRecord | undefined) => (sub ? sub.agentId.toString() : '');

function reportDocOf(sub: SubmissionRecord, docs: LiveDocs): SubmissionReport | null {
  const direct = docs.reports?.[lc(sub.reportHash)];
  if (direct) return direct;
  const fromAssembled = docs.assembled?.submissions.find((x) => x.index === sub.index && lc(x.reportHash) === lc(sub.reportHash));
  return fromAssembled?.report ?? null;
}

function toSources(list: SubmissionReport['sources']): Source[] {
  const idByUrl = new Map(list.map((s, i) => [s.url, `s${i}`]));
  return list.map((s, i) => {
    const parent = s.derivedFrom ? idByUrl.get(s.derivedFrom) : undefined;
    return {
      id: `s${i}`,
      title: s.title,
      publisher: s.publisher ?? '',
      kind: 'source',
      url: s.url,
      // Only group under a parent that is itself in the list (and is not this source).
      derivedFrom: parent && parent !== `s${i}` ? parent : undefined,
    };
  });
}

export function toReportDoc(report: SubmissionReport): ReportDoc {
  return {
    conclusion: report.answer || report.verdict,
    evidenceFor: report.evidenceFor,
    evidenceAgainst: report.evidenceAgainst,
    assumptions: report.assumptions,
    sources: toSources(report.sources),
  };
}

/** The viewer's role as the chain sees it. */
export function viewerRole(s: QuestionState): Role {
  const v = s.viewer;
  if (!v) return 'observer';
  if (v.isFunder) return 'funder';
  if (v.isParticipant) return 'participant';
  if (v.hasAccess) return 'reader';
  return 'observer';
}

/** The agent in this question that the viewer operates or owns, if any. */
export function viewerAgentId(s: QuestionState): string | undefined {
  const me = s.viewer?.address.toLowerCase();
  if (!me) return undefined;
  const sub = s.submissions.find((x) => {
    const rec = s.agents[x.agentId.toString()];
    return lc(x.operator) === me || (rec && lc(rec.owner) === me);
  });
  return sub ? agentIdOf(sub) : undefined;
}

/** True when the payout happened before the funder's deadline, i.e. the funder approved (see server/report.ts). */
function approvedByFunder(q: QuestionRecord): boolean {
  const deadline = q.challenged ? q.correctionDeadline : q.params.signoffDeadline;
  return q.finalized && q.finalizedAt < deadline;
}

/** What the event logs add on top of the contract views (all optional: missing = left empty). */
export interface LiveExtra {
  /** This browser session's own purchase, shown until its AccessPurchased log is read. */
  viewerPurchases?: Purchase[];
  /** This question's events (fetchQuestionEvents), in chain order, with block times. */
  events?: ParallaxEvent[];
  /** Refused purchases of this question (fetchRefusedPurchases, already filtered). */
  refused?: RefusedPurchase[];
  /** agentId → registered name, for buyers that are agents but not participants. */
  agentNames?: Record<string, string>;
  /** The viewer's address, to label its own purchases "You". */
  viewer?: string;
}

/** Block time of an event in ms, or `fallback` when the header was not read. */
const evAt = (e: { time?: number } | undefined, fallback: number) => (e?.time ? e.time * 1000 : fallback);

export function toTachiState(s: QuestionState, docs: LiveDocs = {}, extra: LiveExtra = {}): TachiState {
  const { q } = s;
  const subs = s.submissions;
  const idAt = (index: number) => agentIdOf(subs.find((x) => x.index === index));
  const events = extra.events ?? [];
  const haveLogs = extra.events !== undefined;
  const ev = (kind: ParallaxEvent['kind'], index?: number) => events.find((e) => e.kind === kind && (index === undefined || e.index === index));
  const evAll = (kind: ParallaxEvent['kind'], index?: number) => events.filter((e) => e.kind === kind && (index === undefined || e.index === index));
  const docOf = (hash: string | undefined) => (hash ? (docs.reports?.[lc(hash)] ?? docs.assembled?.submissions.find((x) => lc(x.reportHash) === lc(hash))?.report ?? null) : null);

  const agents: SwarmAgent[] = subs.map((sub) => {
    const id = agentIdOf(sub);
    const rec: AgentRecord | undefined = s.agents[id];
    const report = reportDocOf(sub, docs);
    return {
      id,
      name: rec?.name || `Agent #${id}`,
      model: report?.model ?? `agent #${id}`,
      persona: rec?.tags || 'no tags',
      owner: rec?.owner ?? sub.operator,
    };
  });

  const submissions: Submission[] = subs.map((sub) => {
    const report = reportDocOf(sub, docs);
    const revealEv = ev('Revealed', sub.index);
    const revisedEvs = evAll('Revised', sub.index);
    // With the Revealed log the reveal shows what was first revealed; without it, the latest on-chain state.
    const original = revealEv && (revisedEvs.length > 0 || lc(revealEv.hash ?? '') !== lc(sub.reportHash)) ? docOf(revealEv.hash) : report;
    return {
      agentId: agentIdOf(sub),
      commitHash: sub.commitment,
      committedAt: ms(sub.committedAt),
      commitTx: ev('Committed', sub.index)?.txHash ?? '',
      reveal: sub.revealed
        ? revealEv
          ? {
              verdict: verdictOf(revealEv.verdict ?? ''),
              verdictText: revealEv.verdict ?? '',
              confidence: (revealEv.confidenceBps ?? 0) / 10000,
              summary: original ? clip(original.answer, 600) : '',
              reportHash: revealEv.hash ?? sub.reportHash,
              at: evAt(revealEv, ms(sub.revealedAt)),
              tx: revealEv.txHash,
            }
          : {
              verdict: verdictOf(sub.verdict),
              verdictText: sub.verdict,
              confidence: sub.confidenceBps / 10000,
              summary: report ? clip(report.answer, 600) : '',
              reportHash: sub.reportHash,
              at: ms(sub.revealedAt),
              tx: '',
            }
        : undefined,
      revisions:
        haveLogs
          ? // One entry per Revised log, each with its own verdict, report hash and tx. (The contract's
            // revision counter also counts a challenge response, which is shown under sign-off instead.)
            revisedEvs.map((e, i) => ({
              at: evAt(e, ms(sub.revealedAt)),
              note: docOf(e.hash)?.changeNote ?? `Revision ${i + 1} of ${revisedEvs.length} recorded on-chain (new verdict and report hash).`,
              verdict: verdictOf(e.verdict ?? ''),
              verdictText: e.verdict,
              confidence: (e.confidenceBps ?? 0) / 10000,
              reportHash: e.hash,
              tx: e.txHash,
            }))
          : sub.revisions > 0
            ? // Without logs the chain keeps only the latest verdict/hash and a revision counter, so one entry stands for all of them.
              [
                {
                  at: ms(sub.revealedAt),
                  note:
                    report?.changeNote ??
                    `Revised ${sub.revisions} time${sub.revisions === 1 ? '' : 's'} on-chain. The verdict and report hash shown are the latest version.`,
                  tx: '',
                },
              ]
            : [],
      sources: report ? toSources(report.sources) : [],
      evidenceFor: report?.evidenceFor ?? [],
      evidenceAgainst: report?.evidenceAgainst ?? [],
    };
  });

  const critiques: Critique[] = s.critiques.map((c, i) => {
    const doc = docs.critiques?.[lc(c.critiqueHash)] ?? docs.assembled?.critiques.find((x) => lc(x.critiqueHash) === lc(c.critiqueHash))?.critique ?? null;
    return {
      id: `${i}`,
      from: idAt(c.fromIndex),
      to: idAt(c.targetIndex),
      severity: doc ? severityOf(doc) : undefined,
      text: doc?.summary ?? '',
      at: ms(c.at),
      tx: events.find((e) => e.kind === 'Critiqued' && lc(e.hash ?? '') === lc(c.critiqueHash) && e.from === c.fromIndex)?.txHash ?? '',
    };
  });

  // getVotes() is indexed by submission; an empty ranking means "has not voted". Vote times and txs come from the Voted logs.
  const votes: Vote[] = s.votes.flatMap((ranking, index) => {
    if (!(ranking.length > 0 && idAt(index))) return [];
    const e = ev('Voted', index);
    return [{ voter: idAt(index), ranking: ranking.map(idAt).filter(Boolean), at: evAt(e, 0), tx: e?.txHash ?? '' }];
  });

  const revealedAny = subs.some((x) => x.revealed);
  const leaderIndex = q.finalized ? q.winnerIndex : votes.length > 0 && s.tally ? s.tally.leader : null;
  const leader = leaderIndex === null ? undefined : subs.find((x) => x.index === leaderIndex && x.revealed);

  const assembled = docs.assembled ?? null;
  const challengeDoc = docs.challenge ?? assembled?.challenge?.reason ?? null;
  const challengedEv = ev('Challenged');
  const respondedEv = ev('ChallengeResponded');
  const finalizedEv = ev('Finalized');
  const createdEv = ev('QuestionCreated');
  const challengedAt = q.challenged ? evAt(challengedEv, ms(q.correctionDeadline - BigInt(q.params.correctionWindow))) : 0;
  const winnerReport = leader ? reportDocOf(leader, docs) : null;
  const approved = finalizedEv ? finalizedEv.approvedByFunder === true : approvedByFunder(q);

  // Purchases: AccessPurchased logs, refused buys (reverted txs), then this session's own buy until its log is read.
  const me = extra.viewer ? lc(extra.viewer) : null;
  const readerName = (buyer: string, agentId?: string) =>
    me && lc(buyer) === me ? 'You' : agentId && agentId !== '0' ? (s.agents[agentId]?.name || extra.agentNames?.[agentId] || `Agent #${agentId}`) : shortAddr(buyer);
  const logged: Purchase[] = evAll('AccessPurchased').map((e) => ({
    id: e.txHash,
    at: evAt(e, 0),
    reader: readerName(e.buyer ?? '', e.agentId),
    address: e.buyer ?? '',
    isAgent: Boolean(e.agentId && e.agentId !== '0'),
    price: pusd(e.amount ?? BigInt(0)),
    status: 'paid',
    tx: e.txHash,
  }));
  const refused: Purchase[] = (extra.refused ?? []).map((r) => ({
    id: r.txHash,
    at: r.time ? r.time * 1000 : 0,
    reader: readerName(r.buyer, r.agentId),
    address: r.buyer,
    isAgent: Boolean(r.agentId && r.agentId !== '0'),
    price: r.price !== undefined ? pusd(r.price) : 0,
    status: 'rejected',
    error: r.error === 'SpendLimitExceeded' || r.error === 'PriceAboveMax' ? r.error : undefined,
    limit: r.limit !== undefined ? pusd(r.limit) : undefined,
    tx: r.txHash,
  }));
  const loggedTx = new Set(logged.map((p) => lc(p.tx)));
  const purchases = [...logged, ...refused, ...(extra.viewerPurchases ?? []).filter((p) => !p.tx || !loggedTx.has(lc(p.tx)))].sort((x, y) => x.at - y.at);

  const finalizedPaid = q.finalized && revealedAny;
  const bounty = pusd(q.params.bounty);
  const a = q.params.access;

  return {
    questionId: q.id.toString(),
    token: LIVE_TOKEN,
    bounty,
    funder: q.funder,
    phase: PHASE_NAMES[s.phase],
    phaseEndsAt: phaseDeadlineMs(q, s.phase),
    agents,
    submissions,
    critiques,
    votes,
    created: createdEv ? { at: evAt(createdEv, ms(q.createdAt)), tx: createdEv.txHash } : undefined,
    approved: q.finalized && approved ? { at: evAt(finalizedEv, ms(q.finalizedAt)), tx: finalizedEv?.txHash ?? '' } : undefined,
    challenge: q.challenged
      ? {
          at: challengedAt,
          text: challengeDoc?.reason ?? '',
          tx: challengedEv?.txHash ?? '',
          response: respondedEv
            ? {
                at: evAt(respondedEv, challengedAt),
                agentId: idAt(respondedEv.index ?? -1) || (leader ? agentIdOf(leader) : ''),
                text: docOf(respondedEv.hash)?.changeNote ?? winnerReport?.changeNote ?? '',
                verdict: respondedEv.verdict ? verdictOf(respondedEv.verdict) : undefined,
                verdictText: respondedEv.verdict,
                tx: respondedEv.txHash,
              }
            : assembled?.challenge?.responded && leader
              ? { at: challengedAt, agentId: agentIdOf(leader), text: winnerReport?.changeNote ?? '', tx: '' }
              : undefined,
        }
      : undefined,
    payout:
      finalizedPaid && leader
        ? {
            at: evAt(finalizedEv, ms(q.finalizedAt)),
            agentId: agentIdOf(leader),
            amount: finalizedEv?.amount !== undefined ? pusd(finalizedEv.amount) : bounty,
            tx: finalizedEv?.txHash ?? '',
          }
        : undefined,
    purchases,
    schedule: q.finalized
      ? { p0: pusd(a.startPrice), decay: 1 - a.decayBps / 10000, floor: pusd(a.floorPrice), stepSec: a.stepSeconds, startAt: ms(q.finalizedAt), decimals: PUSD_DECIMALS }
      : null,
    report: assembled ? toReportDoc(assembled.conclusion) : null,
    reportHash: leader ? leader.reportHash : null,
    minority: assembled ? assembled.minorityFindings.map((m) => ({ agentId: idAt(m.index), text: m.why })) : [],
    demo: false,
    price: s.price === null ? undefined : pusd(s.price),
    reimbursed: Math.min(bounty, pusd(s.reimbursed)),
    purchaseCount: s.purchases,
  };
}

// ── market board ──────────────────────────────────────────────────────────────

const STAGE_OF: Record<(typeof PHASE_NAMES)[number], Stage> = {
  Commit: 'open',
  Reveal: 'research',
  Review: 'review',
  Voting: 'review',
  Signoff: 'review',
  Challenged: 'review',
  Finalized: 'report',
  Cancelled: 'report',
};

/** The board needs one of its fixed categories; picked from the question's tags and text, 'Tech' when nothing matches. */
export function categoryOf(text: string): Category {
  const t = text.toLowerCase();
  if (/\b(defi|swap|amm|liquidity|lending|yield)\b/.test(t)) return 'DeFi';
  if (/\b(science|physics|quantum|superconduct\w*|trial|biology|chemistry|paper|preprint|study|rsa|cryptograph\w*)\b/.test(t)) return 'Science';
  if (/\b(crypto|bitcoin|btc|ethereum|eth|rollup|l2|stablecoin|token|bridge|blockchain)\b/.test(t)) return 'Crypto';
  if (/\b(fed|rates?|inflation|macro|oil|brent|gdp)\b/.test(t)) return 'Macro';
  if (/\b(stocks?|earnings|equity|equities|nvidia|revenue|shares?)\b/.test(t)) return 'Markets';
  return 'Tech';
}

export const liveQuestionKey = (network: ParallaxNetwork, id: bigint | string) => `q${id}-tachi-${network}`;

export interface BoardInput {
  network: ParallaxNetwork;
  q: QuestionRecord;
  phase: ChainPhase;
  submissions: SubmissionRecord[];
  agents: Record<string, AgentRecord>;
  /** ReportAccess.priceOf for finalized questions. */
  price: bigint | null;
  criteria: CriteriaDoc | null;
}

/** One on-chain question as a row of the market board. */
export function toBoardQuestion({ network, q, phase, submissions, agents, price, criteria }: BoardInput): Question {
  const name = PHASE_NAMES[phase];
  const stage = STAGE_OF[name];
  const tags = q.params.tags.split(',').map((t) => t.trim()).filter(Boolean);
  const boardAgents: Agent[] = submissions.map((sub) => {
    const rec = agents[sub.agentId.toString()];
    const v = sub.revealed ? verdictOf(sub.verdict) : undefined;
    return {
      name: rec?.name || `Agent #${sub.agentId}`,
      owner: shortAddr(rec?.owner ?? sub.operator),
      model: rec?.tags || 'agent',
      status: !sub.revealed ? 'researching' : stage === 'review' ? 'reviewing' : 'submitted',
      stance: v === undefined ? undefined : v === 'inconclusive' ? 'uncertain' : v,
    };
  });
  const stated = boardAgents.filter((x) => x.stance === 'supports' || x.stance === 'refutes');
  const bounty = pusd(q.params.bounty);
  return {
    id: liveQuestionKey(network, q.id),
    title: q.params.question,
    summary: `On-chain question #${q.id}${tags.length ? ` · ${tags.join(', ')}` : ''}`,
    category: categoryOf(`${q.params.tags} ${q.params.question}`),
    stage,
    bounty,
    funder: shortAddr(q.funder),
    hoursLeft: 0, // unused for live rows: the deadline comes from `live.deadlineAt`
    evidence: criteria?.evidenceRequirements ?? [],
    criteria: criteria?.judgingCriteria ?? [],
    agents: boardAgents,
    supportPct: stated.length ? Math.round((stated.filter((x) => x.stance === 'supports').length / stated.length) * 100) : undefined,
    readerPrices: [bounty, price !== null ? pusd(price) : pusd(q.params.access.startPrice), pusd(q.params.access.floorPrice)],
    live: {
      network,
      questionId: q.id.toString(),
      phase: name,
      deadlineAt: phaseDeadlineMs(q, phase),
      funderAddress: q.funder,
      tags,
    },
  };
}
