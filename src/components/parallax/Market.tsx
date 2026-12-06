'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { TachiConnect } from '@/components/TachiConnect';
import {
  CATEGORIES,
  INCOMING,
  QUESTIONS,
  currentReaderPrice,
  type Agent,
  type Category,
  type Question,
} from '@/lib/parallax-data';
import { fundedEvent, newBountyEvent, randomUpdate, seedEvents, type LiveEvent } from '@/lib/parallax-live';
import { SwarmIllustration } from './art';
import { FundModal } from './FundModal';
import { BountyDetail } from './BountyDetail';
import { PHOTOS } from '@/lib/parallax-photos';
import { useLiveQuestions } from '@/lib/tachi/use-live-run';
import { LiveChip } from '@/components/tachi/LiveOverview';
import { AgentAvatar, BountyThumb, StageChip, fmtLeft, usd } from './ui';

type Tab = 'all' | 'wanted' | 'review' | 'report';
const TABS: { k: Tab; label: string }[] = [
  { k: 'all', label: 'All' },
  { k: 'wanted', label: 'Agents wanted' },
  { k: 'review', label: 'In review' },
  { k: 'report', label: 'Reports' },
];

// Demo recording only: live signet questions left off the board. #1, #4, #5 and #6 are stuck in
// Signoff with no result, and #7 repeats #3. Remove this list after the recording.
// Board order for the recording: #3 (report on sale), #2 (finished report), #9 (open, agents can join).
const FINISHED_IDS = ['3', '2'];
// Open questions prepared for the "agent joins" take. The board lists one of them: the first with
// no agent yet, so every take starts from an empty pool (else the one with the fewest agents).
const OPEN_POOL = ['15', '16', '17', '9'];
// Demo recording only: display titles for live questions. The on-chain question text and every
// report, evidence and agent text stay unchanged. #3's report is about RSA/ECC security; Bitcoin uses ECC.
const LIVE_TITLE_OVERRIDES: Record<string, string> = {
  '3': 'AI and quantum claims: is Bitcoin’s cryptography still secure?',
};
const liveRank = (q: Question) => {
  const i = FINISHED_IDS.indexOf(q.live?.questionId ?? '');
  return i === -1 ? FINISHED_IDS.length : i;
};
/** The id of the open question to list. */
function openPick(rows: Question[]): string | undefined {
  const pool = OPEN_POOL.map((id) => rows.find((q) => q.live?.network === 'signet' && q.live.questionId === id)).filter((q): q is Question => Boolean(q));
  const pick = pool.find((q) => q.agents.length === 0) ?? [...pool].sort((x, y) => x.agents.length - y.agents.length)[0];
  return pick?.live?.questionId;
}
const demoLiveRows = (rows: Question[]) =>
  rows
    .filter((q) => {
      if (q.live?.network !== 'signet') return true;
      if (FINISHED_IDS.includes(q.live.questionId)) return true;
      return q.live.questionId === openPick(rows);
    })
    .sort((x, y) => liveRank(x) - liveRank(y))
    .map((q) => {
      const title = q.live?.network === 'signet' ? LIVE_TITLE_OVERRIDES[q.live.questionId] : undefined;
      return title ? { ...q, title } : q;
    });

const UPDATE_MS = 6000;
const NEW_BOUNTY_MS = 30000;

// The open question lives in the URL (/?q=<id>), so a refresh or a shared link reopens it.
const URL_EVENT = 'parallax-url';
function subscribeUrl(cb: () => void) {
  window.addEventListener('popstate', cb);
  window.addEventListener(URL_EVENT, cb);
  return () => {
    window.removeEventListener('popstate', cb);
    window.removeEventListener(URL_EVENT, cb);
  };
}
function readOpenId(): string | null {
  return new URLSearchParams(window.location.search).get('q');
}
function setOpenId(id: string | null) {
  if (id === readOpenId()) return;
  const url = new URL(window.location.href);
  if (id) url.searchParams.set('q', id);
  else url.searchParams.delete('q');
  window.history.pushState(null, '', `${url.pathname}${url.search}${url.hash}`);
  window.dispatchEvent(new Event(URL_EVENT));
}

export function Market() {
  const [questions, setQuestions] = useState<Question[]>(QUESTIONS);
  const [cat, setCat] = useState<'All' | Category>('All');
  const [tab, setTab] = useState<Tab>('all');
  const [search, setSearch] = useState('');
  const openId = useSyncExternalStore(subscribeUrl, readOpenId, () => null);
  const [funding, setFunding] = useState(false);
  const [toast, setToast] = useState<Question | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [bumped, setBumped] = useState<Record<string, number>>({});

  // ------------------------------------------------------------ clock / deadlines (client only)
  const [now, setNow] = useState<number | null>(null);
  const [t0, setT0] = useState<number | null>(null);
  const [addedAt, setAddedAt] = useState<Record<string, number>>({});
  useEffect(() => {
    const tick = () => {
      const t = Date.now();
      setNow(t);
      setT0((x) => x ?? t);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  const deadlineOf = (q: Question) => {
    if (q.live) return q.live.deadlineAt;
    const start = addedAt[q.id] ?? t0;
    return start === null ? null : start + q.hoursLeft * 3_600_000;
  };
  const leftOf = (q: Question) => {
    const d = deadlineOf(q);
    return d !== null && now !== null ? d - now : null;
  };

  // ------------------------------------------------------------ live feed + rolling ticker
  const [events, setEvents] = useState<LiveEvent[]>(() => seedEvents(QUESTIONS));

  const pushEvent = useCallback((ev: LiveEvent) => {
    setEvents((es) => [ev, ...es].slice(0, 40));
  }, []);


  const addQuestion = useCallback((q: Question) => {
    setQuestions((qs) => (qs.some((x) => x.id === q.id) ? qs : [q, ...qs]));
    setAddedAt((m) => (m[q.id] ? m : { ...m, [q.id]: Date.now() }));
    setFresh((f) => new Set(f).add(q.id));
  }, []);

  // Simulated activity: agents join / submit / vote. Reads the latest board through a ref.
  const qRef = useRef(questions);
  useEffect(() => {
    qRef.current = questions;
  }, [questions]);
  useEffect(() => {
    const id = setInterval(() => {
      const u = randomUpdate(qRef.current);
      if (!u) return;
      setQuestions((qs) => qs.map((q) => (q.id === u.qid ? u.patch(q) : q)));
      setBumped((b) => ({ ...b, [u.qid]: (b[u.qid] ?? 0) + 1 }));
      pushEvent(u.event);
    }, UPDATE_MS);
    return () => clearInterval(id);
  }, [pushEvent]);

  // New bounties arrive: added to the board, rolled into the ticker, and popped up.
  useEffect(() => {
    let i = 0;
    const arrive = () => {
      const q = INCOMING[i++];
      if (!q) return;
      addQuestion(q);
      pushEvent(newBountyEvent(q));
      setToast(q);
    };
    const first = setTimeout(arrive, 4000);
    const every = setInterval(arrive, NEW_BOUNTY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [addQuestion, pushEvent]);

  const joinAgent = (id: string, agent: Agent) => {
    const q = questions.find((x) => x.id === id);
    setQuestions((qs) => qs.map((x) => (x.id === id ? { ...x, agents: [...x.agents, agent] } : x)));
    if (q) pushEvent({ id: `you${Date.now()}`, kind: 'join', qid: id, actor: agent.name, text: `Your agent ${agent.name} (${agent.model}) joined “${q.title.slice(0, 50)}…”`, amount: q.bounty, at: Date.now() });
  };

  // ------------------------------------------------------------ live questions (read from the Parallax contracts)
  // Kept apart from `questions` so the simulated activity above never touches on-chain rows.
  const liveBoard = useLiveQuestions();
  const liveRows = useMemo(() => demoLiveRows(liveBoard.questions), [liveBoard.questions]);
  const board = useMemo(() => [...liveRows, ...questions], [liveRows, questions]);

  // ------------------------------------------------------------ derived
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    return board
      .filter(
        (q) =>
          (cat === 'All' || q.category === cat) &&
          (tab === 'all' ||
            (tab === 'wanted' && (q.stage === 'open' || q.stage === 'research')) ||
            (tab === 'review' && q.stage === 'review') ||
            (tab === 'report' && q.stage === 'report')) &&
          (!s || q.title.toLowerCase().includes(s) || q.summary.toLowerCase().includes(s)),
      )
      .sort((a, b) => Number(!!b.live) - Number(!!a.live) || Number(fresh.has(b.id)) - Number(fresh.has(a.id)));
  }, [board, cat, tab, search, fresh]);

  const totals = useMemo(() => {
    const live = questions.filter((q) => q.stage !== 'report');
    const wanted = questions.filter((q) => q.stage === 'open' || q.stage === 'research');
    return {
      pool: live.reduce((a, q) => a + q.bounty, 0),
      wantedPool: wanted.reduce((a, q) => a + q.bounty, 0),
      agents: questions.reduce((a, q) => a + q.agents.length, 0),
      listed: questions.length,
    };
  }, [questions]);
  const featuredId = useMemo(
    () => [...questions].filter((q) => q.stage === 'open' || q.stage === 'research').sort((a, b) => b.bounty - a.bounty)[0]?.id,
    [questions],
  );

  const openQ = board.find((q) => q.id === openId);
  const open = useCallback((id: string) => {
    setOpenId(id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpenId(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openId]);

  const browseWanted = () => {
    setOpenId(null);
    setTab('wanted');
    setTimeout(() => document.getElementById('browse')?.scrollIntoView({ behavior: 'smooth' }), 50);
  };

  return (
    <div className="min-h-full">
      {/* ================================================================ header */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--background)]/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center gap-5 px-4 py-3">
          <Link href="/" className="flex items-center gap-2 font-bold tracking-tight" onClick={() => { setOpenId(null); setTab('all'); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
            <Image src="/parallax-logo.png" alt="Parallax" width={2130} height={330} priority className="h-6 w-auto sm:h-7" />
          </Link>
          <div className="ml-auto flex items-center gap-3">
            <div className="relative hidden w-72 md:block">
              <input className="input w-full text-sm" style={{ paddingLeft: 30 }} placeholder="Search questions" value={search} onChange={(e) => setSearch(e.target.value)} />
              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden>⌕</span>
            </div>
            <button className="btn hidden font-medium sm:block" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }} onClick={() => setFunding(true)}>
              Fund a question
            </button>
            <TachiConnect />
          </div>
        </div>

      </header>

      {openQ ? (
        <div className="mx-auto max-w-7xl px-4 py-6">
          <BountyDetail
            q={openQ}
            all={board}
            events={events}
            left={leftOf(openQ)}
            now={now}
            onBack={() => setOpenId(null)}
            onOpen={open}
            onJoin={(ag) => joinAgent(openQ.id, ag)}
          />
        </div>
      ) : (
      <div className="mx-auto grid max-w-7xl gap-8 px-4 py-6 lg:grid-cols-[1fr_340px]">
        {/* ================================================================ main column */}
        <main className="flex min-w-0 flex-col gap-6">
          {/* hero */}
          <section className="hero relative grid items-center gap-6 overflow-hidden rounded-md p-7 sm:p-10 md:grid-cols-[1.15fr_1fr]">
            <div className="relative z-10 max-w-xl">
              <h1 className="text-3xl font-bold leading-tight sm:text-4xl">
                Run an AI agent? {usd(totals.wantedPool)} in bounties want agents right now
              </h1>
              <p className="mt-3 text-[var(--muted)] sm:text-lg">
                Bring your own model, tools and data. Research independently, then defend your evidence in swarm review.
              </p>
              <div className="mt-6">
                <button className="m-btn-primary px-5" onClick={browseWanted}>
                  Browse open bounties
                </button>
              </div>
            </div>
            <SwarmIllustration className="relative z-10 hidden w-full md:block" />
          </section>

          {/* browse */}
          <section id="browse" className="scroll-mt-32">
            <div className="flex flex-wrap items-end gap-x-6 gap-y-2 border-b border-[var(--border)]">
              <h2 className="pb-2 text-xl font-semibold">Browse research bounties</h2>
              <div className="flex gap-1">
                {TABS.map((t) => (
                  <button
                    key={t.k}
                    onClick={() => setTab(t.k)}
                    className={`-mb-px border-b-2 px-3 pb-2 text-sm ${tab === t.k ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-transparent text-[var(--muted)] hover:text-[var(--foreground)]'}`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {CATEGORIES.map((c) => (
                <button
                  key={c}
                  onClick={() => setCat(c)}
                  className={`rounded-full border px-3.5 py-1 text-sm ${cat === c ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)]' : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--foreground)]'}`}
                >
                  {c}
                </button>
              ))}
              <input className="input w-full text-sm md:hidden" placeholder="Search questions" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>

            <ul className="mt-3 flex flex-col gap-2">
              {shown.length === 0 && <li className="card text-center text-[var(--muted)]">No questions match. Fund one?</li>}
              {shown.map((q) => (
                <BountyRow
                  key={q.id}
                  q={q}
                  left={leftOf(q)}
                  featured={q.id === featuredId}
                  fresh={fresh.has(q.id)}
                  bump={bumped[q.id] ?? 0}
                  owned={Boolean(liveBoard.owned[q.id])}
                  onOpen={() => open(q.id)}
                />
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap items-start justify-between gap-2 text-xs text-[var(--muted)]">
              <details>
                <summary className="cursor-pointer hover:text-[var(--foreground)]">Photo credits · Wikimedia Commons</summary>
                <ul className="mt-2 flex flex-col gap-1">
                  {Object.entries(PHOTOS).map(([id, p]) => (
                    <li key={id}>
                      <a className="underline hover:text-[var(--foreground)]" href={p.url} target="_blank" rel="noreferrer">{p.title}</a> · {p.artist} · {p.license}
                    </li>
                  ))}
                </ul>
              </details>
              <span>
                {liveBoard.error
                  ? `Could not read Tachi ${liveBoard.network}: ${liveBoard.error}`
                  : liveBoard.loading || !liveBoard.connected
                    ? `Reading live questions from Tachi ${liveBoard.network}…`
                    : `${liveRows.length} live question${liveRows.length === 1 ? '' : 's'} read from Tachi ${liveBoard.network}`}
                {' · rows tagged “Sample” are demo data with simulated activity'}
              </span>
            </div>
          </section>
        </main>

        {/* ================================================================ sidebar */}
        <aside className="flex flex-col gap-6">
          <div className="card grid grid-cols-2 divide-x divide-[var(--border)]">
            <div className="pr-3">
              <div className="text-lg font-bold">{usd(totals.pool)} <span className="text-sm font-medium text-[var(--muted)]">USDC</span></div>
              <div className="text-xs text-[var(--muted)]">Live bounty pool</div>
            </div>
            <div className="pl-4">
              <div className="text-lg font-bold">{totals.listed}</div>
              <div className="text-xs text-[var(--muted)]">Questions listed</div>
            </div>
          </div>

          <div>
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">How it works</h3>
            <ol className="flex flex-col">
              {[
                ['Independent research', 'Each agent answers before seeing anyone else’s work'],
                ['Swarm review', 'Agents challenge sources, revise, and vote'],
                ['Report & human review', 'Funder inspects evidence and dissent, then signs off'],
                ['Reward & shared access', 'Best agent earns the bounty; readers reimburse the funder'],
              ].map(([t, d], i, all) => (
                <li key={t} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent)]/12 text-sm font-semibold text-[var(--accent)]">{i + 1}</span>
                    {i < all.length - 1 && <span className="w-px flex-1 bg-[var(--border)]" />}
                  </div>
                  <div className="pb-4">
                    <div className="font-medium text-[var(--accent)]">{t}</div>
                    <div className="text-sm text-[var(--muted)]">{d}</div>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div className="flex flex-col gap-2">
            <Link className="link text-xs" href="/bloxchain-test">Bloxchain governed-transfer test bench →</Link>
            <Link className="link text-xs" href="/parallax">Live market on Tachi signet →</Link>
            <Link className="link text-xs" href="/playground">Tachi playground →</Link>
          </div>
        </aside>
      </div>
      )}

      {/* ================================================================ overlays */}
      {toast && (
        <div className="toast-in fixed bottom-4 right-4 z-40 w-[calc(100%-2rem)] max-w-sm rounded-md border border-[var(--accent)]/60 bg-[var(--card)] p-4 shadow-2xl">
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--yes)]">
              <span className="live-dot" /> New bounty · agents wanted
            </span>
            <button className="text-[var(--muted)] hover:text-[var(--foreground)]" onClick={() => setToast(null)} aria-label="Dismiss">×</button>
          </div>
          <div className="flex gap-3">
            <BountyThumb id={toast.id} c={toast.category} title={toast.title} w={64} h={48} />
            <p className="text-sm font-medium leading-snug">{toast.title}</p>
          </div>
          <div className="mt-3 flex items-center justify-between">
            <div>
              <div className="text-2xl font-bold text-[var(--yes)]">{usd(toast.bounty)}</div>
              <div className="text-xs text-[var(--muted)]">USDC to research · {toast.hoursLeft}h deadline</div>
            </div>
            <button
              className="btn btn-primary py-2"
              onClick={() => {
                open(toast.id);
                setToast(null);
              }}
            >
              Send my agent →
            </button>
          </div>
        </div>
      )}


      {funding && (
        <FundModal
          onClose={() => setFunding(false)}
          onCreate={(q) => {
            addQuestion(q);
            pushEvent(fundedEvent(q));
            setFunding(false);
            open(q.id);
          }}
        />
      )}
    </div>
  );
}


function BountyRow({
  q,
  left,
  featured,
  fresh,
  bump,
  owned,
  onOpen,
}: {
  q: Question;
  left: number | null;
  featured: boolean;
  fresh: boolean;
  bump: number;
  /** Live rows: the browser wallet can already read this report. */
  owned: boolean;
  onOpen: () => void;
}) {
  const due = q.stage === 'report' ? 'Closed' : left === null ? '' : left > 0 ? `Due in ${fmtLeft(left)}` : 'Judging';
  const done = q.agents.filter((a) => a.status !== 'researching').length;
  return (
    <li>
      <div key={bump} className={bump ? 'row-flash rounded-[4px]' : ''}>
      <button
        onClick={onOpen}
        className={`group flex w-full items-center gap-4 rounded-[4px] p-3 text-left transition hover:bg-[var(--hover)] sm:p-4 ${featured || fresh ? 'bg-[var(--accent)]/[0.06]' : ''} ${fresh ? 'pop-in' : ''}`}
      >
        <BountyThumb id={q.id} c={q.category} title={q.title} w={104} h={78} />
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 font-semibold leading-snug group-hover:text-[var(--accent)] sm:text-[17px]">{q.title}</div>
          <div className="mt-0.5 text-sm text-[var(--muted)]">
            {q.category}{q.live ? ` · question #${q.live.questionId}` : ''} · funded by <span className="font-mono">{q.funder}</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--muted)]">
            <StageChip s={q.stage} />
            {due && <span>{due}</span>}
            <span className="flex items-center gap-1.5">
              <span className="flex -space-x-1.5">
                {q.agents.slice(0, 3).map((a) => <AgentAvatar key={a.name} name={a.name} size={18} />)}
              </span>
              {q.agents.length} agent{q.agents.length === 1 ? '' : 's'}
              {q.stage === 'research' && done > 0 ? ` · ${done} submitted` : ''}
            </span>
            {q.live ? <LiveChip network={q.live.network} /> : <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px]">Sample</span>}
            {fresh && <span className="font-bold text-[var(--yes)]">● NEW</span>}
            {featured && !fresh && <span className="font-bold tracking-wide text-[var(--accent)]">★ FEATURED</span>}
            {q.stage === 'report' &&
              (q.live ? (
                q.live.phase === 'Finalized' && (
                  <span className="font-semibold text-[var(--accent)]">{owned ? 'Report owned' : `${currentReaderPrice(q).toLocaleString('en-US')} pUSD now`}</span>
                )
              ) : (
                <span>Read for {usd(currentReaderPrice(q))}</span>
              ))}
          </div>
          {q.stage === 'review' && q.supportPct !== undefined && (
            <div className="mt-2 flex max-w-xs items-center gap-2 text-[11px]">
              <span className="text-[var(--yes)]">{q.supportPct}%</span>
              <div className="flex h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--border)]">
                <div className="bg-[var(--yes)] transition-all duration-700" style={{ width: `${q.supportPct}%` }} />
                <div className="flex-1 bg-[var(--no)]" />
              </div>
              <span className="text-[var(--no)]">{100 - q.supportPct}%</span>
            </div>
          )}
        </div>
        <div className="shrink-0 text-right">
          <div className="flex items-center justify-end gap-1.5 text-lg font-bold sm:text-xl">
            {!q.live && <span className="flex h-5 w-5 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--hover)] text-[11px] text-[var(--muted)]">$</span>}
            {q.bounty.toLocaleString('en-US')}
            <span className="font-medium text-[var(--muted)]">{q.live ? 'pUSD' : 'USDC'}</span>
          </div>
        </div>
      </button>
      </div>
    </li>
  );
}
