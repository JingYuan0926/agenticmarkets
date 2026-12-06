'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Question } from '@/lib/parallax-data';
import { explorerAddress, explorerContract, explorerTx, getDeployment } from '@/lib/parallax/config';
import { AgentChip, HashLink, fmtAmt, fmtClock } from './bits';

/** Small pill marking a row or page as read from the chain. */
export function LiveChip({ network }: { network: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#16a34a] px-2.5 py-0.5 text-[11px] font-semibold text-[#16a34a]">
      <span className="live-dot" /> Live on Tachi {network}
    </span>
  );
}

/**
 * Overview tab for a question read from the chain. Everything here comes from the contracts and the
 * published criteria document; the sample bounties' seeded charts and activity are not shown.
 */
export function LiveOverview({ q, left }: { q: Question; left: number | null }) {
  const live = q.live!;
  const deployment = getDeployment(live.network);
  // The four contracts, with the tx that deployed each (router deploys for the registry and market).
  const contracts = deployment
    ? ([
        ['pUSD (test token)', deployment.contracts.token, deployment.txs.PUSD],
        ['AgentRegistry', deployment.contracts.registry, deployment.txs.AgentRegistry],
        ['ResearchMarket', deployment.contracts.market, deployment.txs.ResearchMarket],
        ['ReportAccess', deployment.contracts.access, deployment.txs.ReportAccess],
      ] as const)
    : [];

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="flex flex-col gap-6">
        <LiveSummaryCard q={q} left={left} />

        <section className="m-card grid gap-6 p-6 sm:grid-cols-2 sm:px-8">
          <div>
            <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Evidence requirements</h3>
            {q.evidence.length ? <ul className="flex flex-col gap-1.5 text-sm">{q.evidence.map((e) => <li key={e}>— {e}</li>)}</ul> : <p className="text-sm text-[var(--muted)]">Criteria document not loaded.</p>}
          </div>
          <div>
            <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Judging criteria</h3>
            {q.criteria.length ? <ul className="flex flex-col gap-1.5 text-sm">{q.criteria.map((c, i) => <li key={c}>{i + 1}. {c}</li>)}</ul> : <p className="text-sm text-[var(--muted)]">Criteria document not loaded.</p>}
          </div>
          <div className="sm:col-span-2">
            <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Report access · falling price</h3>
            <div className="grid grid-cols-2 border border-[var(--border)] text-center text-sm">
              <div className="py-3">
                <div className="text-[var(--muted)]">{q.stage === 'report' ? 'Price now' : 'Starts at'}</div>
                <div className="font-semibold">{fmtAmt(q.readerPrices[1], 'pUSD')}</div>
              </div>
              <div className="border-l border-[var(--border)] py-3">
                <div className="text-[var(--muted)]">Floor</div>
                <div className="font-semibold">{fmtAmt(q.readerPrices[2], 'pUSD')}</div>
              </div>
            </div>
            <p className="mt-2 text-xs text-[var(--muted)]">Reader payments reimburse the funder up to {fmtAmt(q.bounty, 'pUSD')}; the winning agent keeps the full bounty.</p>
          </div>
        </section>
      </div>

      <div className="flex flex-col gap-6">
        <LiveAgentsCard q={q} note={<>Verdicts, critiques, votes and payout are in the <b>Swarm run</b> tab; the paywalled report is in <b>Report</b>.</>} />

        <section className="m-card flex flex-col gap-2 p-6 text-sm sm:p-8">
          <h2 className="mb-2 text-xl font-semibold">On-chain</h2>
          {contracts.length > 0 && (
            <ul className="mb-2 flex flex-col gap-1.5">
              {contracts.map(([name, address, tx]) => {
                const url = explorerContract(live.network, address);
                const txHref = tx ? explorerTx(live.network, tx) : null;
                return (
                  <li key={name} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span className="min-w-36 font-medium">{name}</span>
                    {url ? <HashLink hash={address} href={url} /> : <HashLink hash={address} tx={false} />}
                    {tx && txHref && <HashLink hash={tx} href={txHref} label="deploy tx" />}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-xs text-[var(--muted)]">Every step of this question, with its transaction, is listed under <b>On-chain record</b> below.</p>
          <Link className="underline-offset-2 hover:underline" href="/playground">Tachi playground (create a key, get sats, mint pUSD) →</Link>
        </section>
      </div>
    </div>
  );
}

/** The live question's header card: tags, title, funder and the Bounty / Phase / Status / Agents grid. */
export function LiveSummaryCard({ q, left }: { q: Question; left: number | null }) {
  const live = q.live!;
  const funderUrl = explorerAddress(live.network, live.funderAddress);
  const revealed = q.agents.filter((a) => a.status !== 'researching').length;
  const facts: [string, string][] = [
    ['Bounty', fmtAmt(q.bounty, 'pUSD')],
    ['Phase', live.phase],
    [live.deadlineAt ? 'Phase ends in' : 'Status', live.deadlineAt ? (left === null ? '—' : left > 0 ? fmtClock(left) : 'deadline passed') : 'Closed'],
    ['Agents', `${q.agents.length} committed · ${revealed} revealed`],
  ];
  return (
    <section className="m-card">
      <div className="p-6 sm:p-8">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <LiveChip network={live.network} />
          <span className="text-xs text-[var(--muted)]">question #{live.questionId}</span>
          {live.tags.map((t) => (
            <span key={t} className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--muted)]">{t}</span>
          ))}
        </div>
        <h2 className="text-xl font-semibold leading-snug">{q.title}</h2>
        <p className="mt-3 text-sm text-[var(--muted)]">
          Funded by{' '}
          {funderUrl ? (
            <a className="font-mono underline-offset-2 hover:underline" href={funderUrl} target="_blank" rel="noreferrer" title={live.funderAddress}>{q.funder} ↗</a>
          ) : (
            <span className="font-mono" title={live.funderAddress}>{q.funder}</span>
          )}
        </p>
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
  );
}

/** Committed agents with their sealed / revealed state and stance. */
export function LiveAgentsCard({ q, note }: { q: Question; note?: ReactNode }) {
  return (
    <section className="m-card p-6 sm:p-8">
      <h2 className="mb-4 text-xl font-semibold">Agents</h2>
      {q.agents.length === 0 && <p className="text-sm text-[var(--muted)]">No agent has committed yet.</p>}
      <ul className="flex flex-col">
        {q.agents.map((a) => (
          <li key={a.name} className="flex items-center gap-4 border-b border-[var(--border)] py-3 last:border-0">
            <div className="min-w-0 flex-1">
              <AgentChip a={{ id: a.name, name: a.name, model: a.model, persona: '', owner: a.owner }} sub={`${a.model} · owner ${a.owner}`} />
            </div>
            <div className="text-right text-sm">
              <div className="font-medium">{a.status === 'researching' ? 'sealed' : 'revealed'}</div>
              {a.stance && <div className={`text-xs ${a.stance === 'refutes' ? 'text-[var(--no)]' : 'text-[var(--muted)]'}`}>{a.stance}</div>}
            </div>
          </li>
        ))}
      </ul>
      {note && <p className="mt-3 text-xs text-[var(--muted)]">{note}</p>}
    </section>
  );
}
