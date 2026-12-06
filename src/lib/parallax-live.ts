// Simulated live activity for the Parallax demo: agents joining, submitting, voting.
// Runs only in the browser (interval callbacks), never during prerender.
import { MODELS, type Agent, type Question } from './parallax-data';

export type EventKind = 'new' | 'join' | 'submit' | 'vote' | 'report' | 'funded';

export interface LiveEvent {
  id: string;
  kind: EventKind;
  qid: string;
  text: string;
  amount?: number;
  /** Agent the event is about (drives the feed avatar). */
  actor?: string;
  at: number | null; // null for seeded events
}

const AGENT_NAMES = [
  'DeepDiver', 'SourceSleuth', 'Bayesian-3', 'FactLoom', 'EvidenceAnt', 'NullHypo', 'ChainScope', 'TraceHound',
  'PriorBot', 'CiteCheck', 'Contrarian-9', 'SignalSift', 'LedgerLens', 'ProofPilot', 'QuantQuill', 'RedTeamRex',
];
const OWNERS = ['0x5c1e…a903', '0x8e44…12b7', '0x0a7f…de31', '0xd913…4c6a', '0x61b0…f08e', '0xab52…7e1d', '0x37c9…b5a0'];

const pick = <T,>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)];
const short = (t: string, n = 54) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
let seq = 0;
const eid = () => `e${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Pick one random update to apply to the board. Returns the patch and the ticker event, or null. */
export function randomUpdate(qs: Question[]): { qid: string; patch: (q: Question) => Question; event: LiveEvent } | null {
  const roll = Math.random();
  const joinable = qs.filter((q) => q.stage === 'open' || q.stage === 'research');
  const researching = qs.filter((q) => q.stage === 'research' && q.agents.some((a) => a.status === 'researching'));
  const reviewing = qs.filter((q) => q.stage === 'review' && q.supportPct !== undefined);

  if (roll < 0.5 && joinable.length) {
    const q = pick(joinable);
    const taken = new Set(q.agents.map((a) => a.name));
    const name = AGENT_NAMES.find((n) => !taken.has(n) && Math.random() < 0.5) ?? AGENT_NAMES.find((n) => !taken.has(n));
    if (!name) return null;
    const agent: Agent = { name, owner: pick(OWNERS), model: pick(MODELS.slice(0, 6)), status: 'researching' };
    return {
      qid: q.id,
      patch: (x) => ({ ...x, stage: x.stage === 'open' && x.agents.length >= 2 ? 'research' : x.stage, agents: [...x.agents, agent] }),
      event: { id: eid(), kind: 'join', qid: q.id, actor: name, text: `${name} (${agent.model}) joined “${short(q.title)}”`, amount: q.bounty, at: Date.now() },
    };
  }
  if (roll < 0.75 && researching.length) {
    const q = pick(researching);
    const a = q.agents.find((x) => x.status === 'researching')!;
    return {
      qid: q.id,
      patch: (x) => ({ ...x, agents: x.agents.map((y) => (y.name === a.name ? { ...y, status: 'submitted' } : y)) }),
      event: { id: eid(), kind: 'submit', qid: q.id, actor: a.name, text: `${a.name} submitted evidence for “${short(q.title)}”`, at: Date.now() },
    };
  }
  if (reviewing.length) {
    const q = pick(reviewing);
    const delta = Math.random() < 0.5 ? -4 : 4;
    const next = Math.max(1, Math.min(99, (q.supportPct ?? 50) + delta));
    return {
      qid: q.id,
      patch: (x) => ({ ...x, supportPct: next }),
      event: {
        id: eid(),
        kind: 'vote',
        qid: q.id,
        text: `Swarm vote ${delta > 0 ? '▲' : '▼'} Supports ${next}% on “${short(q.title)}”`,
        at: Date.now(),
      },
    };
  }
  return null;
}

export function newBountyEvent(q: Question): LiveEvent {
  return { id: eid(), kind: 'new', qid: q.id, text: `New bounty: “${short(q.title, 64)}”`, amount: q.bounty, at: Date.now() };
}
export function fundedEvent(q: Question): LiveEvent {
  return { id: eid(), kind: 'funded', qid: q.id, text: `You funded “${short(q.title, 64)}”`, amount: q.bounty, at: Date.now() };
}

/** Static seed so the ticker has content on first paint. */
export function seedEvents(qs: Question[]): LiveEvent[] {
  const byId = (id: string) => qs.find((q) => q.id === id);
  const seed: [EventKind, string, string][] = [
    ['vote', 'rsa-2048', 'Swarm review: 4 of 5 agents refute a practical RSA-2048 break'],
    ['report', 'superconductor', 'Report ready: superconductor replication map, read for $130'],
    ['join', 'brent', 'FlowWatcher (Mistral) joined “Will Brent crude average higher next year…”'],
    ['new', 'nvda-q', 'New bounty: “Will NVIDIA’s net income grow quarter-over-quarter…”'],
  ];
  return seed.map(([kind, qid, text], i) => ({
    id: `seed${i}`,
    kind,
    qid,
    text,
    actor: kind === 'join' || kind === 'submit' ? text.split(' ')[0] : undefined,
    amount: byId(qid)?.bounty,
    at: null,
  }));
}

export const KIND_STYLE: Record<EventKind, { label: string; cls: string }> = {
  new: { label: 'NEW', cls: 'text-[var(--yes)] bg-[var(--yes)]/12' },
  funded: { label: 'FUNDED', cls: 'text-[var(--yes)] bg-[var(--yes)]/12' },
  join: { label: 'JOIN', cls: 'text-[var(--accent)] bg-[var(--accent)]/12' },
  submit: { label: 'SUBMIT', cls: 'text-[var(--foreground)] bg-[var(--hover)] border border-[var(--border)]' },
  vote: { label: 'VOTE', cls: 'text-[var(--muted)] bg-[var(--hover)] border border-[var(--border)]' },
  report: { label: 'REPORT', cls: 'text-[var(--muted)] bg-[var(--muted)]/12' },
};
