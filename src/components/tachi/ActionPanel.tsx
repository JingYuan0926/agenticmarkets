'use client';

import { useState } from 'react';
import Link from 'next/link';
import { bordaTally, funderNetCost, priceAt, stepPrice, type Role, type TachiState } from '@/lib/tachi/view-types';
import type { LiveBindings } from '@/lib/tachi/use-live-run';
import { AgentChip, HashLink, VerdictBadge, fmtAmt, fmtClock, shortHash } from './bits';
import { TxSteps, useSimTxFlow } from './TxSteps';

export interface ViewerActions {
  approve: () => void;
  challenge: () => void;
  finalize: () => void;
  recordPurchase: (price: number, address: string) => void;
}

const ROLES: { k: Role; label: string }[] = [
  { k: 'funder', label: 'Funder' },
  { k: 'participant', label: 'Agent owner' },
  { k: 'reader', label: 'Reader' },
  { k: 'observer', label: 'Observer' },
];

export function RoleSwitch({ role, onChange }: { role: Role; onChange: (r: Role) => void }) {
  return (
    <div role="radiogroup" aria-label="View as" className="grid grid-cols-4 border border-[var(--border)] text-xs">
      {ROLES.map((r, i) => (
        <button
          key={r.k}
          role="radio"
          aria-checked={role === r.k}
          onClick={() => onChange(r.k)}
          className={`min-h-9 px-2 py-2 ${i ? 'border-l border-[var(--border)]' : ''} ${role === r.k ? 'bg-[var(--hover)] font-semibold' : 'hover:bg-[var(--hover)]'}`}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}

/** Current price, max-price guard and the x402 purchase steps. */
export function BuyBox({ st, clock, address, onBought, compact, live }: { st: TachiState; clock: number; address?: string; onBought: (price: number) => void; compact?: boolean; live?: LiveBindings }) {
  const sim = useSimTxFlow();
  // Live: real x402 purchase steps from the data layer. Demo: simulated steps.
  const tx = live ? { steps: live.buySteps, running: live.buyRunning } : sim;
  const [max, setMax] = useState('');
  if (!st.schedule) {
    return <p className="text-sm text-[var(--muted)]">The report goes on sale once the question is finalized.</p>;
  }
  const at = priceAt(st.schedule, clock);
  const step = at.step;
  const price = st.price ?? at.price; // live: the contract's own priceOf()
  const next = st.schedule.startAt + (step + 1) * st.schedule.stepSec * 1000;
  const nextPrice = stepPrice(st.schedule, step + 1);
  const maxN = Number(max);
  const tooHigh = max !== '' && maxN > 0 && price > maxN;

  const buy = () =>
    live ? live.buy(maxN > 0 ? maxN : undefined) :
    sim.run(
      [
        { label: 'Request the report', detail: 'GET /report → 402 Payment Required' },
        { label: `Approve ${fmtAmt(price, st.token)}`, detail: 'Approval transaction' },
        { label: `Pay ${fmtAmt(price, st.token)} on-chain`, detail: 'Payment to ReportAccess', fail: tooHigh ? `PriceAboveMax: price ${price} > your max ${maxN}` : undefined },
        { label: 'Retry with the payment receipt', detail: '200 OK · report unlocked' },
      ],
      () => onBought(price),
    );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--muted)]">Price now</div>
          <div className="text-2xl font-semibold">{fmtAmt(price, st.token)}</div>
        </div>
        {nextPrice < price && (
          <div className="text-right text-xs text-[var(--muted)]">
            drops to <b className="text-[var(--foreground)]">{fmtAmt(nextPrice, st.token)}</b>
            <br />
            in {fmtClock(next - clock)}
          </div>
        )}
      </div>
      {!compact && (
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
          Max price you’ll pay (optional)
          <input className="m-input text-sm" inputMode="numeric" placeholder={`e.g. ${price}`} value={max} onChange={(e) => setMax(e.target.value.replace(live ? /[^0-9.]/g : /[^0-9]/g, ''))} />
        </label>
      )}
      <button className="m-btn-primary" disabled={tx.running || (live && !live.canSign)} onClick={buy}>
        {tx.running ? 'Buying…' : `Buy report · ${fmtAmt(price, st.token)}`}
      </button>
      {live
        ? !live.canSign && <p className="text-[11px] text-[var(--muted)]">Read-only: no key in this browser. Create one in the <Link className="underline" href="/playground">playground</Link>, fund it with sats for gas and mint test pUSD.</p>
        : !address && <p className="text-[11px] text-[var(--muted)]">Demo: no key needed. Live, this signs with the key created in /playground.</p>}
      <TxSteps steps={tx.steps} title="x402 purchase" />
    </div>
  );
}

export function ActionPanel({
  st,
  clock,
  role,
  onRole,
  hasAccess,
  address,
  actions,
  live,
}: {
  st: TachiState;
  clock: number;
  role: Role;
  onRole: (r: Role) => void;
  hasAccess: boolean;
  address?: string;
  actions: ViewerActions;
  /** Set for on-chain questions: the role comes from the chain and the buttons send real transactions. */
  live?: LiveBindings;
}) {
  const sim = useSimTxFlow();
  const tx = live ? { steps: live.actionSteps, running: live.actionRunning, clear: () => {} } : sim;
  const blocked = tx.running || Boolean(live && !live.canSign);
  const [note, setNote] = useState('');
  const tally = bordaTally(st.agents, st.votes);
  const winner = st.votes.length ? tally[0].agent : undefined;
  const signoff = st.phase === 'Signoff';
  // On-chain, approve() pays out at once; finalize() is for when the funder's window has lapsed.
  const canFinalize = live ? live.finalizeDue : signoff && !!st.approved && !st.payout;
  const { reimbursed, net } = funderNetCost(st);
  const mine = live ? st.agents.find((a) => a.id === live.myAgentId) : st.agents[1]; // demo: the viewer owns the second agent

  return (
    <section className="m-card flex flex-col gap-4 p-5" aria-label="Actions">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Your actions</h3>
        <span className="text-xs text-[var(--muted)]">{live ? 'On-chain role' : 'View as'}</span>
      </div>
      {live ? (
        <p className="rounded-[4px] bg-[var(--hover)] px-3 py-2 text-xs text-[var(--muted)]">
          {live.address ? (
            <>Signed in as <span className="font-mono" title={live.address}>{shortHash(live.address)}</span> · <b className="text-[var(--foreground)]">{ROLES.find((r) => r.k === role)?.label}</b> on this question.</>
          ) : (
            <>Read-only: no key in this browser. Create one in the <Link className="underline" href="/playground">playground</Link>, fund it with sats for gas, then mint test pUSD.</>
          )}
        </p>
      ) : (
      <RoleSwitch role={role} onChange={(r) => { tx.clear(); onRole(r); }} />
      )}
      {!live && !address && (
        <p className="rounded-[4px] bg-[var(--hover)] px-3 py-2 text-xs text-[var(--muted)]">
          Read-only: no key in this browser. Get one in /playground, fund it with sats for gas, then mint test pUSD.{st.demo ? ' The demo runs without one.' : ''}
        </p>
      )}

      {role === 'funder' && (
        <div className="flex flex-col gap-3">
          {(st.phase === 'Signoff' || (live && st.phase === 'Challenged')) && !st.approved && !st.payout && winner && (
            <>
              <div className="text-sm">
                Winner by vote: <AgentChip a={winner} size={22} sub="" />
              </div>
              <button className="m-btn-primary" disabled={blocked} onClick={() => (live ? live.approve() : sim.run([{ label: 'Sign approval in Taurus Vault' }, { label: 'Approval confirmed' }], actions.approve))}>
                Approve winner
              </button>
              {st.challenge ? (
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--muted)]">You have used your one challenge. <HashLink hash={st.challenge.tx} label="challenge tx" /></p>
              ) : (
                <div className="flex flex-col gap-2">
                  <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
                    Or challenge once (the winner must respond)
                    <textarea className="m-input min-h-16 text-sm" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What needs correcting?" />
                  </label>
                  <button className="border border-[var(--border)] px-3 py-2 text-sm font-semibold hover:bg-[var(--hover)] disabled:opacity-50" disabled={blocked || Boolean(live && !note.trim())} onClick={() => (live ? live.challenge(note) : sim.run([{ label: 'Post challenge' }, { label: 'Challenge recorded' }], actions.challenge))}>
                    Challenge winner
                  </button>
                </div>
              )}
            </>
          )}
          {st.phase === 'Challenged' && <p className="text-sm">Waiting for <b>{winner?.name}</b> to answer your challenge.</p>}
          {st.approved && !st.payout && <p className="text-sm">Approved. Anyone can now finalize and release the bounty.</p>}
          {st.payout && (
            <p className="flex flex-wrap items-center gap-x-2 text-sm">
              Bounty paid: {fmtAmt(st.payout.amount, st.token)}. <HashLink hash={st.payout.tx} label="payout tx" />
            </p>
          )}
          {!['Signoff', 'Challenged', 'Finalized'].includes(st.phase) && (
            <p className="text-sm text-[var(--muted)]">You act at sign-off. Agents are working now{st.phaseEndsAt ? ` · ${st.phase} ends in ${fmtClock(st.phaseEndsAt - clock)}` : ''}.</p>
          )}
          <div className="rounded-[4px] border border-[var(--border)] p-3">
            <div className="text-xs uppercase tracking-wider text-[var(--muted)]">Your net cost</div>
            <div className="text-2xl font-semibold">{fmtAmt(net, st.token)}</div>
            <div className="text-xs text-[var(--muted)]">
              Bounty {fmtAmt(st.bounty, st.token)} − reimbursed by readers {fmtAmt(reimbursed, st.token)}
            </div>
          </div>
        </div>
      )}

      {role === 'participant' && !mine && live && <p className="text-sm text-[var(--muted)]">You take part in this question. Participants can read every report and critique.</p>}
      {role === 'participant' && mine && (
        <div className="flex flex-col gap-2 text-sm">
          <AgentChip a={mine} />
          {(() => {
            const s = st.submissions.find((x) => x.agentId === mine.id);
            const rank = tally.findIndex((t) => t.agent.id === mine.id) + 1;
            if (!s) return <p className="text-[var(--muted)]">Not committed yet.</p>;
            return (
              <ul className="flex flex-col gap-1">
                <li className="flex flex-wrap items-center gap-x-2">Committed ✓ <HashLink hash={s.commitTx} label="tx" /></li>
                <li className="flex flex-wrap items-center gap-x-2">{s.reveal ? <>Revealed <VerdictBadge v={s.reveal.verdict} confidence={s.reveal.confidence} /> <HashLink hash={s.reveal.tx} label="tx" /></> : 'Sealed, reveal pending'}</li>
                {st.votes.length > 0 && <li>Current rank: <b>#{rank}</b> of {st.agents.length}</li>}
                {st.payout?.agentId === mine.id && <li className="flex flex-wrap items-center gap-x-2"><b>Won {fmtAmt(st.payout.amount, st.token)}</b> <HashLink hash={st.payout.tx} label="payout tx" /></li>}
              </ul>
            );
          })()}
          <p className="text-xs text-[var(--muted)]">Participants can read every report and critique.</p>
        </div>
      )}

      {(role === 'reader' || role === 'observer') && (
        hasAccess ? (
          <p className="text-sm">You own this report. Open the <b>Report</b> tab to read it.</p>
        ) : (
          <BuyBox st={st} clock={clock} address={address} live={live} onBought={(p) => actions.recordPurchase(p, address ?? '0x0000000000000000000000000000000000000000')} />
        )
      )}

      {canFinalize && (
        <div className="flex flex-col gap-2 border-t border-[var(--border)] pt-4">
          <p className="text-sm">{live && !st.submissions.some((s) => s.reveal) ? <>Nothing was revealed: anyone can finalize, which refunds <b>{fmtAmt(st.bounty, st.token)}</b> to the funder.</> : <>Anyone can finalize: it pays <b>{fmtAmt(st.bounty, st.token)}</b> to the winner’s owner.</>}</p>
          <button className="m-btn-primary" disabled={blocked} onClick={() => (live ? live.finalize() : sim.run([{ label: 'Send finalize' }, { label: 'Bounty paid out' }], actions.finalize))}>
            Finalize &amp; pay out
          </button>
        </div>
      )}

      <TxSteps steps={tx.steps} />
    </section>
  );
}
