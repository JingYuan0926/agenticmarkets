'use client';

import { bordaTally, funderNetCost, priceAt, stepPrice, type PriceSchedule, type Source, type TachiState } from '@/lib/tachi/view-types';
import type { LiveBindings } from '@/lib/tachi/use-live-run';
import { BuyBox } from './ActionPanel';
import { AgentChip, HashLink, VerdictBadge, fmtAmt } from './bits';
import { BordaChart, MinorityFindings } from './SwarmTimeline';

/** Step chart of the published price schedule, with purchases marked. */
export function ScheduleChart({ s, clock, st }: { s: PriceSchedule; clock: number; st: TachiState }) {
  const steps = 7;
  const prices = Array.from({ length: steps }, (_, k) => stepPrice(s, k));
  const cur = priceAt(s, clock).step;
  const W = 420, H = 150, L = 44, B = 22, R = 8, T = 10;
  const max = prices[0];
  const x = (k: number) => L + (k * (W - L - R)) / steps;
  const y = (p: number) => T + (1 - p / max) * (H - T - B);
  const path = prices.map((p, k) => `${k ? `L${x(k)},${y(prices[k - 1])} ` : 'M'}${x(k)},${y(p)} L${x(k + 1)},${y(p)}`).join(' ');
  const stepOf = (at: number) => Math.min(steps - 0.5, (at - s.startAt) / 1000 / s.stepSec);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Published report price schedule">
      {[max, Math.round(max / 2), s.floor].map((p) => (
        <g key={p}>
          <line x1={L} x2={W - R} y1={y(p)} y2={y(p)} stroke="var(--border)" strokeDasharray="3 4" />
          <text x={L - 6} y={y(p) + 4} textAnchor="end" fontSize="10" fill="var(--muted)">{p}</text>
        </g>
      ))}
      <rect x={x(Math.min(cur, steps - 1))} y={T} width={x(1) - x(0)} height={H - T - B} fill="var(--hover)" />
      <path d={path} fill="none" stroke="var(--foreground)" strokeWidth="2" />
      {prices.map((_, k) => (
        <text key={k} x={x(k) + (x(1) - x(0)) / 2} y={H - 6} textAnchor="middle" fontSize="10" fill="var(--muted)">{k === cur ? 'now' : `t${k}`}</text>
      ))}
      {st.purchases.map((p) => (
        <g key={p.id}>
          {p.status === 'paid' ? (
            <circle cx={x(stepOf(p.at))} cy={y(p.price)} r="5" fill="#16a34a" stroke="var(--card)" strokeWidth="2" />
          ) : (
            <g stroke="#e7000b" strokeWidth="2.2">
              <line x1={x(stepOf(p.at)) - 4} y1={y(p.price) - 4} x2={x(stepOf(p.at)) + 4} y2={y(p.price) + 4} />
              <line x1={x(stepOf(p.at)) + 4} y1={y(p.price) - 4} x2={x(stepOf(p.at)) - 4} y2={y(p.price) + 4} />
            </g>
          )}
        </g>
      ))}
    </svg>
  );
}

/** Sources grouped by `derivedFrom`, so "three stories, one experiment" is visible at a glance. */
function SourceGroups({ sources }: { sources: Source[] }) {
  const roots = sources.filter((s) => !s.derivedFrom);
  return (
    <ul className="flex flex-col gap-3">
      {roots.map((r) => {
        const kids = sources.filter((s) => s.derivedFrom === r.id);
        return (
          <li key={r.id} className="rounded-[4px] border border-[var(--border)]">
            <div className="flex flex-wrap items-center gap-2 p-3">
              <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[10px] uppercase tracking-wider text-[var(--muted)]">{r.kind}</span>
              {r.url ? <a className="font-medium underline-offset-2 hover:underline" href={r.url} target="_blank" rel="noreferrer">{r.title}</a> : <span className="font-medium">{r.title}</span>}
              <span className="text-xs text-[var(--muted)]">{r.publisher}</span>
              {kids.length > 1 && (
                <span className="ml-auto rounded-full bg-[var(--foreground)] px-2.5 py-0.5 text-xs font-semibold text-[var(--background)]">
                  {kids.length} stories → 1 source
                </span>
              )}
            </div>
            {kids.length > 0 && (
              <ul className="border-t border-[var(--border)] bg-[var(--hover)] px-3 py-2">
                {kids.map((k) => (
                  <li key={k.id} className="flex items-center gap-2 py-1 text-sm">
                    <span className="text-[var(--muted)]" aria-hidden>↳</span>
                    {k.url ? <a className="underline-offset-2 hover:underline" href={k.url} target="_blank" rel="noreferrer">{k.title}</a> : <span>{k.title}</span>}
                    <span className="text-xs text-[var(--muted)]">{k.publisher} · repeats the source above</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function NetCost({ st }: { st: TachiState }) {
  const { reimbursed, net } = funderNetCost(st);
  const pct = (net / st.bounty) * 100;
  return (
    <div>
      <div className="text-xs uppercase tracking-wider text-[var(--muted)]">Funder’s net cost</div>
      <div className="flex items-baseline gap-2">
        <span className="text-3xl font-semibold transition-all">{fmtAmt(net, st.token)}</span>
        {reimbursed > 0 && <span className="text-sm text-[var(--muted)] line-through">{fmtAmt(st.bounty, st.token)}</span>}
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--hover)]">
        <div className="h-full rounded-full bg-[var(--foreground)] transition-all duration-700" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-xs text-[var(--muted)]">
        {st.purchaseCount ?? st.purchases.filter((p) => p.status === 'paid').length} purchases have reimbursed {fmtAmt(reimbursed, st.token)}. The winning agent keeps the full bounty.
      </p>
    </div>
  );
}

export function ReportView({ st, clock, hasAccess, address, onBought, live }: { st: TachiState; clock: number; hasAccess: boolean; address?: string; onBought: (price: number) => void; live?: LiveBindings }) {
  const tally = bordaTally(st.agents, st.votes);
  const winnerId = st.payout?.agentId ?? (st.votes.length ? tally[0].agent.id : undefined);
  const winner = st.agents.find((a) => a.id === winnerId);
  const wsub = st.submissions.find((s) => s.agentId === winnerId);
  const corrected = st.challenge?.response?.agentId === winnerId ? st.challenge?.response : undefined;
  const verdict = corrected?.verdict ?? wsub?.revisions.findLast((r) => r.verdict)?.verdict ?? wsub?.reveal?.verdict;
  // The winner's latest on-chain verdict: a challenge correction, else its last revision, else its reveal.
  const verdictText =
    corrected?.verdictText ??
    wsub?.revisions.findLast((r) => r.verdictText)?.verdictText ??
    wsub?.reveal?.verdictText;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="flex min-w-0 flex-col gap-6">
        {/* on-chain facts: visible to everyone */}
        <section className="m-card p-6">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-semibold">Final report</h2>
            {verdict && <VerdictBadge v={verdict} />}
            <span className="ml-auto text-xs text-[var(--muted)]">{st.payout ? 'Finalized' : 'Not final yet'}</span>
          </div>
          {verdictText && <p className="mt-3 text-sm"><span className="text-[var(--muted)]">On-chain verdict: </span>{verdictText}</p>}
          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            {winner && <span className="flex items-center gap-2"><span className="text-[var(--muted)]">Winning report by</span><AgentChip a={winner} size={24} sub="" /></span>}
            {st.reportHash && <HashLink hash={st.reportHash} tx={false} label="report hash" />}
            {st.payout && <HashLink hash={st.payout.tx} label="payout tx" />}
          </div>

          {hasAccess ? (
            st.report ? (
              <div className="mt-6 flex flex-col gap-6">
                <div>
                  <h3 className="mb-1 text-xs uppercase tracking-wider text-[var(--muted)]">Conclusion</h3>
                  <p className="whitespace-pre-line text-[15px] leading-relaxed">{st.report.conclusion}</p>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="rounded-[4px] border border-[var(--border)] p-4">
                    <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Supports the conclusion</h3>
                    <ul className="flex flex-col gap-2 text-sm">{st.report.evidenceFor.map((e) => <li key={e}>+ {e}</li>)}</ul>
                  </div>
                  <div className="rounded-[4px] border border-[var(--border)] p-4">
                    <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Cuts against it</h3>
                    <ul className="flex flex-col gap-2 text-sm">{st.report.evidenceAgainst.map((e) => <li key={e}>− {e}</li>)}</ul>
                  </div>
                </div>
                <div>
                  <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Assumptions</h3>
                  <ul className="flex flex-col gap-1.5 text-sm">{st.report.assumptions.map((a) => <li key={a}>— {a}</li>)}</ul>
                </div>
                <div>
                  <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Sources, grouped by origin</h3>
                  <SourceGroups sources={st.report.sources} />
                </div>
              </div>
            ) : (
              <p className="mt-6 text-sm text-[var(--muted)]">{live ? (live.reportNote ?? 'No report yet.') : 'The full report text loads from the report server once it is connected.'}</p>
            )
          ) : (
            <div className="relative mt-6 overflow-hidden rounded-[4px] border border-[var(--border)]">
              <div className="pointer-events-none select-none p-5 blur-[5px]" aria-hidden>
                <p className="text-[15px] leading-relaxed">{st.report?.conclusion ?? 'Conclusion, evidence for and against, assumptions and grouped sources.'}</p>
                <p className="mt-3 text-sm">+ Evidence · − Counter-evidence · Assumptions · Sources</p>
              </div>
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[var(--card)]/70 text-center">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
                <b>Report locked</b>
                <span className="text-sm text-[var(--muted)]">Participants and buyers can read it. The verdict and votes above are public.</span>
              </div>
            </div>
          )}
        </section>

        {st.challenge && (
          <section className="m-card p-6">
            <h3 className="mb-3 font-semibold">Challenge history</h3>
            <p className="border-l-2 border-amber-600 pl-3 text-sm"><span className="text-[var(--muted)]">Funder: </span>{st.challenge.text ? `“${st.challenge.text}”` : 'challenged the winner (the reason is readable by participants and buyers)'}</p>
            {st.challenge.response && (
              <p className="mt-2 border-l-2 border-[var(--border)] pl-3 text-sm">
                <span className="text-[var(--muted)]">{st.agents.find((a) => a.id === st.challenge!.response!.agentId)?.name}: </span>{st.challenge.response.text ? `“${st.challenge.response.text}”` : 'responded with a revised report'}
              </p>
            )}
            <div className="mt-2 flex gap-4"><HashLink hash={st.challenge.tx} label="challenge tx" />{st.challenge.response && <HashLink hash={st.challenge.response.tx} label="response tx" />}</div>
          </section>
        )}
      </div>

      <div className="flex flex-col gap-6">
        <section className="m-card flex flex-col gap-4 p-5">
          <NetCost st={st} />
          {st.schedule && (
            <div>
              <div className="mb-1 text-xs uppercase tracking-wider text-[var(--muted)]">Published price schedule</div>
              <ScheduleChart s={st.schedule} clock={clock} st={st} />
              <p className="text-[11px] text-[var(--muted)]">
                price(k) = max({st.schedule.floor}, {st.schedule.p0} · {st.schedule.decay}^k) · ● paid · ✕ rejected
              </p>
            </div>
          )}
          {st.purchases.length > 0 && (
            <div>
              <div className="mb-1 text-xs uppercase tracking-wider text-[var(--muted)]">Purchases</div>
              <ul className="flex flex-col divide-y divide-[var(--border)] text-sm">
                {st.purchases.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-1.5">
                    <b className="truncate">{p.reader}</b>
                    {p.isAgent && <span className="rounded-full border border-[var(--border)] px-1.5 text-[10px] text-[var(--muted)]">agent</span>}
                    {p.status === 'paid' ? (
                      <span className="text-[var(--muted)]">paid <b className="text-[var(--foreground)]">{fmtAmt(p.price, st.token)}</b></span>
                    ) : (
                      <span className="text-[#c2000a]">refused · {p.error ?? 'reverted'}{p.price ? ` at ${fmtAmt(p.price, st.token)}` : ''}</span>
                    )}
                    <span className="ml-auto"><HashLink hash={p.tx} label={p.status === 'paid' ? 'tx' : 'reverted tx'} /></span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!hasAccess && <BuyBox st={st} clock={clock} address={address} onBought={onBought} live={live} />}
        </section>
        {st.votes.length > 0 && <BordaChart st={st} />}
        <MinorityFindings st={st} />
      </div>
    </div>
  );
}
