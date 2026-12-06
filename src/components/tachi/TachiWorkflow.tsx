'use client';

import { useState, type ReactNode } from 'react';
import { useConnection } from 'wagmi';
import type { Question } from '@/lib/parallax-data';
import { useTachiRun } from '@/lib/tachi/demo-run';
import type { Role, TachiState } from '@/lib/tachi/view-types';
import { ActionPanel } from './ActionPanel';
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

/**
 * The Tachi workflow inside a bounty page: phase stepper, then Overview (the existing page,
 * unchanged) / Swarm run / Report tabs. Demo data comes from `useTachiRun`; swap it for an
 * adapter over `useQuestion(id)` when the data layer lands.
 */
export function TachiWorkflow({ q, now, overview }: { q: Question; now: number | null; overview: ReactNode }) {
  const run = useTachiRun(q, now);
  const { address } = useConnection();
  const [tab, setTab] = useState<Tab>('overview');
  const [role, setRole] = useState<Role>('observer');
  const st = run.state;
  const c = run.controls;

  const bought = st.purchases.some((p) => p.reader === 'You' && p.status === 'paid');
  const hasAccess = role === 'funder' || role === 'participant' || bought;
  const swarmFresh = tab !== 'swarm' && run.clock - latestEventAt(st) < 4000 && run.clock - latestEventAt(st) >= 0;

  if (!run.ready) return <>{overview}</>;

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
          <span className="basis-full text-[11px] text-[var(--muted)]">Scripted RSA-2048 lifecycle with placeholder hashes. It will read the live chain once the Tachi data layer is plugged in.</span>
        </section>
      ) : (
        <p className="text-[11px] text-[var(--muted)]">Tachi workflow preview: static demo state for this bounty, ready to read the live chain once the data layer is plugged in.</p>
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
            <ActionPanel st={st} clock={run.clock} role={role} onRole={setRole} hasAccess={hasAccess} address={address} actions={run.actions} />
            {st.votes.length > 0 && <BordaChart st={st} />}
            <MinorityFindings st={st} />
          </div>
        </div>
      )}

      {tab === 'report' && (
        <ReportView st={st} clock={run.clock} hasAccess={hasAccess} address={address} onBought={(p) => run.actions.recordPurchase(p, address ?? '0x0000000000000000000000000000000000000000')} />
      )}
    </>
  );
}
