'use client';

import { useState } from 'react';
import type { Question } from '@/lib/parallax-data';
import { useLiveRun, type LiveBindings } from '@/lib/tachi/use-live-run';
import { funderNetCost, priceAt, stepPrice, type TachiState } from '@/lib/tachi/view-types';
import { ActionPanel, type ViewerActions } from './ActionPanel';
import { AgentDiscussion } from './AgentDiscussion';
import { EvidenceGraph } from './EvidenceGraph';
import { LiveAgentsCard, LiveSummaryCard } from './LiveOverview';
import { OnChainRecord } from './OnChainRecord';
import { ReportView, ScheduleChart } from './ReportView';
import { fmtAmt, fmtClock } from './bits';
import { TxSteps } from './TxSteps';
import { agentSkillFor } from '@/lib/parallax/agent-skill';

// Demo recording only: question #2 on signet is shown as the "complete report" example, so its
// report is always open (no Buy button). Every other live question starts locked.
const ALWAYS_OPEN = new Set(['signet:2']);

/**
 * One scrolling page for a question read from the chain: overview, agent discussion, evidence graph,
 * the report behind its price, funder actions while the round runs, and the on-chain record.
 */
export function LiveQuestion({ q, now, left }: { q: Question; now: number | null; left: number | null }) {
  const run = useLiveRun(q, now);
  const { live, state: st } = run;
  const alwaysOpen = q.live ? ALWAYS_OPEN.has(`${q.live.network}:${q.live.questionId}`) : false;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <LiveSummaryCard q={q} left={left} />
        <LiveAgentsCard q={q} />
      </div>

      {!st ? (
        <p className="m-card px-5 py-6 text-sm text-[var(--muted)]">
          {live.error ? `Could not read question #${live.questionId} from the chain: ${live.error}` : `Reading question #${live.questionId} from Tachi ${live.network}…`}
        </p>
      ) : (
        <LiveBody st={st} clock={run.clock} live={live} actions={run.actions} title={q.title} alwaysOpen={alwaysOpen} />
      )}
    </div>
  );
}

function LiveBody({ st, clock, live, actions, title, alwaysOpen }: { st: TachiState; clock: number; live: LiveBindings; actions: ViewerActions; title: string; alwaysOpen: boolean }) {
  const funderTurn = live.role === 'funder' && (st.phase === 'Signoff' || st.phase === 'Challenged') && !st.payout;
  const showActions = funderTurn || live.finalizeDue || live.actionSteps.length > 0;

  return (
    <>
      {live.error && <p className="text-[11px] text-[#c2000a]">Last refresh failed: {live.error}</p>}

      <SendAgent questionId={live.questionId} title={title} />

      <div className={showActions ? 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start' : ''}>
        <AgentDiscussion st={st} clock={clock} hasAccess={live.hasAccess} viewerIsFunder={live.role === 'funder'} />
        {showActions && (
          <ActionPanel st={st} clock={clock} role={live.role} onRole={() => {}} hasAccess={live.hasAccess} address={live.address} actions={actions} live={live} />
        )}
      </div>

      <EvidenceGraph st={st} questionTitle={title} />

      <ReportSection st={st} clock={clock} live={live} alwaysOpen={alwaysOpen} />

      <OnChainRecord st={st} live={live} collapseAfter={6} />
    </>
  );
}

/**
 * The report stays hidden until "Buy report" is clicked. A wallet that can already read it
 * (funder, revealed agent or earlier buyer) just opens it; any other wallet runs the real x402
 * purchase. The open state is component state only: a reload locks the report again.
 */
function ReportSection({ st, clock, live, alwaysOpen }: { st: TachiState; clock: number; live: LiveBindings; alwaysOpen: boolean }) {
  const [opened, setOpened] = useState<'access' | 'bought' | null>(null);
  const revealed = alwaysOpen || (opened !== null && live.hasAccess);

  if (revealed) {
    return (
      <section className="flex flex-col gap-3" aria-label="Report">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xl font-semibold">Report</h2>
          {!alwaysOpen && (
            <span className="text-sm text-[var(--accent)]">{opened === 'access' ? 'You already have access.' : 'Report unlocked. Payment recorded on-chain.'}</span>
          )}
        </div>
        {alwaysOpen && !live.hasAccess && !st.report && <p className="text-sm text-[var(--muted)]">Connect the wallet to load the report text from the report server.</p>}
        <ReportView st={st} clock={clock} hasAccess address={live.address} live={live} onBought={() => {}} />
        {opened === 'bought' && <TxSteps steps={live.buySteps} title="x402 purchase" />}
      </section>
    );
  }

  const s = st.schedule;
  const failed = live.buySteps.find((x) => x.status === 'failed');
  const buy = () => {
    if (live.hasAccess) {
      setOpened('access');
      return;
    }
    setOpened('bought');
    live.buy();
  };

  return (
    <section className="m-card" aria-label="Report">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] px-5 py-3">
        <h2 className="text-xl font-semibold">Report</h2>
        <span className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
          Locked · conclusion, evidence for and against, assumptions and sources
        </span>
      </header>

      {!s ? (
        <p className="px-5 py-6 text-sm text-[var(--muted)]">The report goes on sale when the question is finalized. Phase now: {st.phase}.</p>
      ) : (
        <PricePanel st={st} clock={clock} onBuy={buy} live={live} failed={failed?.error} showSteps={opened === 'bought'} />
      )}
    </section>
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
