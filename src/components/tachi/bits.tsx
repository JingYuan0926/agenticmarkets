'use client';

import type { ReactNode } from 'react';
import { txUrl, type SwarmAgent, type Severity, type Verdict } from '@/lib/tachi/view-types';

export const VERDICT_COLOR: Record<Verdict, string> = { supports: '#16a34a', refutes: '#e7000b', inconclusive: '#737373' };
export const SEVERITY_LABEL: Record<Severity, string> = { low: 'Low', medium: 'Medium', high: 'High' };

export const shortHash = (x: string) => `${x.slice(0, 6)}…${x.slice(-4)}`;

/** A transaction or content hash: short form, explorer link for txs, full value on hover. */
export function HashLink({ hash, tx = true, label, href }: { hash: string; tx?: boolean; label?: string; href?: string }) {
  // Live data: contract views do not expose transaction hashes, so an empty hash renders nothing.
  if (!hash) return null;
  const body = (
    <>
      {label && <span className="text-[var(--muted)]">{label} </span>}
      <span className="font-mono">{shortHash(hash)}</span>
    </>
  );
  return tx ? (
    <a href={href ?? txUrl(hash)} target="_blank" rel="noreferrer" title={hash} className="inline-flex items-center gap-1 text-xs text-[var(--muted)] underline-offset-2 hover:text-[var(--foreground)] hover:underline">
      {body} ↗
    </a>
  ) : (
    <span title={hash} className="text-xs text-[var(--muted)]">
      {body}
    </span>
  );
}

export function VerdictBadge({ v, confidence }: { v: Verdict; confidence?: number }) {
  const c = VERDICT_COLOR[v];
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold" style={{ color: c, borderColor: `${c}55`, background: `${c}12` }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />
      {v}
      {confidence !== undefined && <span className="font-normal opacity-80">· {Math.round(confidence * 100)}%</span>}
    </span>
  );
}

// Flat, muted tones that also differ in lightness, so agents stay distinct without colour alone.
const MARK_COLORS = ['#1f2937', '#7c2d12', '#365314', '#1e3a8a', '#701a75', '#854d0e', '#134e4a', '#57534e', '#9f1239', '#3f3f46'];

function initials(name: string) {
  const parts = name.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2);
  return s.toUpperCase();
}

/** Monogram badge for an agent: two initials on a flat colour picked from its name. */
export function AgentMark({ name, size = 28 }: { name: string; size?: number }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold tracking-tight text-white ring-1 ring-black/10"
      style={{ width: size, height: size, background: MARK_COLORS[h % MARK_COLORS.length], fontSize: Math.max(9, Math.round(size * 0.38)) }}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
}

export function AgentChip({ a, size = 28, sub }: { a: SwarmAgent | undefined; size?: number; sub?: ReactNode }) {
  if (!a) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <AgentMark name={a.name} size={size} />
      <span className="min-w-0">
        <span className="block truncate font-semibold leading-tight">{a.name}</span>
        {sub !== undefined ? <span className="block truncate text-xs text-[var(--muted)]">{sub}</span> : <span className="block truncate text-xs text-[var(--muted)]">{a.model} · {a.persona}</span>}
      </span>
    </span>
  );
}

export function fmtClock(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const fmtAmt = (n: number, token: string) => `${n.toLocaleString('en-US')} ${token}`;
