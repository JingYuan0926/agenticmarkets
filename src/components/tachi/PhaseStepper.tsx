'use client';

import { PHASE_FLOW, PHASE_INFO, type TachiState } from '@/lib/tachi/view-types';
import { fmtClock } from './bits';

/** Commit → Reveal → Review → Voting → Signoff → Finalized, with the Challenged branch and a countdown. */
export function PhaseStepper({ st, clock }: { st: TachiState; clock: number }) {
  const cancelled = st.phase === 'Cancelled';
  const challenged = st.phase === 'Challenged';
  const current = challenged ? PHASE_FLOW.indexOf('Signoff') : cancelled ? -1 : PHASE_FLOW.indexOf(st.phase);
  const info = PHASE_INFO[st.phase];
  const left = st.phaseEndsAt ? st.phaseEndsAt - clock : null;

  return (
    <section className="m-card p-5 sm:p-6" aria-label="Question phase">
      <ol className="grid grid-cols-3 gap-y-4 sm:grid-cols-6">
        {PHASE_FLOW.map((p, i) => {
          const done = current > i || st.phase === 'Finalized';
          const now = current === i && st.phase !== 'Finalized';
          const isSignoff = p === 'Signoff';
          return (
            <li key={p} className="relative flex flex-col items-start gap-2 pr-2" aria-current={now ? 'step' : undefined}>
              <div className="flex w-full items-center">
                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors ${
                    now ? 'border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)]' : done ? 'border-[var(--foreground)] bg-[var(--card)]' : 'border-[var(--border)] text-[var(--muted)]'
                  }`}
                >
                  {done && !now ? '✓' : i + 1}
                </span>
                {i < PHASE_FLOW.length - 1 && <span className={`mx-2 h-px flex-1 ${done ? 'bg-[var(--foreground)]' : 'bg-[var(--border)]'}`} aria-hidden />}
              </div>
              <span className={`text-sm ${now ? 'font-semibold' : done ? '' : 'text-[var(--muted)]'}`}>
                {p}
                {isSignoff && (challenged || st.challenge) && (
                  <span className={`ml-1.5 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${challenged ? 'border-amber-600 text-amber-700' : 'border-[var(--border)] text-[var(--muted)]'}`}>
                    {challenged ? 'Challenged' : 'challenged once'}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[var(--border)] pt-4 text-sm">
        <span>
          <span className="text-[var(--muted)]">Now: </span>
          {cancelled ? 'Cancelled' : info.now}
        </span>
        <span>
          <span className="text-[var(--muted)]">Who acts: </span>
          <b>{info.who}</b>
        </span>
        <span className="ml-auto font-mono" aria-live="off">
          {left !== null ? (
            <>
              <span className="text-[var(--muted)]">Next phase in </span>
              <b>{fmtClock(left)}</b>
            </>
          ) : (
            <span className="text-[var(--muted)]">{st.phase === 'Finalized' ? 'Closed' : '—'}</span>
          )}
        </span>
      </div>
    </section>
  );
}
