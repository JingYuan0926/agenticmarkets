'use client';

import { explorerAddress, explorerTx } from '@/lib/parallax/config';
import { useState } from 'react';
import { describeEvent, type ParallaxEvent } from '@/lib/parallax/events';
import type { LiveBindings } from '@/lib/tachi/use-live-run';
import type { TachiState } from '@/lib/tachi/view-types';
import { AgentChip, HashLink, fmtAmt } from './bits';

const when = (ms: number) =>
  ms > 0 ? new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '—';

/** An address as a short explorer link (plain text on networks without an explorer). */
export function AddressLink({ network, address, label }: { network: LiveBindings['network']; address: string; label?: string }) {
  if (!address) return null;
  const href = explorerAddress(network, address);
  return href ? <HashLink hash={address} href={href} label={label} /> : <HashLink hash={address} tx={false} label={label} />;
}

/** A tx hash as a short explorer link. */
export function TxLink({ network, hash, label = 'tx' }: { network: LiveBindings['network']; hash: string; label?: string }) {
  if (!hash) return null;
  const href = explorerTx(network, hash);
  return href ? <HashLink hash={hash} href={href} label={label} /> : <HashLink hash={hash} tx={false} label={label} />;
}

type Row = { key: string; height: number; at: number; text: string; tx: string; tone?: 'refused' | 'money' };

/**
 * Every on-chain step of a live question, in chain order, each with its transaction on the Tachi
 * explorer; then the participants' addresses. Read from the contracts' event logs.
 */
export function OnChainRecord({ st, live, collapseAfter }: { st: TachiState; live: LiveBindings; /** Show only this many steps until expanded. */ collapseAfter?: number }) {
  const [expanded, setExpanded] = useState(false);
  const events = live.events;
  const agentName = (id: string | undefined) => st.agents.find((a) => a.id === id)?.name || (id && live.registrations.get(id)?.name) || `Agent #${id ?? '?'}`;
  const indexAgent = new Map((events ?? []).filter((e) => e.kind === 'Committed').map((e) => [e.index, e.agentId]));
  const names = {
    index: (i: number | undefined) => agentName(indexAgent.get(i)),
    agent: agentName,
    address: (a: string | undefined) => (a && a.toLowerCase() === st.funder.toLowerCase() ? 'the funder' : a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '?'),
  };

  const rows: Row[] = (events ?? []).map((e: ParallaxEvent) => ({
    key: `${e.txHash}:${e.logIndex}`,
    height: e.height,
    at: e.time ? e.time * 1000 : 0,
    text: describeEvent(e, names),
    tx: e.txHash,
    tone: e.kind === 'Finalized' || e.kind === 'AccessPurchased' ? 'money' : undefined,
  }));
  for (const p of st.purchases.filter((x) => x.status === 'rejected')) {
    rows.push({
      key: `refused-${p.tx}`,
      height: live.refused.find((r) => r.txHash.toLowerCase() === p.tx.toLowerCase())?.height ?? Number.MAX_SAFE_INTEGER,
      at: p.at,
      text: `${p.reader} tried to buy the report for ${fmtAmt(p.price, st.token)}: reverted with ${p.error ?? 'an error'}${p.limit !== undefined ? ` (spend limit ${fmtAmt(p.limit, st.token)})` : ''}`,
      tx: p.tx,
      tone: 'refused',
    });
  }
  // Logged steps are already in chain order; the stable sort slots refused buys in by block height.
  rows.sort((a, b) => a.height - b.height);
  const collapsed = !expanded && collapseAfter !== undefined && rows.length > collapseAfter;
  const shownRows = collapsed ? rows.slice(0, collapseAfter) : rows;

  return (
    <section className="m-card" aria-label="On-chain record">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] px-5 py-3">
        <h3 className="font-semibold">On-chain record</h3>
        <span className="text-xs text-[var(--muted)]">Every step of question #{st.questionId}, read from the contracts’ event logs. Click a hash to open it on the Tachi explorer.</span>
      </header>
      {events === null ? (
        <p className="px-5 py-4 text-sm text-[var(--muted)]">{live.eventsError ? `Could not read the event logs: ${live.eventsError}` : 'Reading the event logs…'}</p>
      ) : rows.length === 0 ? (
        <p className="px-5 py-4 text-sm text-[var(--muted)]">No events for this question yet.</p>
      ) : (
        <ol className="divide-y divide-[var(--border)]">
          {shownRows.map((r) => (
            <li key={r.key} className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-sm ${r.tone === 'refused' ? 'bg-[#e7000b0d]' : ''}`}>
              <span className="w-36 shrink-0 font-mono text-[11px] text-[var(--muted)]">{when(r.at)}</span>
              <span className={`min-w-0 flex-1 ${r.tone === 'refused' ? 'text-[#c2000a]' : r.tone === 'money' ? 'font-medium' : ''}`}>{r.text}</span>
              <TxLink network={live.network} hash={r.tx} label={r.tone === 'refused' ? 'reverted tx' : 'tx'} />
            </li>
          ))}
        </ol>
      )}
      {collapseAfter !== undefined && rows.length > collapseAfter && (
        <button className="w-full border-t border-[var(--border)] px-5 py-2 text-left text-xs text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--foreground)]" onClick={() => setExpanded((x) => !x)} aria-expanded={expanded}>
          {expanded ? 'Show fewer steps' : `Show all ${rows.length} steps`}
        </button>
      )}
      {live.eventsError && events !== null && <p className="border-t border-[var(--border)] px-5 py-2 text-[11px] text-[#c2000a]">Last log refresh failed: {live.eventsError}</p>}

      <div className="border-t border-[var(--border)] px-5 py-4">
        <h4 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Addresses</h4>
        <ul className="flex flex-col gap-2 text-sm">
          <li className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="min-w-40 font-semibold">Funder</span>
            <AddressLink network={live.network} address={st.funder} label="address" />
            <TxLink network={live.network} hash={st.created?.tx ?? ''} label="createQuestion tx" />
          </li>
          {st.agents.map((a) => {
            const reg = live.registrations.get(a.id);
            const operator = reg?.operator;
            return (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="min-w-40"><AgentChip a={a} size={22} sub="" /></span>
                <AddressLink network={live.network} address={reg?.owner ?? a.owner} label="owner" />
                {operator && operator.toLowerCase() !== (reg?.owner ?? a.owner).toLowerCase() && <AddressLink network={live.network} address={operator} label="operator" />}
                {reg && <TxLink network={live.network} hash={reg.txHash} label="registered" />}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
