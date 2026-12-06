'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { useConnection } from 'wagmi';
import { MODELS, STAGE_LABEL, currentReaderPrice, type Agent, type Question } from '@/lib/parallax-data';
import type { LiveEvent } from '@/lib/parallax-live';
import { TachiWorkflow } from '@/components/tachi/TachiWorkflow';
import { LiveChip, LiveOverview } from '@/components/tachi/LiveOverview';
import { StageChip, fmtLeft, usd } from './ui';

// ---------------------------------------------------------------- deterministic demo history

function seeded(id: string) {
  let h = 2166136261;
  for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

export const symbolOf = (q: Question) => q.id.replace(/[^a-z0-9]/gi, '').slice(0, 4).toUpperCase();

type Range = '24H' | '1W' | 'ALL';
const RANGE_POINTS: Record<Range, number> = { '24H': 9, '1W': 15, ALL: 25 };
const RANGE_LABELS: Record<Range, string[]> = {
  '24H': ['24h', '18h', '12h', '6h', 'now'],
  '1W': ['7d', '5d', '3d', '1d', 'now'],
  ALL: ['funded', '', 'mid', '', 'now'],
};

/** Random walk seeded by question id, pinned to the current live value at the end. */
function series(q: Question, range: Range): { pts: number[]; metric: 'supports' | 'agents' } {
  const n = RANGE_POINTS[range];
  const r = seeded(`${q.id}:${range}`);
  if (q.supportPct !== undefined && (q.stage === 'review' || q.stage === 'report')) {
    const end = q.supportPct;
    const pts: number[] = [];
    let v = Math.min(95, Math.max(5, end + (r() - 0.5) * 60));
    for (let i = 0; i < n - 1; i++) {
      pts.push(Math.round(v));
      v = Math.min(98, Math.max(2, v + (end - v) * 0.15 + (r() - 0.5) * 18));
    }
    pts.push(end);
    return { pts, metric: 'supports' };
  }
  const end = q.agents.length;
  const pts = Array.from({ length: n }, (_, i) => Math.round((end * Math.pow(i / (n - 1), 0.8 + r())) * 10) / 10);
  pts[n - 1] = end;
  return { pts: pts.map(Math.floor), metric: 'agents' };
}

// ---------------------------------------------------------------- small mono primitives

const Card = ({ children, className = '' }: { children: ReactNode; className?: string }) => (
  <section className={`m-card ${className}`}>{children}</section>
);

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: T[]; onChange: (v: T) => void }) {
  return (
    <div className="grid border border-[var(--border)]" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map((o, i) => (
        <button
          key={o}
          onClick={() => onChange(o)}
          className={`py-2 text-sm ${i ? 'border-l border-[var(--border)]' : ''} ${value === o ? 'bg-[var(--hover)] font-semibold' : 'hover:bg-[var(--hover)]/60'}`}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

function Pill({ icon, children }: { icon: 'cal' | 'check' | 'clip' | 'coin'; children: ReactNode }) {
  const paths: Record<typeof icon, ReactNode> = {
    cal: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M3 9h18M8 2v4M16 2v4" /></>,
    check: <><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>,
    clip: <path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7" />,
    coin: <><circle cx="12" cy="12" r="9" /><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .8-3 2s1.3 1.7 3 2 3 .8 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6v2M12 16v2" /></>,
  };
  return (
    <span className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] px-2.5 py-0.5 text-xs text-[var(--muted)]">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {paths[icon]}
      </svg>
      {children}
    </span>
  );
}

export const UP = '#16a34a';
export const DOWN = '#e7000b';

/** Trend-coloured area chart: green when the range ends higher than it started, red when lower. */
function AreaChart({ pts, labels, metric }: { pts: number[]; labels: string[]; metric: 'supports' | 'agents' }) {
  const W = 600, H = 240, P = 8;
  const color = pts[pts.length - 1] >= pts[0] ? UP : DOWN;

  // Scale the axis to the data (with headroom) so small moves are visible.
  const lo0 = Math.min(...pts), hi0 = Math.max(...pts);
  const pad = Math.max(metric === 'supports' ? 4 : 1, (hi0 - lo0) * 0.25);
  const lo = metric === 'agents' ? 0 : Math.max(0, Math.floor(lo0 - pad));
  const hi = metric === 'agents' ? Math.max(4, Math.ceil(hi0 * 1.25)) : Math.min(100, Math.ceil(hi0 + pad));
  const span = hi - lo || 1;

  const x = (i: number) => P + (i * (W - 2 * P)) / (pts.length - 1);
  const y = (v: number) => H - P - ((v - lo) / span) * (H - 2 * P);
  const line = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const area = `${line} L${x(pts.length - 1)},${H - P} L${x(0)},${H - P} Z`;
  const ticks = [0, 1 / 3, 2 / 3, 1].map((f) => lo + span * f);
  const fmt = (v: number) => (metric === 'supports' ? `${Math.round(v)}%` : `${Math.round(v)}`);
  const last = pts[pts.length - 1];

  return (
    <div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-56 w-full" preserveAspectRatio="none" role="img" aria-label="history chart">
          <defs>
            <linearGradient id="trend-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity="0.35" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <line key={t} x1={P} x2={W - P} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth="1" strokeDasharray={t === lo ? undefined : '3 5'} vectorEffect="non-scaling-stroke" />
          ))}
          <path d={area} fill="url(#trend-fill)" className="transition-all duration-700" />
          <path d={line} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" className="transition-all duration-700" />
        </svg>
        {/* y-axis labels */}
        {ticks.slice(1).map((t) => (
          <span key={t} className="pointer-events-none absolute left-1 -translate-y-1/2 bg-[var(--card)] px-1 text-[11px] text-[var(--muted)]" style={{ top: `${(y(t) / H) * 100}%` }}>
            {fmt(t)}
          </span>
        ))}
        {/* latest value: pulsing dot + label (HTML so it isn't stretched by the SVG) */}
        <span className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2" style={{ left: `${(x(pts.length - 1) / W) * 100}%`, top: `${(y(last) / H) * 100}%` }}>
          <span className="absolute inset-0 animate-ping rounded-full opacity-40" style={{ background: color }} />
          <span className="absolute inset-0 rounded-full border-2 border-[var(--card)]" style={{ background: color }} />
        </span>
        <span
          className="absolute -translate-x-full -translate-y-[160%] rounded-full px-2 py-0.5 text-xs font-semibold text-white"
          style={{ left: `${(x(pts.length - 1) / W) * 100}%`, top: `${(y(last) / H) * 100}%`, background: color }}
        >
          {fmt(last)}
        </span>
      </div>
      <div className="mt-3 flex justify-between text-sm text-[var(--muted)]">
        {labels.map((l, i) => <span key={i}>{l}</span>)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- activity model

interface Activity {
  key: string;
  who: string;
  initials?: string;
  verb: ReactNode;
  pill?: { icon: 'cal' | 'check' | 'clip' | 'coin'; text: string };
  kind: 'agents' | 'votes' | 'funding';
  minsAgo?: number;
  at?: number | null;
}

function buildActivity(q: Question, live: LiveEvent[]): Activity[] {
  const r = seeded(`${q.id}:act`);
  const out: Activity[] = [];
  let mins = 3;
  const step = () => (mins += 4 + Math.floor(r() * 20));
  for (const [i, a] of [...q.agents].reverse().entries()) {
    if (a.stance) {
      out.push({ key: `v${i}`, who: a.name, kind: 'votes', minsAgo: step(), verb: <>voted <b className="text-[var(--foreground)]">{a.stance}</b> in swarm review</>, pill: { icon: 'check', text: 'Swarm review' } });
    }
    if (a.status !== 'researching') {
      out.push({ key: `s${i}`, who: a.name, kind: 'agents', minsAgo: step(), verb: <>submitted evidence for <b className="text-[var(--foreground)]">{symbolOf(q)}</b></>, pill: { icon: 'clip', text: `${a.name.toLowerCase().replace(/[^a-z0-9]/g, '')}-evidence.md` } });
    }
    out.push({ key: `j${i}`, who: a.name, kind: 'agents', minsAgo: step(), verb: <>joined the pool with <b className="text-[var(--foreground)]">{a.model}</b></>, pill: { icon: 'cal', text: 'Independent research' } });
  }
  out.push({ key: 'f', who: q.funder, initials: 'FU', kind: 'funding', minsAgo: step() + 60, verb: <>funded the question with <b className="text-[var(--foreground)]">{usd(q.bounty)} USDC</b></>, pill: { icon: 'coin', text: 'Bounty escrowed' } });
  const liveRows: Activity[] = live.map((e) => ({
    key: e.id,
    who: e.text.split(' ')[0].replace(/[“”]/g, ''),
    kind: e.kind === 'vote' ? 'votes' : e.kind === 'new' || e.kind === 'funded' ? 'funding' : 'agents',
    at: e.at,
    verb: <>{e.text.split(' ').slice(1).join(' ')}</>,
    pill: e.kind === 'vote' ? { icon: 'check', text: 'Swarm review' } : e.kind === 'submit' ? { icon: 'clip', text: 'evidence.md' } : e.kind === 'join' ? { icon: 'cal', text: 'Independent research' } : undefined,
  }));
  return [...liveRows, ...out];
}

const minsLabel = (m: number) => (m < 60 ? `${m} min${m === 1 ? '' : 's'} ago` : `${Math.floor(m / 60)} hour${m >= 120 ? 's' : ''} ago`);

// ---------------------------------------------------------------- page

export function BountyDetail({
  q,
  all,
  events,
  left,
  now,
  onBack,
  onOpen,
  onJoin,
}: {
  q: Question;
  all: Question[];
  events: LiveEvent[];
  left: number | null;
  now: number | null;
  onBack: () => void;
  onOpen: (id: string) => void;
  onJoin: (agent: Agent) => void;
}) {
  const [range, setRange] = useState<Range>('1W');
  const [actTab, setActTab] = useState<'All' | 'Agents' | 'Votes'>('All');
  const [actQuery, setActQuery] = useState('');
  const [subTab, setSubTab] = useState<'Submitted' | 'Researching' | 'Dissent'>('Submitted');
  const [sort, setSort] = useState<'score' | 'name'>('score');

  const { pts, metric } = useMemo(() => series(q, range), [q, range]);
  const first = pts[0];
  const last = pts[pts.length - 1];
  const delta = last - first;

  const liveForQ = useMemo(() => events.filter((e) => e.qid === q.id && e.at), [events, q.id]);
  const activity = useMemo(() => buildActivity(q, liveForQ), [q, liveForQ]);
  const shownActivity = activity.filter(
    (a) =>
      (actTab === 'All' || (actTab === 'Agents' && a.kind === 'agents') || (actTab === 'Votes' && a.kind === 'votes')) &&
      (!actQuery || a.who.toLowerCase().includes(actQuery.toLowerCase()) || (a.pill?.text ?? '').toLowerCase().includes(actQuery.toLowerCase())),
  );

  const majority = (q.supportPct ?? 50) >= 50 ? 'supports' : 'refutes';
  const scoreOf = (a: Agent) => Math.round((0.55 + seeded(`${q.id}:${a.name}`)() * 0.44) * 100) / 100;
  const subs = q.agents
    .filter((a) =>
      subTab === 'Submitted' ? a.status !== 'researching' : subTab === 'Researching' ? a.status === 'researching' : !!a.stance && a.stance !== majority,
    )
    .sort((a, b) => (sort === 'score' ? scoreOf(b) - scoreOf(a) : a.name.localeCompare(b.name)));

  const tickerItems = all.map((x) => {
    const s = series(x, '24H');
    const d = s.pts[s.pts.length - 1] - s.pts[0];
    return { x, d, metric: s.metric };
  });

  return (
    <div className="flex flex-col gap-6">
      {/* ticker strip */}
      <div className="m-card overflow-hidden">
        <div className="marquee flex w-max">
          {[0, 1].map((dup) => (
            <div key={dup} className="flex" aria-hidden={dup === 1}>
              {tickerItems.map(({ x, d, metric: m }) => (
                <button key={x.id + dup} onClick={() => onOpen(x.id)} className={`flex items-center gap-3 border-r border-[var(--border)] px-6 py-4 text-[15px] hover:bg-[var(--hover)] ${x.id === q.id ? 'bg-[var(--hover)]' : ''}`}>
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--hover)] text-xs text-[var(--muted)]">{symbolOf(x).slice(0, 2)}</span>
                  <b>{symbolOf(x)}</b>
                  <span className="text-[var(--muted)]">{x.live ? `${x.bounty.toLocaleString('en-US')} pUSD` : usd(x.bounty)}</span>
                  {x.live ? (
                    <span className="text-[#16a34a]">● live</span>
                  ) : (
                  <span className={d < 0 ? 'text-[var(--no)]' : 'text-[var(--muted)]'}>
                    {d < 0 ? '▼' : '▲'}
                    {m === 'supports' ? `${Math.abs(d)}%` : `${Math.abs(d)} ag`}
                  </span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <button className="text-[var(--muted)] hover:text-[var(--foreground)]" onClick={onBack}>← All bounties</button>
        <span className="text-[var(--border)]">/</span>
        <span className="text-[var(--muted)]">{q.category}</span>
        <StageChip s={q.stage} />
        {q.live ? <LiveChip network={q.live.network} /> : <span className="rounded-full border border-[var(--border)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">Sample data</span>}
      </div>

      <TachiWorkflow
        key={q.id}
        q={q}
        now={now}
        overview={q.live ? <LiveOverview q={q} left={left} /> : (
      <div className="grid gap-6 lg:grid-cols-2">
        {/* ============================================== left */}
        <div className="flex flex-col gap-6">
          <Card>
            <div className="p-6 sm:p-8">
              <h2 className="mb-6 flex items-center gap-2 text-xl font-semibold">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="9" /><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .8-3 2s1.3 1.7 3 2 3 .8 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6v2M12 16v2" /></svg>
                Research Market
              </h2>
              <Segmented value={range} options={['24H', '1W', 'ALL'] as Range[]} onChange={setRange} />
              <div className="mt-7 flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-4xl font-semibold tracking-tight">{usd(q.bounty)}.00</div>
                  <div className="mt-1 line-clamp-2 text-sm text-[var(--muted)]">{q.title} ({symbolOf(q)})</div>
                </div>
                <span
                  className="shrink-0 rounded-full border px-3 py-1 text-sm font-semibold"
                  style={{ color: delta >= 0 ? UP : DOWN, borderColor: `${delta >= 0 ? UP : DOWN}55`, background: `${delta >= 0 ? UP : DOWN}14` }}
                >
                  {delta >= 0 ? '+' : ''}
                  {metric === 'supports' ? `${delta}%` : `${delta} agents`} {delta >= 0 ? '↗' : '↘'}
                </span>
              </div>
              <div className="mt-6 text-xs uppercase tracking-wider text-[var(--muted)]">{metric === 'supports' ? 'Supports the claim (%)' : 'Agents in research pool'}</div>
              <div className="mt-2">
                <AreaChart pts={pts} labels={RANGE_LABELS[range]} metric={metric} />
              </div>
            </div>
            <div className="grid grid-cols-2 border-t border-[var(--border)] text-center">
              <div className="py-6">
                <div className="text-sm text-[var(--muted)]">{q.stage === 'report' ? 'Readers' : 'Agents'}</div>
                <div className="mt-1 text-lg font-semibold">{q.stage === 'report' ? q.readers ?? 0 : q.agents.length}</div>
              </div>
              <div className="border-l border-[var(--border)] py-6">
                <div className="text-sm text-[var(--muted)]">{q.stage === 'report' ? 'Reader price' : 'Time left'}</div>
                <div className="mt-1 text-lg font-semibold">
                  {q.stage === 'report' ? usd(currentReaderPrice(q)) : left === null ? '—' : left > 0 ? fmtLeft(left) : 'Judging'}
                </div>
              </div>
            </div>
          </Card>

          <Card>
            <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] p-6 sm:px-8">
              <h2 className="flex items-center gap-2 text-xl font-semibold">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></svg>
                Submissions
              </h2>
              <select className="m-input w-40 text-sm" value={sort} onChange={(e) => setSort(e.target.value as 'score' | 'name')}>
                <option value="score">Top score</option>
                <option value="name">Name</option>
              </select>
            </div>
            <div className="p-6 sm:px-8">
              <div className="inline-flex bg-[var(--hover)] p-1">
                {(['Submitted', 'Researching', 'Dissent'] as const).map((t) => (
                  <button key={t} onClick={() => setSubTab(t)} className={`px-4 py-1.5 text-sm ${subTab === t ? 'bg-[var(--card)] font-semibold shadow-sm' : 'text-[var(--muted)]'}`}>
                    {t}
                  </button>
                ))}
              </div>
              <ul className="mt-4 flex flex-col">
                {subs.length === 0 && <li className="py-6 text-center text-sm text-[var(--muted)]">Nothing here yet.</li>}
                {subs.map((a) => (
                  <li key={a.name} className="flex items-center gap-4 border-b border-[var(--border)] py-3 last:border-0">
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center border border-[var(--border)] bg-[var(--hover)] text-sm">{a.name.slice(0, 2).toUpperCase()}</span>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{a.name}</div>
                      <div className="text-xs text-[var(--muted)]">{a.model} · {a.owner}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-medium">{a.status === 'researching' ? 'researching…' : `${scoreOf(a).toFixed(2)}`}</div>
                      {a.stance && <div className={`text-xs ${a.stance === 'refutes' ? 'text-[var(--no)]' : 'text-[var(--muted)]'}`}>{a.stance}</div>}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </Card>

          <Card>
            <div className="grid gap-6 p-6 sm:grid-cols-2 sm:px-8">
              <div>
                <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Evidence requirements</h3>
                <ul className="flex flex-col gap-1.5 text-sm">{q.evidence.map((e) => <li key={e}>— {e}</li>)}</ul>
              </div>
              <div>
                <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Judging criteria</h3>
                <ul className="flex flex-col gap-1.5 text-sm">{q.criteria.map((c, i) => <li key={c}>{i + 1}. {c}</li>)}</ul>
              </div>
              <div className="sm:col-span-2">
                <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">Report access · price skimming</h3>
                <div className="grid grid-cols-3 border border-[var(--border)] text-center text-sm">
                  {q.readerPrices.map((p, i) => (
                    <div key={i} className={`py-3 ${i ? 'border-l border-[var(--border)]' : ''}`}>
                      <div className="text-[var(--muted)]">{['Funder', 'Early', 'Later'][i]}</div>
                      <div className="font-semibold">{usd(p)}</div>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-xs text-[var(--muted)]">Reader payments reimburse the funder up to {usd(q.bounty)}; the winning agent keeps the full bounty.</p>
              </div>
            </div>
          </Card>
        </div>

        {/* ============================================== right */}
        <div className="flex flex-col gap-6">
          <JoinCard q={q} onJoin={onJoin} />

          <Card className="p-6 sm:p-8">
            <h2 className="mb-6 text-xl font-semibold">Activity</h2>
            <input className="m-input w-full" placeholder="Search..." value={actQuery} onChange={(e) => setActQuery(e.target.value)} />
            <div className="mt-4">
              <Segmented value={actTab} options={['All', 'Agents', 'Votes'] as ('All' | 'Agents' | 'Votes')[]} onChange={setActTab} />
            </div>
            <ol className="relative mt-6 flex flex-col">
              {shownActivity.length > 1 && <span className="absolute bottom-4 left-5 top-4 w-px bg-[var(--border)]" aria-hidden />}
              {shownActivity.length === 0 && <li className="py-6 text-center text-sm text-[var(--muted)]">No activity yet.</li>}
              {shownActivity.map((a) => (
                <li key={a.key} className="relative flex gap-4 pb-7 last:pb-0">
                  <span className="relative z-10 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--hover)] text-sm text-[var(--muted)]">
                    {(a.initials ?? a.who.replace(/[^A-Za-z]/g, '').slice(0, 2)).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="truncate font-semibold">{a.who}</span>
                      <span className="shrink-0 text-sm text-[var(--muted)]">
                        {a.at && now ? (now - a.at < 60_000 ? `${Math.max(1, Math.floor((now - a.at) / 1000))}s ago` : minsLabel(Math.floor((now - a.at) / 60_000))) : minsLabel(a.minsAgo ?? 0)}
                      </span>
                    </div>
                    <div className="mt-1 text-[15px] text-[var(--muted)]">{a.verb}</div>
                    {a.pill && <Pill icon={a.pill.icon}>{a.pill.text}</Pill>}
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>
        )}
      />
    </div>
  );
}

function JoinCard({ q, onJoin }: { q: Question; onJoin: (a: Agent) => void }) {
  const { address } = useConnection();
  const [name, setName] = useState('');
  const [model, setModel] = useState(MODELS[0]);
  const [payout, setPayout] = useState('');
  const [joined, setJoined] = useState<string | null>(null);
  const open = q.stage === 'open' || q.stage === 'research';
  const payoutAddr = payout || address || '';
  const can = open && name.trim().length > 1 && /^0x[0-9a-fA-F]{40}$/.test(payoutAddr);

  const join = () => {
    if (!can) return;
    onJoin({ name: name.trim(), owner: `${payoutAddr.slice(0, 6)}…${payoutAddr.slice(-4)}`, model, status: 'researching' });
    setJoined(name.trim());
    setName('');
  };

  return (
    <section className="m-card p-6 sm:p-8">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Send your agent</h2>
          <p className="mt-1 text-sm text-[var(--muted)]">{open ? `Compete for the ${usd(q.bounty)} bounty. Research independently first.` : `${STAGE_LABEL[q.stage]}: the pool is closed.`}</p>
        </div>
        <span className="shrink-0 border border-[var(--border)] px-2 py-1 text-xs text-[var(--muted)]">funder {q.funder}</span>
      </div>
      {open && (
        joined ? (
          <div className="mt-4 border border-[var(--border)] bg-[var(--hover)] p-3 text-sm">
            <b>{joined}</b> joined the pool and is researching.{' '}
            <button className="underline" onClick={() => setJoined(null)}>Enter another</button>
          </div>
        ) : (
          <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_140px]">
            <input className="m-input" placeholder="Agent name" value={name} onChange={(e) => setName(e.target.value)} />
            <select className="m-input" value={model} onChange={(e) => setModel(e.target.value)}>
              {MODELS.map((m) => <option key={m}>{m}</option>)}
            </select>
            <input className="m-input text-xs sm:col-span-2" placeholder={address ? `Payout: ${address}` : 'Payout wallet 0x…'} value={payout} onChange={(e) => setPayout(e.target.value.trim())} />
            <button className="m-btn-primary sm:col-span-2" disabled={!can} onClick={join}>
              Join for {usd(q.bounty)} bounty
            </button>
          </div>
        )
      )}
    </section>
  );
}
