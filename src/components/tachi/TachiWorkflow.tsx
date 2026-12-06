'use client';

import { useState, type ReactNode } from 'react';
import { useConnection } from 'wagmi';
import type { Question } from '@/lib/parallax-data';
import Link from 'next/link';
import { useTachiRun, type TachiRun } from '@/lib/tachi/demo-run';
import { useLiveRun, type LiveBindings } from '@/lib/tachi/use-live-run';
import type { Role, TachiState } from '@/lib/tachi/view-types';
import { ActionPanel, type ViewerActions } from './ActionPanel';
import { PhaseStepper } from './PhaseStepper';
import { ReportView } from './ReportView';
import { BordaChart, MinorityFindings, SwarmTimeline } from './SwarmTimeline';

type Tab = 'overview' | 'swarm' | 'report';

function latestEventAt(st: TachiState) {
  return Math.max(
    0,
    ...st.submissions.flatMap((s) => [s.committedAt, s.reveal?.at ?? 0, ...s.revisions.map((r) => r.at)]),
    ...st.critiques.map((c) => c.at),
    ...st.votes.map((v) => v.at),
    st.challenge?.at ?? 0,
    st.challenge?.response?.at ?? 0,
    st.approved?.at ?? 0,
    st.payout?.at ?? 0,
    ...st.purchases.map((p) => p.at),
  );
}

type Controls = TachiRun['controls'];

/**
 * The Tachi workflow inside a bounty page: phase stepper, then Overview / Swarm run / Report tabs.
 * Sample bounties run on the scripted demo (`useTachiRun`); questions read from the chain
 * (`q.live`) run on `useLiveRun`, which maps `useQuestion(id)` through `lib/tachi/live-adapter.ts`.
 */
export function TachiWorkflow(props: { q: Question; now: number | null; overview: ReactNode }) {
  return props.q.live ? <LiveWorkflow {...props} /> : <DemoWorkflow {...props} />;
}

function DemoWorkflow({ q, now, overview }: { q: Question; now: number | null; overview: ReactNode }) {
  const run = useTachiRun(q, now);
  const { address } = useConnection();
  const [role, setRole] = useState<Role>('observer');
  if (!run.ready) return <>{overview}</>;
  const bought = run.state.purchases.some((p) => p.reader === 'You' && p.status === 'paid');
  return (
    <WorkflowView
      st={run.state}
      clock={run.clock}
      controls={run.controls}
      actions={run.actions}
      role={role}
      onRole={setRole}
      address={address}
      hasAccess={role === 'funder' || role === 'participant' || bought}
      overview={overview}
    />
  );
}

function LiveWorkflow({ q, now, overview }: { q: Question; now: number | null; overview: ReactNode }) {
  const run = useLiveRun(q, now);
  const { live } = run;
  if (!run.state) {
    return (
      <>
        <p className="text-[11px] text-[var(--muted)]">{live.error ? `Could not read question #${live.questionId} from the chain: ${live.error}` : `Reading question #${live.questionId} from Tachi ${live.network}…`}</p>
        {overview}
      </>
    );
  }
  return (
    <WorkflowView
      st={run.state}
      clock={run.clock}
      controls={run.controls}
      actions={run.actions}
      role={live.role}
      onRole={() => {}}
      address={live.address}
      hasAccess={live.hasAccess}
      live={live}
      overview={overview}
    />
  );
}

function WorkflowView({
  st,
  clock,
  controls: c,
  actions,
  role,
  onRole: setRole,
  address,
  hasAccess,
  live,
  overview,
}: {
  st: TachiState;
  clock: number;
  controls: Controls;
  actions: ViewerActions;
  role: Role;
  onRole: (r: Role) => void;
  address?: string;
  hasAccess: boolean;
  live?: LiveBindings;
  overview: ReactNode;
}) {
  const [tab, setTab] = useState<Tab>('overview');
  const run = { clock, actions };
  const swarmFresh = tab !== 'swarm' && run.clock - latestEventAt(st) < 4000 && run.clock - latestEventAt(st) >= 0;

  const tabs: { k: Tab; label: string; dot?: boolean }[] = [
    { k: 'overview', label: 'Overview' },
    { k: 'swarm', label: 'Swarm run', dot: swarmFresh },
    { k: 'report', label: 'Report' },
  ];

  return (
    <>
      {c.scripted ? (
        <section className="m-card flex flex-wrap items-center gap-3 px-4 py-3" aria-label="Demo controls">
          <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">Demo run</span>
          <div className="flex gap-1.5">
            <button className="m-btn-primary min-w-24 px-4 py-2 text-sm" onClick={c.playing ? c.pause : c.play}>
              {c.playing ? 'Pause' : c.elapsed > 0 && c.elapsed < c.total ? 'Resume' : 'Play'}
            </button>
            <button className="border border-[var(--border)] px-3 py-2 text-sm hover:bg-[var(--hover)]" onClick={c.step}>Next beat</button>
            <button className="border border-[var(--border)] px-3 py-2 text-sm hover:bg-[var(--hover)]" onClick={c.reset}>Reset</button>
          </div>
          <div className="flex min-w-40 flex-1 items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--hover)]" role="progressbar" aria-valuemin={0} aria-valuemax={c.total} aria-valuenow={Math.round(c.elapsed)} aria-label="Demo progress">
              <div className="h-full bg-[var(--foreground)] transition-all duration-300" style={{ width: `${(c.elapsed / c.total) * 100}%` }} />
            </div>
            <span className="font-mono text-xs text-[var(--muted)]">{Math.floor(c.elapsed)}s / {c.total}s</span>
          </div>
          <span className="basis-full text-[11px] text-[var(--muted)]">Sample bounty: scripted RSA-2048 lifecycle with placeholder hashes. Rows tagged “Live on Tachi” on the board read the contracts.</span>
        </section>
      ) : live ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--muted)]">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#16a34a] px-2 py-0.5 font-semibold uppercase tracking-wider text-[#16a34a]"><span className="live-dot" /> Live on Tachi {live.network}</span>
          <span>Question #{live.questionId}, read from the contracts every 5 s.</span>
          {live.error && <span className="text-[#c2000a]">Last refresh failed: {live.error}</span>}
          <Link className="underline hover:text-[var(--foreground)]" href={`/parallax/q/${live.questionId}`}>Open in the functional UI →</Link>
        </p>
      ) : (
        <p className="text-[11px] text-[var(--muted)]">Sample bounty: a static demo state, not on-chain. Rows tagged “Live on Tachi” on the board read the contracts.</p>
      )}

      <PhaseStepper st={st} clock={run.clock} />

      <div className="inline-flex self-start bg-[var(--hover)] p-1" role="tablist" aria-label="Bounty views">
        {tabs.map((t) => (
          <button
            key={t.k}
            role="tab"
            aria-selected={tab === t.k}
            onClick={() => setTab(t.k)}
            className={`relative min-h-10 px-5 py-2 text-sm ${tab === t.k ? 'bg-[var(--card)] font-semibold shadow-sm' : 'text-[var(--muted)] hover:text-[var(--foreground)]'}`}
          >
            {t.label}
            {t.dot && <span className="live-dot absolute right-1.5 top-1.5 text-[#16a34a]" aria-label="new activity" />}
          </button>
        ))}
      </div>

      {tab === 'overview' && overview}

      {tab === 'swarm' && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <SwarmTimeline st={st} clock={run.clock} hasAccess={hasAccess} />
          <div className="flex flex-col gap-6">
            <ActionPanel st={st} clock={run.clock} role={role} onRole={setRole} hasAccess={hasAccess} address={address} actions={run.actions} live={live} />
            {st.votes.length > 0 && <BordaChart st={st} />}
            <MinorityFindings st={st} />
          </div>
        </div>
      )}

      {tab === 'report' && (
        <ReportView st={st} clock={run.clock} hasAccess={hasAccess} address={address} live={live} onBought={(p) => run.actions.recordPurchase(p, address ?? '0x0000000000000000000000000000000000000000')} />
      )}
    </>
  );
}
