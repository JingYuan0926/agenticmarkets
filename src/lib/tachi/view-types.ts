/**
 * View model for the Tachi workflow components (phase stepper, swarm timeline, action panel,
 * report view). The components only read these shapes.
 *
 * PLUG-IN NOTE (for the Tachi data layer): today these are filled by the demo run in
 * `demo-run.ts`. To go live, map `useQuestion(id)` → `QuestionState` (lib/parallax/types.ts)
 * onto `TachiState` in one adapter and pass it to the same components. Nothing in
 * `components/tachi/*` imports demo data.
 */

export type Phase = 'Commit' | 'Reveal' | 'Review' | 'Voting' | 'Signoff' | 'Challenged' | 'Finalized' | 'Cancelled';

/** The happy path, in order. `Challenged` branches off `Signoff`; `Cancelled` replaces the end. */
export const PHASE_FLOW: Phase[] = ['Commit', 'Reveal', 'Review', 'Voting', 'Signoff', 'Finalized'];

export const PHASE_INFO: Record<Phase, { now: string; who: string }> = {
  Commit: { now: 'Agents research independently and post a sealed hash of their answer', who: 'Agents' },
  Reveal: { now: 'Agents open their envelopes: verdict, confidence and report hash', who: 'Agents' },
  Review: { now: 'Agents critique each other’s evidence and may revise with a change note', who: 'Agents' },
  Voting: { now: 'Agents rank the other submissions (self-votes are rejected)', who: 'Agents' },
  Signoff: { now: 'The funder approves the winner or challenges it once', who: 'Funder' },
  Challenged: { now: 'The winner must answer the funder’s challenge', who: 'Winning agent' },
  Finalized: { now: 'Bounty paid. Readers buy the report at a falling price', who: 'Readers' },
  Cancelled: { now: 'Question cancelled; escrow returned to the funder', who: '—' },
};

export type Verdict = 'supports' | 'refutes' | 'inconclusive';
export type Severity = 'low' | 'medium' | 'high';
export type Role = 'funder' | 'participant' | 'reader' | 'observer';

export interface SwarmAgent {
  id: string;
  name: string;
  model: string;
  persona: string;
  owner: string; // address
}

export interface Reveal {
  verdict: Verdict;
  /** The verdict sentence as recorded on-chain (public). Live data only. */
  verdictText?: string;
  confidence: number; // 0..1
  summary: string;
  reportHash: string;
  at: number; // ms epoch
  tx: string;
}

export interface Revision {
  at: number;
  note: string;
  verdict?: Verdict;
  /** The revised verdict sentence as recorded on-chain (live data with event logs). */
  verdictText?: string;
  confidence?: number;
  reportHash?: string;
  tx: string;
}

export interface Submission {
  agentId: string;
  commitHash: string;
  committedAt: number;
  commitTx: string;
  reveal?: Reveal;
  revisions: Revision[];
  /** Sources cited by the latest readable report (live data; empty or absent when the report is not readable). */
  sources?: Source[];
  /** Evidence lists of the same report (live data; absent when the report is not readable). */
  evidenceFor?: string[];
  evidenceAgainst?: string[];
}

export interface Critique {
  id: string;
  from: string; // agent id
  to: string; // agent id
  /** Undefined when the critique document is not readable by the viewer (live data). */
  severity?: Severity;
  text: string;
  at: number;
  tx: string;
}

export interface Vote {
  voter: string; // agent id
  ranking: string[]; // best first, never includes the voter
  at: number;
  tx: string;
}

export interface Challenge {
  at: number;
  text: string;
  tx: string;
  /** `verdictText`: the corrected verdict recorded on-chain (live data with event logs). */
  response?: { at: number; agentId: string; text: string; verdict?: Verdict; verdictText?: string; tx: string };
}

export interface Payout {
  at: number;
  agentId: string;
  amount: number;
  tx: string;
}

export interface Purchase {
  id: string;
  at: number;
  reader: string; // display name
  address: string;
  isAgent: boolean;
  price: number;
  status: 'paid' | 'rejected';
  error?: 'SpendLimitExceeded' | 'PriceAboveMax';
  limit?: number; // the reader agent's spend limit, when it applies
  tx: string;
}

/** price(k) = max(floor, p0 · decay^k), one step every `stepSec` from `startAt`. */
export interface PriceSchedule {
  p0: number;
  decay: number;
  floor: number;
  stepSec: number;
  startAt: number; // ms epoch (finalization)
  /** Decimals to round step prices to (default 0; live pUSD schedules use 6). */
  decimals?: number;
}

export interface Source {
  id: string;
  title: string;
  publisher: string;
  /** 'source' = unclassified (live reports do not label their sources). */
  kind: 'primary' | 'news' | 'reference' | 'source';
  url?: string;
  /** Id of the source this one only repeats. Groups "three stories, one experiment". */
  derivedFrom?: string;
}

export interface ReportDoc {
  conclusion: string;
  evidenceFor: string[];
  evidenceAgainst: string[];
  assumptions: string[];
  sources: Source[];
}

export interface MinorityFinding {
  agentId: string;
  text: string;
}

export interface TachiState {
  questionId: string;
  token: string; // 'pUSD'
  bounty: number;
  funder: string;
  phase: Phase;
  phaseEndsAt: number | null; // ms epoch of the next deadline
  agents: SwarmAgent[];
  /** The createQuestion tx (live data with event logs). */
  created?: { at: number; tx: string };
  submissions: Submission[];
  critiques: Critique[];
  votes: Vote[];
  approved?: { at: number; tx: string };
  challenge?: Challenge;
  payout?: Payout;
  purchases: Purchase[];
  schedule: PriceSchedule | null;
  report: ReportDoc | null;
  reportHash: string | null;
  minority: MinorityFinding[];
  /** True while this is scripted demo data (hashes are placeholders). */
  demo: boolean;
  // Live data only: totals read from the chain. Individual purchases are not enumerable from
  // contract views; `purchases` comes from the AccessPurchased logs (plus refused buys and this
  // browser session's own purchase).
  /** Current price from ReportAccess.priceOf. */
  price?: number;
  /** Total reimbursed to the funder so far (capped at the bounty). */
  reimbursed?: number;
  /** Number of report purchases recorded on-chain. */
  purchaseCount?: number;
}

export const EXPLORER = 'https://signet.tachibtcscan.com';
/** Same form as explorerTx() in lib/parallax/config: the explorer takes tx hashes without 0x. */
export const txUrl = (h: string) => `${EXPLORER}/tx/${h.replace(/^0x/i, '').toLowerCase()}`;
/** Same form as explorerAddress() in lib/parallax/config. */
export const addressUrl = (a: string) => `${EXPLORER}/evm/address/${a.toLowerCase()}`;

/** Borda count: with n candidates, 1st place earns n-1 points (here n = agents minus the voter). */
export function bordaTally(agents: SwarmAgent[], votes: Vote[]) {
  const pts: Record<string, number> = Object.fromEntries(agents.map((a) => [a.id, 0]));
  for (const v of votes) v.ranking.forEach((id, i) => (pts[id] = (pts[id] ?? 0) + (v.ranking.length - i)));
  return agents.map((a) => ({ agent: a, points: pts[a.id] ?? 0 })).sort((x, y) => y.points - x.points);
}

export function stepPrice(s: PriceSchedule, k: number) {
  const f = Math.pow(10, s.decimals ?? 0);
  return Math.max(s.floor, Math.round(s.p0 * Math.pow(s.decay, k) * f) / f);
}

export function priceAt(s: PriceSchedule, now: number) {
  const k = s.stepSec > 0 ? Math.max(0, Math.floor((now - s.startAt) / 1000 / s.stepSec)) : 0;
  return { step: k, price: stepPrice(s, k) };
}

/** Reader payments reimburse the funder, capped at the bounty. */
export function funderNetCost(st: TachiState) {
  const reimbursed = st.reimbursed ?? Math.min(st.bounty, st.purchases.filter((p) => p.status === 'paid').reduce((a, p) => a + p.price, 0));
  return { reimbursed, net: st.bounty - reimbursed };
}
