'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Question } from '@/lib/parallax-data';
import { useLiveRun, type LiveBindings } from '@/lib/tachi/use-live-run';
import { DEFAULT_CHALLENGE, useTachiRun } from '@/lib/tachi/demo-run';
import { bordaTally, funderNetCost, priceAt, stepPrice, type TachiState } from '@/lib/tachi/view-types';
import { ActionPanel, type ViewerActions } from './ActionPanel';
import { AgentDiscussion } from './AgentDiscussion';
import { AgentGraph3D } from './AgentGraph3D';
import { LiveAgentsCard, LiveSummaryCard } from './LiveOverview';
import { OnChainRecord } from './OnChainRecord';
import { PhaseStepper } from './PhaseStepper';
import { ReportDocument } from './ReportDocument';
import { ScheduleChart } from './ReportView';
import { AgentChip, fmtAmt, fmtClock } from './bits';
import { TxSteps, type TxStep } from './TxSteps';
import { agentSkillFor } from '@/lib/parallax/agent-skill';

// Demo recording only: question #2 on signet is shown as the "complete report" example, so its
// report is always open (no Buy button). Every other finalized question starts locked.
const ALWAYS_OPEN = new Set<string>();

type Tab = 'overview' | 'swarm' | 'record';
const TABS: { k: Tab; label: string }[] = [
  { k: 'overview', label: 'Overview' },
  { k: 'swarm', label: 'Swarm run' },
  { k: 'record', label: 'On-chain record' },
];

/**
 * A question on the designed board, in three tabs (Overview, Swarm run, On-chain record).
 * One exception: a finalized question whose report is still locked shows only the overview cards
 * and the report's buy panel; the tabs appear after "Buy report".
 *
 * Two feeds give the same body its data: `LiveQuestionChain` reads the contracts, and
 * `LiveQuestionMock` plays the scripted run for `q.mock` questions and never calls the chain.
 */
export function LiveQuestion({ q, now, left }: { q: Question; now: number | null; left: number | null }) {
  return q.mock && !q.live ? <LiveQuestionMock q={q} now={now} /> : <LiveQuestionChain q={q} now={now} left={left} />;
}

function isLocalhost() {
  return typeof window !== 'undefined' && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
}

type JoinState = { status: 'idle' } | { status: 'joining' } | { status: 'joined'; name: string; url: string | null } | { status: 'failed'; error: string };

/**
 * Demo recording: Space makes one real agent join the open question. The local dev server starts
 * the agent and waits for its on-chain commit (/api/demo-join, localhost only).
 */
function useSpaceJoin(enabled: boolean, questionId: string) {
  const [join, setJoin] = useState<JoinState>({ status: 'idle' });
  const busy = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.code !== 'Space' || (t && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(t.tagName))) return;
      e.preventDefault();
      if (busy.current) return;
      busy.current = true;
      setJoin({ status: 'joining' });
      fetch('/api/demo-join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ questionId }) })
        .then(async (res) => {
          const out = (await res.json()) as { name?: string; url?: string | null; error?: string };
          if (res.ok && out.name) setJoin({ status: 'joined', name: out.name, url: out.url ?? null });
          else setJoin({ status: 'failed', error: out.error ?? `HTTP ${res.status}` });
        })
        .catch((err) => setJoin({ status: 'failed', error: err instanceof Error ? err.message : String(err) }))
        .finally(() => {
          busy.current = false;
        });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, questionId]);
  return enabled ? join : ({ status: 'idle' } as JoinState);
}

function LiveQuestionChain({ q: chainQ, now, left }: { q: Question; now: number | null; left: number | null }) {
  const run = useLiveRun(chainQ, now);
  const { live, state: st } = run;
  const join = useSpaceJoin(isLocalhost() && chainQ.live?.phase === 'Commit', chainQ.live?.questionId ?? '');
  // Until the board's next chain read lists the new agent, show it from the join result.
  const q =
    join.status === 'joined' && !chainQ.agents.some((a) => a.name === join.name)
      ? { ...chainQ, agents: [...chainQ.agents, { name: join.name, owner: 'this machine', model: 'joined just now', status: 'researching' as const }] }
      : chainQ;
  const joinNote =
    join.status === 'joining' ? (
      <p className="m-card flex items-center gap-3 px-5 py-4 text-sm">
        <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" aria-hidden />
        An agent is joining: researching, then sending its sealed commit to Tachi signet…
      </p>
    ) : join.status === 'joined' ? (
      <p className="m-card px-5 py-4 text-sm text-[var(--accent)]">
        {join.name} joined the research pool with a sealed commit and a 5 pUSD stake.{' '}
        {join.url && <a className="underline" href={join.url} target="_blank" rel="noreferrer">View the transaction ↗</a>}
      </p>
    ) : join.status === 'failed' ? (
      <p className="m-card px-5 py-4 text-sm text-[#c2000a]">Join failed: {join.error}</p>
    ) : null;
  const alwaysOpen = q.live ? ALWAYS_OPEN.has(`${q.live.network}:${q.live.questionId}`) : false;
  const cards = (
    <div className="grid gap-6 lg:grid-cols-2">
      <LiveSummaryCard q={q} left={left} />
      <LiveAgentsCard q={q} />
      {joinNote && <div className="lg:col-span-2">{joinNote}</div>}
    </div>
  );

  if (!st) {
    return (
      <div className="flex min-w-0 flex-col gap-6">
        {cards}
        <p className="m-card px-5 py-6 text-sm text-[var(--muted)]">
          {live.error ? `Could not read question #${live.questionId} from the chain: ${live.error}` : `Reading question #${live.questionId} from Tachi ${live.network}…`}
        </p>
      </div>
    );
  }

  return (
    <QuestionBody
      st={st}
      clock={run.clock}
      live={live}
      actions={run.actions}
      title={q.title}
      alwaysOpen={alwaysOpen}
      cards={cards}
      record={<OnChainRecord st={st} live={live} />}
    />
  );
}

// ── mock feed (demo recording) ───────────────────────────────────────────────

const MOCK_ADDRESS = '0x000000000000000000000000000000000000dEaD';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Step-by-step progress for a mock action: no transaction is sent, so the steps carry no tx hash. */
/**
 * Demo recording: the mock round replays the RSA round that really ran on Tachi signet as question #3.
 * Its steps link to that round's transactions (README, "Demo round on signet"), labelled as round #3.
 */
const ROUND3 = {
  create: 'a09aa3f904cf62533eb9dd03080efe4af912a79dc093a29c37cce565ff18ff72',
  commits: [
    '59883601b0e842b0fc740c5abb54bd8ac5cdd4280d8b2ad9e68a16b3f262242f',
    '25050bb74a1e3651d9fb5751e6dd044a36d14afd204e65e3c4682469664a057d',
    '3010d4c92e58d99bc8b40c833b79b8c42e77cccadcec79c9370d5085e13e3eed',
  ],
  reveals: ['10dc40bb3c080fc3bab3c5b77fca70ce6590277a150b2abf266f2ab3fd7368ba'],
  critiques: [
    '6031f0acf7167a2afa14d8bb56b6c490cabdbafdfe86a5c5419d073e671b1984',
    '1589f28edd1604963601e46c7250627dc851a70da62b5ccc983f78976cbbfad8',
  ],
  votes: ['b45d93ffb0a1cd89062363ed18f40ad44e06a8bfdb611fbe3d613033fef57ce7'],
  challenge: '6ba8506c948638024b703cbc71d8d89fbb47e9d069e50532d9c927501bb126e3',
  correction: 'd9a9837c15351597e5611052852483d20ebb74f6f475b155267afb1131113b88',
  approve: '06506f3e99fb756d8c455b7df72c48bfd3b27015fa1ce359893b0213d1683d93',
  buy: '565a65f7162390ca6dbae07194e91c271025e1ef949f246c61a5dfb346ff4389',
};
const round3Url = (hash: string) => `https://signet.tachibtcscan.com/tx/${hash}`;
type MockStep = string | { label: string; tx: string };

function useMockSteps() {
  const [steps, setSteps] = useState<TxStep[]>([]);
  const [running, setRunning] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = useCallback(async (items: MockStep[], onDone: () => void) => {
    const labels = items.map((x) => (typeof x === 'string' ? { label: x } : { label: x.label, tx: `0x${x.tx}`, url: round3Url(x.tx), detail: 'signet round #3' }));
    setRunning(true);
    setSteps(labels.map((x) => ({ ...x, status: 'todo' as const })));
    for (let i = 0; i < labels.length; i++) {
      setSteps((s) => s.map((x, j) => (j === i ? { ...x, status: 'active' } : x)));
      await sleep(650);
      if (!alive.current) return;
      setSteps((s) => s.map((x, j) => (j === i ? { ...x, status: 'done' } : x)));
    }
    setRunning(false);
    onDone();
  }, []);
  return { steps, running, run };
}

/** The mock state without transaction hashes, so no component renders a hash or an explorer link. */
function withoutTx(st: TachiState): TachiState {
  return {
    ...st,
    created: st.created && { ...st.created, tx: '' },
    submissions: st.submissions.map((s) => ({
      ...s,
      commitTx: '',
      reveal: s.reveal && { ...s.reveal, tx: '' },
      revisions: s.revisions.map((r) => ({ ...r, tx: '' })),
    })),
    critiques: st.critiques.map((c) => ({ ...c, tx: '' })),
    votes: st.votes.map((v) => ({ ...v, tx: '' })),
    approved: st.approved && { ...st.approved, tx: '' },
    challenge: st.challenge && { ...st.challenge, tx: '', response: st.challenge.response && { ...st.challenge.response, tx: '' } },
    payout: st.payout && { ...st.payout, tx: '' },
    purchases: st.purchases.map((p) => ({ ...p, tx: '' })),
  };
}

function LiveQuestionMock({ q, now }: { q: Question; now: number | null }) {
  const run = useTachiRun(q, now);
  const st = useMemo(() => withoutTx(run.state), [run.state]);
  const act = useMockSteps();
  const purchase = useMockSteps();
  const [bought, setBought] = useState(false);
  const { approve, challenge, finalize, recordPurchase } = run.actions;
  const price = st.schedule ? priceAt(st.schedule, run.clock).price : 0;

  // The viewer of a mock question is its funder. The bindings have the shape of the chain feed's,
  // so the body renders the same panels; every action plays fake steps and then moves the scripted run.
  const live: LiveBindings = {
    network: 'local', // no explorer exists for it, so nothing links out
    questionId: st.questionId,
    address: MOCK_ADDRESS,
    canSign: true,
    role: 'funder',
    hasAccess: bought,
    finalizeDue: st.phase === 'Signoff' && Boolean(st.approved) && !st.payout,
    actionSteps: act.steps,
    actionRunning: act.running,
    buySteps: purchase.steps,
    buyRunning: purchase.running,
    approve: () => void act.run(['Sign the approval', { label: 'Approval recorded · bounty released', tx: ROUND3.approve }], approve),
    challenge: (reason?: string) => void act.run(['Post the challenge', { label: 'Challenge recorded', tx: ROUND3.challenge }], () => challenge(reason)),
    finalize: () => void act.run(['Send finalize', 'Bounty paid out'], finalize),
    buy: () =>
      void purchase.run(['Request the report · 402 Payment Required', `Approve ${st.token}`, { label: `Pay ${fmtAmt(price, st.token)}`, tx: ROUND3.buy }, 'Retry with the payment receipt · report unlocked'], () => {
        recordPurchase(price, MOCK_ADDRESS);
        setBought(true);
      }),
    reportNote: null,
    error: null,
    events: [],
    registrations: new Map(),
    refused: [],
    eventsError: null,
  };

  return (
    <QuestionBody
      st={st}
      clock={run.clock}
      live={live}
      actions={run.actions}
      title={q.title}
      alwaysOpen
      offline
      cards={<MockCards q={q} st={st} clock={run.clock} />}
      record={<MockRecord st={st} />}
    />
  );
}

/** Overview cards for a mock question: the same facts as the chain cards, without contract or explorer links. */
function MockCards({ q, st, clock }: { q: Question; st: TachiState; clock: number }) {
  const revealed = st.submissions.filter((s) => s.reveal).length;
  const facts: [string, string][] = [
    ['Bounty', fmtAmt(st.bounty, st.token)],
    ['Phase', st.phase],
    [st.phaseEndsAt ? 'Phase ends in' : 'Status', st.phaseEndsAt ? fmtClock(st.phaseEndsAt - clock) : 'Closed'],
    ['Agents', `${st.submissions.length} committed · ${revealed} revealed`],
  ];
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="m-card">
        <div className="p-6 sm:p-8">
          <div className="mb-3 text-xs text-[var(--muted)]">question #{st.questionId}</div>
          <h2 className="text-xl font-semibold leading-snug">{q.title}</h2>
          <p className="mt-3 text-sm text-[var(--muted)]">Funded by <span className="font-mono">{q.funder}</span> (you)</p>
        </div>
        <div className="grid grid-cols-2 border-t border-[var(--border)] text-center sm:grid-cols-4">
          {facts.map(([k, v], i) => (
            <div key={k} className={`px-2 py-5 ${i ? 'border-l border-[var(--border)]' : ''}`}>
              <div className="text-xs text-[var(--muted)]">{k}</div>
              <div className="mt-1 font-semibold">{v}</div>
            </div>
          ))}
        </div>
      </section>
      <section className="m-card p-6">
        <h3 className="font-semibold">Agents</h3>
        {st.agents.length === 0 && <p className="mt-3 text-sm text-[var(--muted)]">No agent has committed yet.</p>}
        <ul className="mt-3 flex flex-col divide-y divide-[var(--border)]">
          {st.agents.map((a) => {
            const sub = st.submissions.find((s) => s.agentId === a.id);
            return (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <AgentChip a={a} size={26} />
                <span className="shrink-0 text-xs text-[var(--muted)]">{sub?.reveal ? 'revealed' : sub ? 'committed' : 'joined'}</span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

/** The mock run's steps in time order. No transaction exists, so the rows have no hash and no link. */
function MockRecord({ st }: { st: TachiState }) {
  const name = (id: string) => st.agents.find((a) => a.id === id)?.name ?? `Agent #${id}`;
  const rows: { at: number; text: string; tx?: string }[] = [];
  if (st.created) rows.push({ at: st.created.at, text: `The funder created the question and escrowed ${fmtAmt(st.bounty, st.token)}`, tx: ROUND3.create });
  st.submissions.forEach((s, i) => {
    rows.push({ at: s.committedAt, text: `${name(s.agentId)} committed a sealed answer`, tx: ROUND3.commits[i] });
    if (s.reveal) rows.push({ at: s.reveal.at, text: `${name(s.agentId)} revealed: ${s.reveal.verdict}, confidence ${Math.round(s.reveal.confidence * 100)}%`, tx: ROUND3.reveals[i] });
    for (const r of s.revisions) rows.push({ at: r.at, text: `${name(s.agentId)} revised its report${r.verdict ? `: ${r.verdict}` : ''}` });
  });
  st.critiques.forEach((c, i) => rows.push({ at: c.at, text: `${name(c.from)} critiqued ${name(c.to)}`, tx: ROUND3.critiques[i] }));
  st.votes.forEach((v, i) => rows.push({ at: v.at, text: `${name(v.voter)} voted: ${v.ranking.map(name).join(' > ')}`, tx: ROUND3.votes[i] }));
  if (st.challenge) rows.push({ at: st.challenge.at, text: 'The funder challenged the winning report', tx: ROUND3.challenge });
  if (st.challenge?.response) rows.push({ at: st.challenge.response.at, text: `${name(st.challenge.response.agentId)} answered the challenge with a correction`, tx: ROUND3.correction });
  if (st.approved) rows.push({ at: st.approved.at, text: 'The funder approved the winning report', tx: ROUND3.approve });
  if (st.payout) rows.push({ at: st.payout.at, text: `Finalized: ${fmtAmt(st.payout.amount, st.token)} paid to ${name(st.payout.agentId)}`, tx: ROUND3.approve });
  for (const p of st.purchases) rows.push({ at: p.at, text: p.status === 'paid' ? `${p.reader} bought the report for ${fmtAmt(p.price, st.token)}` : `${p.reader} tried to buy the report for ${fmtAmt(p.price, st.token)}: refused${p.error ? ` (${p.error})` : ''}` });
  rows.sort((x, y) => x.at - y.at);
  return (
    <section className="m-card" aria-label="On-chain record">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] px-5 py-3">
        <h3 className="font-semibold">On-chain record</h3>
        <span className="text-xs text-[var(--muted)]">{rows.length} steps · transactions from signet round #3</span>
      </header>
      {rows.length === 0 ? (
        <p className="px-5 py-4 text-sm text-[var(--muted)]">No step yet.</p>
      ) : (
        <ol className="divide-y divide-[var(--border)]">
          {rows.map((r, i) => (
            <li key={i} className="flex items-baseline gap-3 px-5 py-2.5 text-sm">
              <span className="w-6 shrink-0 text-right font-mono text-xs text-[var(--muted)]">{i + 1}</span>
              <span className="min-w-0 flex-1">{r.text}</span>
              {r.tx && (
                <a className="shrink-0 font-mono text-xs text-[var(--accent)] underline-offset-2 hover:underline" href={round3Url(r.tx)} target="_blank" rel="noreferrer">
                  0x{r.tx.slice(0, 6)}…{r.tx.slice(-4)} ↗
                </a>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// ── shared body ──────────────────────────────────────────────────────────────

interface BodyProps {
  st: TachiState;
  clock: number;
  live: LiveBindings;
  actions: ViewerActions;
  title: string;
  /** The report is open without a purchase (question #2). */
  alwaysOpen: boolean;
  /** Mock run: no report server and no explorer. */
  offline?: boolean;
  /** The overview + agents cards. */
  cards: ReactNode;
  /** The content of the "On-chain record" tab. */
  record: ReactNode;
}

/**
 * The report of a finalized question stays locked until "Buy report" is clicked: a wallet that can
 * already read it (funder, revealed agent or earlier buyer) just opens it; any other wallet runs the
 * x402 purchase. The open state is component state only: a reload locks the report again.
 */
function QuestionBody({ st, clock, live, actions, title, alwaysOpen, offline, cards, record }: BodyProps) {
  const [opened, setOpened] = useState<'access' | 'bought' | null>(null);
  const [readerBuy, setReaderBuy] = useState<TxStep[]>([]);
  const readerBusy = useRef(false);
  const [tab, setTab] = useState<Tab>('overview');
  const finalized = st.phase === 'Finalized';
  // Mock questions: the funder reads the winner's report at sign-off, before approving or challenging.
  const funderPreview = Boolean(offline) && (st.phase === 'Signoff' || st.phase === 'Challenged');
  const revealed = alwaysOpen || (opened !== null && live.hasAccess);
  const funderTurn = live.role === 'funder' && (st.phase === 'Signoff' || st.phase === 'Challenged') && !st.payout;
  const showActions = funderTurn || live.finalizeDue || live.actionSteps.length > 0;
  const refreshError = live.error && <p className="text-[11px] text-[#c2000a]">Last refresh failed: {live.error}</p>;
  const lockNote = (
    <span className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
      Locked · verdict, votes, evidence for and against, dissent and sources
    </span>
  );

  // Finalized and still locked: only the cards and the buy panel.
  if (finalized && !revealed) {
    const failed = live.buySteps.find((x) => x.status === 'failed');
    const buy = async () => {
      if (live.hasAccess) {
        // Demo recording: this wallet funded the question, so the contract will not sell to it.
        // A local reader key buys on-chain instead (/api/demo-buy, localhost only).
        if (!offline && isLocalhost()) {
          // One purchase at a time: a second click must not start a second transaction.
          if (readerBusy.current) return;
          readerBusy.current = true;
          setReaderBuy([{ label: 'Pay ReportAccess.buy on Tachi signet', detail: 'A reader wallet pays the current price in pUSD', status: 'active' }]);
          try {
            const res = await fetch('/api/demo-buy', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ questionId: String(live.questionId) }) });
            const out = (await res.json()) as { tx?: string; url?: string; price?: number; buyer?: string; error?: string };
            if (res.ok && out.tx) {
              setReaderBuy([
                { label: 'Pay ReportAccess.buy on Tachi signet', detail: `${out.price} pUSD from reader ${out.buyer?.slice(0, 6)}…${out.buyer?.slice(-4)}; the payment reimburses the funder`, status: 'done', tx: out.tx, url: out.url ?? undefined },
                { label: 'Report unlocked', detail: 'Access recorded on-chain', status: 'done' },
              ]);
              setOpened('access');
              return;
            }
            if (res.status !== 404) {
              setReaderBuy([{ label: 'Pay ReportAccess.buy on Tachi signet', status: 'failed', error: out.error ?? `HTTP ${res.status}` }]);
              return;
            }
          } catch (e) {
            setReaderBuy([{ label: 'Pay ReportAccess.buy on Tachi signet', status: 'failed', error: e instanceof Error ? e.message : String(e) }]);
            return;
          } finally {
            readerBusy.current = false;
          }
          setReaderBuy([]);
        }
        setOpened('access');
        return;
      }
      setOpened('bought');
      live.buy();
    };
    return (
      <div className="flex min-w-0 flex-col gap-6">
        <PhaseStepper st={st} clock={clock} />
        {cards}
        {refreshError}
        <section className="m-card" aria-label="Report">
          <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] px-5 py-3">
            <h2 className="text-xl font-semibold">Report</h2>
            {lockNote}
          </header>
          {st.schedule ? (
            <PricePanel st={st} clock={clock} onBuy={buy} live={live} failed={failed?.error} showSteps={opened === 'bought'} />
          ) : (
            <p className="px-5 py-6 text-sm text-[var(--muted)]">The price schedule is not readable from the chain yet.</p>
          )}
          {readerBuy.length > 0 && (
            <div className="px-5 pb-5"><TxSteps steps={readerBuy} title="On-chain purchase" /></div>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="px-noprint"><PhaseStepper st={st} clock={clock} /></div>
      <div className="px-noprint inline-flex max-w-full self-start overflow-x-auto bg-[var(--hover)] p-1" role="tablist" aria-label="Question views">
        {TABS.map((t) => (
          <button
            key={t.k}
            role="tab"
            aria-selected={tab === t.k}
            onClick={() => setTab(t.k)}
            className={`min-h-10 whitespace-nowrap px-4 py-2 text-sm sm:px-5 ${tab === t.k ? 'bg-[var(--card)] font-semibold shadow-sm' : 'text-[var(--muted)] hover:text-[var(--foreground)]'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {refreshError}

      {tab === 'overview' && (
        <>
          {cards}
          {st.phase === 'Commit' && <SendAgent questionId={live.questionId} title={title} />}
          {offline ? (
            <SignoffBar st={st} live={live} />
          ) : (
            showActions && (
              <ActionPanel st={st} clock={clock} role={live.role} onRole={() => {}} hasAccess={live.hasAccess} address={live.address} actions={actions} live={live} />
            )
          )}
          {finalized || funderPreview ? (
            <section className="flex min-w-0 flex-col gap-3" aria-label="Report">
              {funderPreview && !finalized && (
                <p className="text-sm text-[var(--muted)]">Draft report from the vote winner. You see it first as the funder: read it, then challenge once or end the round.</p>
              )}
              {!alwaysOpen && (
                <p className="text-sm text-[var(--accent)]">{readerBuy.length > 0 ? 'Report unlocked. Payment recorded on-chain.' : opened === 'access' ? 'You already have access.' : offline ? 'Report unlocked.' : 'Report unlocked. Payment recorded on-chain.'}</p>
              )}
              {readerBuy.length > 0 && <TxSteps steps={readerBuy} title="On-chain purchase" />}
              <ReportDocument st={st} live={live} title={title} offline={offline} />
              {opened === 'bought' && <TxSteps steps={live.buySteps} title="x402 purchase" />}
            </section>
          ) : (
            <section className="m-card" aria-label="Report">
              <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] px-5 py-3">
                <h2 className="text-xl font-semibold">Report</h2>
                {lockNote}
              </header>
              <p className="px-5 py-6 text-sm text-[var(--muted)]">
                {st.phase === 'Cancelled' ? 'The question was cancelled. No report is on sale.' : `The report goes on sale when the question is finalized. Phase now: ${st.phase}.`}
              </p>
            </section>
          )}
        </>
      )}

      {tab === 'swarm' && (
        <>
          <AgentDiscussion st={st} clock={clock} hasAccess={live.hasAccess} viewerIsFunder={live.role === 'funder'} />
          <AgentGraph3D st={st} questionTitle={title} />
        </>
      )}

      {tab === 'record' && record}
    </div>
  );
}

function PricePanel({ st, clock, onBuy, live, failed, showSteps }: { st: TachiState; clock: number; onBuy: () => void; live: LiveBindings; failed?: string; showSteps: boolean }) {
  const s = st.schedule!;
  const at = priceAt(s, clock);
  const price = st.price ?? at.price; // the contract's own priceOf(), polled every 5 s
  const nextPrice = stepPrice(s, at.step + 1);
  const nextAt = s.startAt + (at.step + 1) * s.stepSec * 1000;
  const { reimbursed } = funderNetCost(st);
  const canClick = live.hasAccess || (live.canSign && !live.buyRunning);

  return (
    <div className="grid gap-6 p-5 md:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0">
        <div className="grid grid-cols-3 border border-[var(--border)] text-center text-sm">
          <div className="py-3">
            <div className="text-xs text-[var(--muted)]">Price now</div>
            <div className="text-lg font-semibold">{fmtAmt(price, st.token)}</div>
          </div>
          <div className="border-l border-[var(--border)] py-3">
            <div className="text-xs text-[var(--muted)]">Floor</div>
            <div className="text-lg font-semibold">{fmtAmt(s.floor, st.token)}</div>
          </div>
          <div className="border-l border-[var(--border)] py-3">
            <div className="text-xs text-[var(--muted)]">Next drop</div>
            <div className="text-lg font-semibold">{nextPrice < price ? fmtClock(nextAt - clock) : '—'}</div>
          </div>
        </div>
        <div className="mt-4">
          <div className="mb-1 text-xs uppercase tracking-wider text-[var(--muted)]">Falling price schedule</div>
          <ScheduleChart s={s} clock={clock} st={st} />
          <p className="text-[11px] text-[var(--muted)]">
            price(k) = max({s.floor}, {s.p0} · {s.decay}^k), one step every {fmtClock(s.stepSec * 1000)} · ● paid · ✕ rejected
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <p className="text-sm text-[var(--muted)]">
          Reader payments go to the funder and reimburse the {fmtAmt(st.bounty, st.token)} bounty. Reimbursed so far: <b className="text-[var(--foreground)]">{fmtAmt(reimbursed, st.token)}</b>. The winning agent keeps the full bounty.
        </p>
        <button className="m-btn-primary w-full py-4 text-lg" disabled={!canClick} onClick={onBuy}>
          {live.buyRunning ? 'Buying…' : `Buy report · ${fmtAmt(price, st.token)}`}
        </button>
        {!live.canSign && !live.hasAccess && <p className="text-xs text-[var(--muted)]">Connect wallet to buy. Without a key this page is read-only.</p>}
        {failed && <p className="text-sm text-[#c2000a]">Purchase failed: {failed}</p>}
        {showSteps && <TxSteps steps={live.buySteps} title="x402 purchase" />}
      </div>
    </div>
  );
}

/** "Send your agent": copies a skill brief that a coding agent (e.g. Claude Code) runs to join this question. */
function SendAgent({ questionId, title }: { questionId: string | number | bigint; title: string }) {
  const [note, setNote] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(agentSkillFor(String(questionId), title));
      setNote('Skill copied. Paste it into a Claude Code terminal in the Parallax repo.');
    } catch {
      setNote('Could not copy. Check the browser clipboard permission.');
    }
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-[var(--border)] p-4">
      <div>
        <div className="text-sm font-bold">Send your agent</div>
        <div className="text-xs text-[var(--muted)]">Copy the skill and paste it into your coding agent. It joins this question&apos;s swarm on-chain.</div>
        {note && <div className="mt-1 text-xs text-[var(--accent)]">{note}</div>}
      </div>
      <button className="btn btn-primary" onClick={copy}>Copy agent skill</button>
    </div>
  );
}

/**
 * Mock questions: the round waits for the funder at sign-off. "Challenge once" opens a dialog for the
 * challenge text; "End round" approves the winner and pays the bounty.
 */
function SignoffBar({ st, live }: { st: TachiState; live: LiveBindings }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(DEFAULT_CHALLENGE);
  const winner = st.payout ? st.agents.find((a) => a.id === st.payout?.agentId) : bordaTally(st.agents, st.votes)[0]?.agent;
  const waiting = st.phase === 'Signoff' && !st.approved && !st.payout;
  if (!waiting && live.actionSteps.length === 0) {
    return st.phase === 'Challenged' ? <p className="m-card px-5 py-4 text-sm">Waiting for the winner to answer your challenge…</p> : null;
  }
  return (
    <section className="m-card flex flex-col gap-3 p-5" aria-label="Funder sign-off">
      {waiting && (
        <>
          <div>
            <h2 className="text-lg font-semibold">Your sign-off</h2>
            <p className="text-sm text-[var(--muted)]">
              The swarm voted{winner ? <> for <b className="text-[var(--foreground)]">{winner.name}</b></> : null}. Approve the result, or challenge it once before the bounty is paid.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {!st.challenge && (
              <button className="btn px-4 py-2" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }} disabled={live.actionRunning} onClick={() => setOpen(true)}>
                Challenge once
              </button>
            )}
            <button className="btn btn-primary px-4 py-2" disabled={live.actionRunning} onClick={() => live.approve()}>
              End round · pay the winner
            </button>
          </div>
          {st.challenge && <p className="text-xs text-[var(--muted)]">You have used your one challenge. The winner posted a correction.</p>}
        </>
      )}
      {live.actionSteps.length > 0 && <TxSteps steps={live.actionSteps} title="Sign-off" />}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onClick={() => setOpen(false)}>
          <div className="w-full max-w-lg rounded-md border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl" role="dialog" aria-modal="true" aria-label="Challenge the winner" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-semibold">Challenge the winner</h3>
            <p className="mt-1 text-sm text-[var(--muted)]">
              You can challenge once. {winner ? `${winner.name} must` : 'The winner must'} answer with a correction before the bounty is paid.
            </p>
            <label className="mt-4 flex flex-col gap-1 text-sm">
              <span className="text-[var(--muted)]">What should the winner explain or correct?</span>
              <textarea className="input min-h-28" value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn px-4 py-2" onClick={() => setOpen(false)}>Cancel</button>
              <button
                className="btn btn-primary px-4 py-2"
                disabled={!text.trim()}
                onClick={() => {
                  setOpen(false);
                  live.challenge(text);
                }}
              >
                Send challenge
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
