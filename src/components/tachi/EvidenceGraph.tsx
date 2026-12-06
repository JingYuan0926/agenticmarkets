'use client';

import { useMemo, useState, type KeyboardEvent } from 'react';
import { bordaTally, type Source, type TachiState } from '@/lib/tachi/view-types';

/**
 * Evidence graph: the question in the middle, each agent around it, each agent's cited sources
 * attached to it, and critique edges between agents. Pure SVG with a deterministic layout (same data,
 * same picture). Sources come from each agent's latest readable report.
 */

const W = 720;
const H = 440;
const CX = W / 2;
const CY = H / 2 + 6;
const MAX_SOURCES = 6;

const C = {
  bg: '#07110c',
  question: '#c8f7dc',
  questionText: '#064e3b',
  agent: '#00a86b',
  agentText: '#ecfdf5',
  source: '#6ee7b7',
  edge: 'rgba(167, 243, 208, 0.28)',
  sourceEdge: 'rgba(110, 231, 183, 0.22)',
  critique: '#fbbf24',
  winner: '#fef08a',
  label: 'rgba(209, 250, 229, 0.78)',
  faint: 'rgba(209, 250, 229, 0.45)',
};

type Pt = { x: number; y: number };
type NodeInfo = { id: string; kind: 'question' | 'agent' | 'source'; label: string; detail?: string; url?: string };

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const hostOf = (url?: string) => {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
const sourceLabel = (s: Source) => s.publisher || hostOf(s.url) || s.title;
const sourceKey = (s: Source) => (s.url || s.title).toLowerCase();
const initials = (name: string) => {
  const parts = name.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
};
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Point at `dist` from `a` towards `b`. */
function toward(a: Pt, b: Pt, dist: number): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: a.x + (dx / len) * dist, y: a.y + (dy / len) * dist };
}

/** Deterministic background specks (fixed seed). */
const SPECKS = (() => {
  let h = 0x9e3779b9;
  const r = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
  return Array.from({ length: 36 }, (_, i) => ({ i, x: r() * W, y: r() * H, r: 0.6 + r() * 1.1 }));
})();

export function EvidenceGraph({ st, questionTitle }: { st: TachiState; questionTitle: string }) {
  const [sel, setSel] = useState<string | null>(null);

  const g = useMemo(() => {
    const n = st.agents.length;
    const start = n === 2 ? 180 : -90;
    const agents = st.agents.map((a, i) => {
      const ang = start + (i * 360) / Math.max(1, n);
      const p = { x: CX + Math.cos(rad(ang)) * 160, y: CY + Math.sin(rad(ang)) * 118 };
      return { a, ang, p };
    });
    const posOf = new Map(agents.map((x) => [x.a.id, x.p]));

    // Which agents cite each source (by URL, else title): shared sources get an extra faint edge.
    const citedBy = new Map<string, string[]>();
    for (const s of st.submissions) for (const src of s.sources ?? []) {
      const k = sourceKey(src);
      const list = citedBy.get(k) ?? [];
      if (!list.includes(s.agentId)) list.push(s.agentId);
      citedBy.set(k, list);
    }

    const sources = agents.flatMap(({ a, ang, p }) => {
      const all = st.submissions.find((s) => s.agentId === a.id)?.sources ?? [];
      const shown = all.length > MAX_SOURCES ? all.slice(0, MAX_SOURCES - 1) : all;
      const extra = all.length - shown.length;
      const count = shown.length + (extra > 0 ? 1 : 0);
      const spread = Math.min(150, 34 * Math.max(0, count - 1));
      return Array.from({ length: count }, (_, k) => {
        const dir = ang + (count > 1 ? -spread / 2 + (k * spread) / (count - 1) : 0);
        const dist = 74 + (k % 2) * 16;
        const sp = {
          x: Math.min(W - 10, Math.max(10, p.x + Math.cos(rad(dir)) * dist)),
          y: Math.min(H - 12, Math.max(12, p.y + Math.sin(rad(dir)) * dist * 0.85)),
        };
        const cos = Math.cos(rad(dir));
        const anchor: 'start' | 'end' | 'middle' = cos > 0.35 ? 'start' : cos < -0.35 ? 'end' : 'middle';
        const s = k < shown.length ? shown[k] : undefined;
        const others = s ? (citedBy.get(sourceKey(s)) ?? []).filter((id) => id !== a.id) : [];
        return {
          id: `${a.id}:${k}`,
          agentId: a.id,
          p: sp,
          anchor,
          below: Math.sin(rad(dir)) > 0.35,
          info: (s
            ? { id: `${a.id}:${k}`, kind: 'source', label: sourceLabel(s), detail: `${s.title}${s.publisher ? ` · ${s.publisher}` : ''} · cited by ${a.name}`, url: s.url }
            : { id: `${a.id}:${k}`, kind: 'source', label: `+${extra} more`, detail: `${extra} more sources cited by ${a.name}` }) as NodeInfo,
          shared: others.map((id) => posOf.get(id)).filter((x): x is Pt => Boolean(x)),
          k,
        };
      });
    });

    // Critique edges, one per (from, to) pair, bowed away from the centre; A→B and B→A bow differently.
    const pairs = new Map<string, { from: string; to: string; count: number }>();
    for (const c of st.critiques) {
      if (!posOf.has(c.from) || !posOf.has(c.to) || c.from === c.to) continue;
      const key = `${c.from}>${c.to}`;
      pairs.set(key, { from: c.from, to: c.to, count: (pairs.get(key)?.count ?? 0) + 1 });
    }
    const critiques = [...pairs.values()].map(({ from, to, count }) => {
      const a = posOf.get(from)!;
      const b = posOf.get(to)!;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const out = toward({ x: CX, y: CY }, mid, Math.hypot(mid.x - CX, mid.y - CY) + (from < to ? 26 : 62));
      const s = toward(a, out, 22);
      const e = toward(b, out, 26);
      return { key: `${from}>${to}`, d: `M${s.x.toFixed(1)},${s.y.toFixed(1)} Q${out.x.toFixed(1)},${out.y.toFixed(1)} ${e.x.toFixed(1)},${e.y.toFixed(1)}`, count, label: { x: (s.x + 2 * out.x + e.x) / 4, y: (s.y + 2 * out.y + e.y) / 4 } };
    });

    const winnerId = st.payout?.agentId ?? (st.votes.length ? bordaTally(st.agents, st.votes)[0]?.agent.id : undefined);
    return { agents, sources, critiques, winnerId };
  }, [st]);

  const nodes = new Map<string, NodeInfo>([
    ['q', { id: 'q', kind: 'question', label: `Question #${st.questionId}`, detail: questionTitle }],
    ...g.agents.map(({ a }) => [`a:${a.id}`, { id: `a:${a.id}`, kind: 'agent', label: a.name, detail: `${a.model} · ${st.submissions.find((s) => s.agentId === a.id)?.sources?.length ?? 0} sources cited${a.id === g.winnerId ? (st.payout ? ' · winner' : ' · leading the vote') : ''}` }] as [string, NodeInfo]),
    ...g.sources.map((s) => [s.id, s.info] as [string, NodeInfo]),
  ]);
  const picked = sel ? nodes.get(sel) : undefined;
  const sourceCount = g.sources.length;
  const pick = (id: string) => setSel((x) => (x === id ? null : id));
  const keyPick = (id: string) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(id);
    }
  };

  return (
    <section className="overflow-hidden rounded-[10px] border border-black/40" style={{ background: C.bg }} aria-label="Evidence graph">
      <header className="flex flex-wrap items-baseline justify-between gap-2 px-5 pt-4">
        <h2 className="text-xl font-semibold text-[#ecfdf5]">Evidence graph</h2>
        <span className="text-xs" style={{ color: C.faint }}>
          {st.agents.length} agents · {sourceCount} sources · {st.critiques.length} critiques
        </span>
      </header>
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={`Evidence graph for question #${st.questionId}`}>
        <style>{`
          @keyframes eg-twinkle { 0%, 100% { opacity: .95 } 50% { opacity: .35 } }
          @keyframes eg-drift { 0%, 100% { transform: translate(0, 0) } 50% { transform: translate(1.5px, -2px) } }
          @keyframes eg-glow { 0%, 100% { opacity: .55 } 50% { opacity: .2 } }
          .eg-twinkle { animation: eg-twinkle 3.4s ease-in-out infinite; }
          .eg-drift { animation: eg-drift 6s ease-in-out infinite; transform-box: fill-box; }
          .eg-glow { animation: eg-glow 2.8s ease-in-out infinite; }
          .eg-node { cursor: pointer; outline: none; }
          .eg-node:focus-visible circle.eg-hit { stroke: #fff; stroke-width: 1.5; }
          @media (prefers-reduced-motion: reduce) { .eg-twinkle, .eg-drift, .eg-glow { animation: none; } }
        `}</style>
        <defs>
          <marker id="eg-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,1 L9,5 L0,9 z" fill={C.critique} />
          </marker>
          <radialGradient id="eg-halo">
            <stop offset="0" stopColor={C.question} stopOpacity="0.35" />
            <stop offset="1" stopColor={C.question} stopOpacity="0" />
          </radialGradient>
        </defs>

        {SPECKS.map((s) => (
          <circle key={s.i} cx={s.x} cy={s.y} r={s.r} fill={C.source} opacity={0.18} className="eg-twinkle" style={{ animationDelay: `${-(s.i * 0.53) % 3.4}s` }} />
        ))}

        {/* question → agent */}
        {g.agents.map(({ a, p }) => {
          const mid = { x: (CX + p.x) / 2, y: (CY + p.y) / 2 };
          const bend = toward(mid, { x: mid.x + (p.y - CY), y: mid.y - (p.x - CX) }, 14);
          return <path key={a.id} d={`M${CX},${CY} Q${bend.x.toFixed(1)},${bend.y.toFixed(1)} ${p.x.toFixed(1)},${p.y.toFixed(1)}`} fill="none" stroke={C.edge} strokeWidth={1.4} />;
        })}

        {/* agent → source, plus faint edges to other agents citing the same source */}
        {g.sources.map((s) => {
          const ap = g.agents.find((x) => x.a.id === s.agentId)!.p;
          const mid = { x: (ap.x + s.p.x) / 2, y: (ap.y + s.p.y) / 2 };
          const bend = toward(mid, { x: mid.x + (s.p.y - ap.y), y: mid.y - (s.p.x - ap.x) }, 6);
          return (
            <g key={`e-${s.id}`}>
              <path d={`M${ap.x.toFixed(1)},${ap.y.toFixed(1)} Q${bend.x.toFixed(1)},${bend.y.toFixed(1)} ${s.p.x.toFixed(1)},${s.p.y.toFixed(1)}`} fill="none" stroke={C.sourceEdge} strokeWidth={1} />
              {s.shared.map((o, i) => (
                <line key={i} x1={s.p.x} y1={s.p.y} x2={o.x} y2={o.y} stroke={C.sourceEdge} strokeWidth={0.8} strokeDasharray="2 4" />
              ))}
            </g>
          );
        })}

        {/* critiques */}
        {g.critiques.map((c) => (
          <g key={c.key}>
            <path d={c.d} fill="none" stroke={C.critique} strokeWidth={1.4} strokeOpacity={0.75} strokeDasharray="5 4" markerEnd="url(#eg-arrow)" />
            {c.count > 1 && (
              <text x={c.label.x} y={c.label.y} fontSize="9" fill={C.critique} textAnchor="middle">
                ×{c.count}
              </text>
            )}
          </g>
        ))}

        {/* sources */}
        {g.sources.map((s) => (
          <g key={s.id} className="eg-node" role="button" tabIndex={0} aria-label={s.info.label} onClick={() => pick(s.id)} onKeyDown={keyPick(s.id)}>
            <g className="eg-drift" style={{ animationDelay: `${-(s.k * 0.9)}s` }}>
              <circle className="eg-hit" cx={s.p.x} cy={s.p.y} r={9} fill="transparent" />
              <circle cx={s.p.x} cy={s.p.y} r={sel === s.id ? 6 : 4.5} fill={C.source} className="eg-twinkle" style={{ animationDelay: `${-(s.k * 0.61)}s` }} />
              <text
                x={s.p.x + (s.anchor === 'start' ? 8 : s.anchor === 'end' ? -8 : 0)}
                y={s.p.y + (s.anchor === 'middle' ? (s.below ? 16 : -9) : 3.5)}
                fontSize="9.5"
                fill={sel === s.id ? '#ffffff' : C.label}
                textAnchor={s.anchor}
              >
                {clip(s.info.label, 18)}
              </text>
              <title>{s.info.detail}</title>
            </g>
          </g>
        ))}

        {/* agents */}
        {g.agents.map(({ a, p }) => {
          const win = a.id === g.winnerId;
          const id = `a:${a.id}`;
          return (
            <g key={a.id} className="eg-node" role="button" tabIndex={0} aria-label={a.name} onClick={() => pick(id)} onKeyDown={keyPick(id)}>
              {win && <circle cx={p.x} cy={p.y} r={30} fill="none" stroke={C.winner} strokeWidth={1.2} className="eg-glow" />}
              <circle className="eg-hit" cx={p.x} cy={p.y} r={21} fill={C.agent} stroke={win ? C.winner : sel === id ? '#ffffff' : 'rgba(236,253,245,0.35)'} strokeWidth={win ? 2.4 : 1.2} />
              <text x={p.x} y={p.y + 4} fontSize="12" fontWeight="700" fill={C.agentText} textAnchor="middle">
                {initials(a.name)}
              </text>
              <text x={p.x} y={p.y + 38} fontSize="11" fontWeight="600" fill="#ecfdf5" textAnchor="middle">
                {clip(a.name, 24)}
              </text>
              {win && (
                <text x={p.x} y={p.y + 51} fontSize="8.5" fontWeight="700" letterSpacing="1.5" fill={C.winner} textAnchor="middle">
                  {st.payout ? 'WINNER' : 'LEADING'}
                </text>
              )}
              <title>{a.name}</title>
            </g>
          );
        })}

        {/* question */}
        <g className="eg-node" role="button" tabIndex={0} aria-label={`Question #${st.questionId}`} onClick={() => pick('q')} onKeyDown={keyPick('q')}>
          <circle cx={CX} cy={CY} r={58} fill="url(#eg-halo)" className="eg-glow" />
          <circle className="eg-hit" cx={CX} cy={CY} r={32} fill={C.question} stroke={sel === 'q' ? '#ffffff' : 'none'} strokeWidth={1.5} />
          <text x={CX} y={CY - 2} fontSize="9" fontWeight="600" letterSpacing="1" fill={C.questionText} textAnchor="middle">
            QUESTION
          </text>
          <text x={CX} y={CY + 12} fontSize="13" fontWeight="700" fill={C.questionText} textAnchor="middle">
            #{st.questionId}
          </text>
          <title>{questionTitle}</title>
        </g>
      </svg>

      <footer className="flex min-h-[52px] flex-wrap items-center gap-x-5 gap-y-1 border-t border-white/10 px-5 py-2.5 text-xs" style={{ color: C.faint }}>
        {picked ? (
          <span className="min-w-0 flex-1 break-words text-[#ecfdf5]">
            <b>{picked.label}</b>
            {picked.detail && <span style={{ color: C.label }}> · {picked.detail}</span>}
            {picked.url && (
              <>
                {' · '}
                <a className="underline underline-offset-2" href={picked.url} target="_blank" rel="noreferrer">
                  {clip(picked.url, 80)} ↗
                </a>
              </>
            )}
          </span>
        ) : (
          <>
            <span className="flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="4" fill={C.agent} /></svg>agent</span>
            <span className="flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="3" fill={C.source} /></svg>cited source</span>
            <span className="flex items-center gap-1.5"><svg width="18" height="6" aria-hidden><line x1="0" y1="3" x2="18" y2="3" stroke={C.critique} strokeDasharray="4 3" /></svg>critique</span>
            {g.winnerId && <span className="flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="4" fill="none" stroke={C.winner} /></svg>{st.payout ? 'winner' : 'leading'}</span>}
            <span className="ml-auto">
              {st.agents.length === 0
                ? 'Agents appear when they commit.'
                : sourceCount === 0
                  ? 'Sources appear once reports are revealed and readable by this wallet.'
                  : 'Click a node for its label and link.'}
            </span>
          </>
        )}
      </footer>
    </section>
  );
}
