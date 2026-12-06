'use client';

/**
 * The opened Parallax report as a printable document: a white "paper" sheet with a page header,
 * executive summary, vote breakdown (each agent expands to its full submission), key evidence with
 * numbered citations, dissent, challenge and correction, references and provenance.
 *
 * Data: the view model (`TachiState`, chain data + documents the viewer could read) and, when the
 * viewer has access, the assembled report from the report server (every agent's full submission).
 * Nothing is invented: a field that is not in either source is left out.
 *
 * "Download PDF" calls window.print(). The print CSS below hides every element that does not hold
 * the sheet, so the browser's "Save as PDF" writes only the report.
 */
import Image from 'next/image';
import { useState, type ReactNode } from 'react';
import { useParallax } from '@/components/parallax-app/ParallaxProvider';
import { useAsyncData } from '@/components/parallax-app/useAsyncData';
import { explorerAddress, explorerTx } from '@/lib/parallax/config';
import type { AssembledReport, CritiqueDoc, SubmissionReport } from '@/lib/parallax/types';
import type { LiveBindings } from '@/lib/tachi/use-live-run';
import { bordaTally, type Critique, type Revision, type SwarmAgent, type TachiState, type Verdict } from '@/lib/tachi/view-types';
import { AgentMark, SEVERITY_LABEL, VERDICT_COLOR, fmtAmt, shortHash } from './bits';

// ── helpers ──────────────────────────────────────────────────────────────────

const SERIF = 'Charter, "Bitstream Charter", "Iowan Old Style", Georgia, Cambria, "Times New Roman", serif';
const STANCE_WORD: Record<Verdict, string> = { supports: 'YES', refutes: 'NO', inconclusive: 'OTHER' };
const STANCE_LABEL: Record<Verdict, string> = { supports: 'Yes · supports', refutes: 'No · refutes', inconclusive: 'Other / qualified' };
const lc = (s: string) => s.toLowerCase();
const pct = (x: number) => `${Math.round(x * 100)}%`;

function fmtDate(ms: number) {
  if (!ms) return '';
  return `${new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
}

function ordinal(n: number) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

interface Ref {
  title: string;
  url?: string;
  publisher?: string;
  quote?: string;
  derivedFrom?: string;
}

/**
 * Sources an evidence line names: its URL, its host, its title or its publisher appear in the text.
 * The report schema does not link evidence lines to sources, so only explicit mentions are cited.
 */
function citesOf(text: string, refs: Ref[]): number[] {
  const t = lc(text);
  const out: number[] = [];
  refs.forEach((r, i) => {
    const host = r.url ? hostOf(r.url) : '';
    const hit =
      (r.url && t.includes(lc(r.url))) ||
      (host.length > 4 && t.includes(lc(host))) ||
      (r.title && r.title.length >= 12 && t.includes(lc(r.title))) ||
      (r.publisher && r.publisher.length >= 3 && new RegExp(`\\b${lc(r.publisher).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t));
    if (hit) out.push(i);
  });
  return out;
}

/** Inline markdown: **bold**, `code` and [text](url). Everything else is plain text. */
function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:[^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1]) parts.push(<b key={m.index}>{m[1]}</b>);
    else if (m[2]) parts.push(<code key={m.index}>{m[2]}</code>);
    else parts.push(<a key={m.index} href={m[4]} target="_blank" rel="noreferrer" className="underline decoration-neutral-300 underline-offset-2 hover:decoration-current">{m[3]}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** A small markdown subset for the agents' answers: headings, bullet and numbered lists, paragraphs. */
function Prose({ text, className = '' }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join(' '))}</p>);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, i) => <li key={i}>{inline(it)}</li>);
    blocks.push(list.ordered ? <ol key={blocks.length} className="list-decimal pl-6">{items}</ol> : <ul key={blocks.length} className="list-disc pl-6">{items}</ul>);
    list = null;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    const b = /^[-*•]\s+(.*)$/.exec(line);
    const n = /^\d+[.)]\s+(.*)$/.exec(line);
    if (!line) {
      flushPara();
      flushList();
    } else if (h) {
      flushPara();
      flushList();
      blocks.push(<p key={blocks.length} className="font-semibold" style={{ fontFamily: 'var(--font-geist-sans)' }}>{inline(h[1])}</p>);
    } else if (b || n) {
      flushPara();
      const ordered = Boolean(n);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push((b ?? n)![1]);
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return <div className={`flex flex-col gap-2.5 ${className}`}>{blocks}</div>;
}

function Section({ n, title, children, id }: { n: number; title: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="mt-10 scroll-mt-24">
      <h2 className="px-avoid-after flex items-baseline gap-3 border-b border-neutral-200 pb-1.5 text-[13px] font-semibold uppercase tracking-[0.14em] text-neutral-900" style={{ fontFamily: 'var(--font-geist-sans)' }}>
        <span className="font-mono text-[11px] text-neutral-400">{String(n).padStart(2, '0')}</span>
        {title}
      </h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-neutral-500" style={{ fontFamily: 'var(--font-geist-sans)' }}>{children}</div>;
}

function StanceTag({ v, big = false }: { v: Verdict; big?: boolean }) {
  const c = VERDICT_COLOR[v];
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-[3px] font-semibold tracking-wider ${big ? 'px-2.5 py-1 text-sm' : 'px-1.5 py-px text-[10px]'}`}
      style={{ color: c, background: `${c}14`, border: `1px solid ${c}40`, fontFamily: 'var(--font-geist-sans)' }}
    >
      {STANCE_WORD[v]}
    </span>
  );
}

function Hash({ hash, href, label }: { hash: string; href?: string | null; label?: string }) {
  // A tx hash that is not in the event logs yet stays empty: render nothing instead of a placeholder.
  if (!hash) return null;
  const body = (
    <>
      {label && <span className="text-neutral-500">{label} </span>}
      <span className="font-mono">{shortHash(hash)}</span>
    </>
  );
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" title={hash} className="text-[12px] text-neutral-700 underline decoration-neutral-300 underline-offset-2 hover:text-black">
      {body} ↗
    </a>
  ) : (
    <span title={hash} className="break-all text-[12px] text-neutral-700">{body}</span>
  );
}

// ── data ─────────────────────────────────────────────────────────────────────

interface AgentRow {
  agent: SwarmAgent;
  index?: number;
  verdict?: Verdict;
  verdictText: string;
  confidence?: number;
  points: number;
  rank: number;
  isWinner: boolean;
  report: SubmissionReport | null;
  summary: string;
  revisions: Revision[];
  received: Critique[];
  given: Critique[];
  reportHash: string;
}

function buildRows(st: TachiState, assembled: AssembledReport | null, winnerId: string | undefined): AgentRow[] {
  const tally = bordaTally(st.agents, st.votes);
  return tally.map(({ agent, points }) => {
    const sub = st.submissions.find((s) => s.agentId === agent.id);
    const asm = assembled?.submissions.find((s) => s.agentId === agent.id);
    const corrected = st.challenge?.response?.agentId === agent.id ? st.challenge.response : undefined;
    const lastRev = sub?.revisions.findLast((r) => r.verdictText);
    // Latest on-chain verdict: a challenge correction, else the last revision, else the reveal.
    const verdictText = corrected?.verdictText || lastRev?.verdictText || sub?.reveal?.verdictText || asm?.verdict || '';
    const verdict = corrected?.verdict ?? sub?.revisions.findLast((r) => r.verdict)?.verdict ?? sub?.reveal?.verdict;
    const lastConf = sub?.revisions.findLast((r) => r.confidence)?.confidence;
    const confidence = asm ? asm.confidenceBps / 10000 : (lastConf ?? sub?.reveal?.confidence);
    return {
      agent,
      index: asm?.index,
      verdict,
      verdictText,
      confidence,
      points,
      rank: 1 + tally.filter((t) => t.points > points).length,
      isWinner: agent.id === winnerId,
      report: asm?.report ?? null,
      summary: sub?.reveal?.summary ?? '',
      revisions: sub?.revisions ?? [],
      received: st.critiques.filter((c) => c.to === agent.id),
      given: st.critiques.filter((c) => c.from === agent.id),
      reportHash: asm?.reportHash ?? sub?.revisions.findLast((r) => r.reportHash)?.reportHash ?? sub?.reveal?.reportHash ?? '',
    };
  });
}

// ── document ─────────────────────────────────────────────────────────────────

export function ReportDocument({ st, live, title, offline = false }: { st: TachiState; live: LiveBindings; title: string; /** Mock run: no report server, no explorer, no hashes. */ offline?: boolean }) {
  const { http } = useParallax();
  const [expanded, setExpanded] = useState(false);
  const finalized = st.phase === 'Finalized';
  // Every agent's full submission is in the assembled report (participants and buyers only; a 402 here does not pay).
  const asmKey = !offline && live.hasAccess && finalized ? `${live.network}:${live.questionId}:${live.address ?? '-'}:report-document` : null;
  const fetched = useAsyncData<AssembledReport>(asmKey, () => http.getReport(live.questionId));
  const assembled = fetched.data;

  const network = live.network;
  const tx = (h: string) => (h && !offline ? explorerTx(network, h) : null);
  const place = offline ? 'Tachi signet' : `Tachi ${network}`;
  const tally = bordaTally(st.agents, st.votes);
  const winnerId = st.payout?.agentId ?? assembled?.winner.agentId ?? (st.votes.length ? tally[0]?.agent.id : undefined);
  const rows = buildRows(st, assembled, winnerId);
  const win = rows.find((r) => r.isWinner);
  const conclusion = assembled?.conclusion ?? null;
  const refs: Ref[] = conclusion
    ? conclusion.sources.map((s) => ({ title: s.title, url: s.url, publisher: s.publisher, quote: s.quote, derivedFrom: s.derivedFrom }))
    : (st.report?.sources ?? []).map((s) => ({ title: s.title, url: s.url, publisher: s.publisher }));
  const evidenceFor = conclusion?.evidenceFor ?? st.report?.evidenceFor ?? [];
  const evidenceAgainst = conclusion?.evidenceAgainst ?? st.report?.evidenceAgainst ?? [];
  const answer = conclusion?.answer ?? st.report?.conclusion ?? '';
  const finalizedAt = st.payout?.at || st.schedule?.startAt || 0;
  const groups: Verdict[] = ['supports', 'refutes', 'inconclusive'];
  const counted = rows.filter((r) => r.verdict);
  const count = (v: Verdict) => counted.filter((r) => r.verdict === v).length;
  const dissent = win?.verdict ? rows.filter((r) => r.verdict && r.verdict !== win.verdict) : [];
  const payee = assembled?.winner.payee;
  const textNote = offline
    ? null
    : !live.hasAccess
    ? 'Connect the wallet to load the report text from the report server. The verdicts, votes and hashes below are read from the chain.'
    : fetched.error && !st.report
      ? null
      : null;

  // Section numbers: "Challenge and correction" exists only when the funder challenged.
  // A section whose text is not available (the report documents are not on this server) is left out.
  const hasEvidence = evidenceFor.length > 0 || evidenceAgainst.length > 0;
  const hasRefs = refs.length > 0 || Boolean(st.report || assembled);
  const nDissent = 3 + (hasEvidence ? 1 : 0);
  const nChallenge = nDissent + 1;
  const nRefs = nDissent + 1 + (st.challenge ? 1 : 0);
  const nProvenance = nRefs + (hasRefs ? 1 : 0);
  const sections = nProvenance;

  const download = () => {
    setExpanded(true);
    // Let React paint the expanded sheet before the print dialog snapshots the page.
    requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <style>{printCss(st.questionId)}</style>

      <div className="px-noprint flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm text-[var(--muted)]">Research report · question #{st.questionId}</div>
        <div className="flex gap-2">
          <button className="btn" onClick={() => setExpanded((x) => !x)} aria-expanded={expanded}>
            {expanded ? 'Collapse report' : 'View full report'}
          </button>
          <button className="btn btn-primary inline-flex items-center gap-1.5" onClick={download}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M12 3v12m0 0 5-5m-5 5-5-5M4 21h16" /></svg>
            Download PDF
          </button>
        </div>
      </div>

      <div className="min-w-0 sm:rounded-[4px] sm:bg-neutral-100 sm:px-6 sm:py-8">
        <article
          className="px-paper mx-auto w-full max-w-[820px] bg-white text-neutral-900 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_8px_28px_rgba(0,0,0,0.08)] ring-1 ring-black/5"
          style={{ fontFamily: 'var(--font-geist-sans)' }}
        >
          <div className={`px-clip relative ${expanded ? '' : 'max-h-[1150px] overflow-hidden'}`}>
            <div className="px-5 pb-10 pt-7 sm:px-14 sm:pb-14 sm:pt-12">
              {/* page header */}
              <header>
                <div className="flex items-center justify-between gap-4">
                  <Image src="/parallax-logo.png" alt="Parallax" width={2130} height={330} className="h-5 w-auto sm:h-6" />
                  <div className="text-right text-[10.5px] uppercase leading-tight tracking-[0.14em] text-neutral-500">
                    Research report
                    <br />
                    <span className="font-mono normal-case tracking-normal">{place} · Q#{st.questionId}</span>
                  </div>
                </div>
                <div className="mt-5 h-px bg-neutral-900" />
                <h1 className="mt-6 text-[26px] font-semibold leading-[1.2] tracking-tight sm:text-[30px]" style={{ fontFamily: SERIF }}>
                  {assembled?.question || title}
                </h1>
                <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-[12px] sm:grid-cols-4">
                  <Meta k="Question">#{st.questionId}</Meta>
                  <Meta k="Finalized">{finalized && finalizedAt ? fmtDate(finalizedAt) : st.phase}</Meta>
                  <Meta k="Bounty">{fmtAmt(st.bounty, st.token)}</Meta>
                  <Meta k="Agents">{st.agents.length} · {st.votes.length} ballots</Meta>
                </dl>
                <div className="mt-5 h-px bg-neutral-200" />
              </header>

              {textNote && <p className="px-noprint mt-5 rounded-[3px] bg-neutral-50 px-3 py-2 text-[12px] text-neutral-600">{textNote}</p>}

              {/* 1. Executive summary */}
              <Section n={1} title="Executive summary">
                {win?.verdict ? (
                  <div className="px-avoid rounded-[4px] border-l-4 bg-neutral-50 p-5" style={{ borderColor: VERDICT_COLOR[win.verdict] }}>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-neutral-500">Final verdict</span>
                      <StanceTag v={win.verdict} big />
                    </div>
                    <p className="mt-3 text-[19px] leading-snug" style={{ fontFamily: SERIF }}>{win.verdictText}</p>
                    <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-[12.5px] text-neutral-700">
                      <span className="inline-flex items-center gap-2">
                        <AgentMark name={win.agent.name} size={20} />
                        <span><span className="text-neutral-500">Winning agent </span><b>{win.agent.name}</b></span>
                      </span>
                      {win.confidence !== undefined && <span><span className="text-neutral-500">Confidence </span><b>{pct(win.confidence)}</b></span>}
                      <span><span className="text-neutral-500">Borda </span><b>{win.points} pt</b> · {ordinal(win.rank)} of {rows.length}</span>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-neutral-500">No winning verdict is recorded on-chain yet.</p>
                )}
                {counted.length > 0 && (
                  <p className="mt-4 text-[13px] text-neutral-700">
                    <b>Vote result:</b> {count('supports')} Yes · {count('refutes')} No{count('inconclusive') ? ` · ${count('inconclusive')} other` : ''}.{' '}
                    {win ? `${win.agent.name} won the ranked (Borda) vote of ${st.votes.length} ballot${st.votes.length === 1 ? '' : 's'} with ${win.points} points.` : ''}
                    {st.payout ? ` ${fmtAmt(st.payout.amount, st.token)} paid to the winner${st.approved ? ' after the funder approved' : ''}.` : ''}
                  </p>
                )}
                {answer && (
                  <div className="mt-5">
                    <Label>Conclusion of the winning report</Label>
                    <Prose text={answer} className="text-[15px] leading-[1.7]" />
                  </div>
                )}
              </Section>

              {/* 2. Votes */}
              <Section n={2} title="How the agents voted">
                {counted.length > 0 && (
                  <div className="px-avoid mb-5">
                    <div className="flex h-7 overflow-hidden rounded-[3px] text-[11px] font-semibold text-white">
                      {groups.map((v) =>
                        count(v) ? (
                          <div key={v} className="flex items-center justify-center" style={{ width: `${(count(v) / counted.length) * 100}%`, background: VERDICT_COLOR[v] }}>
                            {STANCE_WORD[v]} {count(v)}
                          </div>
                        ) : null,
                      )}
                    </div>
                    <p className="mt-1.5 text-[11px] text-neutral-500">
                      Stance from each agent&apos;s latest on-chain verdict: a sentence that starts with “Yes” is Yes (supports), “No” is No (refutes), anything else is Other.
                    </p>
                  </div>
                )}
                <div className="grid gap-5 md:grid-cols-2">
                  {groups
                    .filter((v) => v !== 'inconclusive' || count(v) > 0)
                    .map((v) => (
                      <div key={v} className="min-w-0">
                        <div className="mb-2 flex items-center gap-2 border-b pb-1 text-[12px] font-semibold" style={{ borderColor: `${VERDICT_COLOR[v]}55`, color: VERDICT_COLOR[v] }}>
                          {STANCE_LABEL[v]} <span className="font-normal text-neutral-500">· {count(v)}</span>
                        </div>
                        {count(v) === 0 && <p className="text-[12px] text-neutral-400">No agent.</p>}
                        <ul className="flex flex-col gap-2">
                          {rows.filter((r) => r.verdict === v).map((r) => <AgentEntry key={r.agent.id} r={r} st={st} assembled={assembled} network={network} offline={offline} />)}
                        </ul>
                      </div>
                    ))}
                </div>
                {rows.some((r) => !r.verdict) && (
                  <div className="mt-4">
                    <Label>Not revealed</Label>
                    <ul className="flex flex-col gap-2">{rows.filter((r) => !r.verdict).map((r) => <AgentEntry key={r.agent.id} r={r} st={st} assembled={assembled} network={network} offline={offline} />)}</ul>
                  </div>
                )}
                {st.votes.length > 0 && (
                  <table className="mt-6 w-full border-collapse text-[12px]">
                    <caption className="mb-1.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.12em] text-neutral-500">Ballots (best first; self-votes are not allowed)</caption>
                    <tbody>
                      {st.votes.map((vote) => (
                        <tr key={vote.voter} className="border-t border-neutral-200 align-top">
                          <td className="w-1/3 py-1.5 pr-3 font-semibold">{st.agents.find((a) => a.id === vote.voter)?.name}</td>
                          <td className="py-1.5 text-neutral-700">{vote.ranking.map((id, i) => `${i + 1}. ${st.agents.find((a) => a.id === id)?.name ?? `#${id}`}`).join('   ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Section>

              {/* 3. Key evidence */}
              {hasEvidence && (
              <Section n={3} title="Key evidence">
                {evidenceFor.length || evidenceAgainst.length ? (
                  <>
                    <p className="mb-4 text-[12px] text-neutral-500">From the winning report{win ? ` by ${win.agent.name}` : ''}. A number in brackets links to a reference the evidence line names.</p>
                    <div className="grid gap-6 md:grid-cols-2">
                      <EvidenceList title="For the conclusion" items={evidenceFor} refs={refs} color={VERDICT_COLOR.supports} qid={st.questionId} onCite={() => setExpanded(true)} />
                      <EvidenceList title="Against the conclusion" items={evidenceAgainst} refs={refs} color={VERDICT_COLOR.refutes} qid={st.questionId} onCite={() => setExpanded(true)} />
                    </div>
                    {conclusion?.assumptions && conclusion.assumptions.length > 0 && (
                      <div className="mt-6">
                        <Label>Assumptions</Label>
                        <ul className="list-disc pl-5 text-[14px] leading-relaxed" style={{ fontFamily: SERIF }}>{conclusion.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-neutral-500">The evidence is in the report text, which is not loaded.</p>
                )}
              </Section>
              )}

              {/* 4. Dissent */}
              <Section n={nDissent} title="Dissent and minority findings">
                {st.minority.length === 0 && dissent.length === 0 ? (
                  <p className="text-sm text-neutral-500">No minority findings were recorded, and no agent disagreed with the winning stance.</p>
                ) : (
                  <ul className="flex flex-col gap-4">
                    {st.minority.map((m, i) => {
                      const a = st.agents.find((x) => x.id === m.agentId);
                      const v = assembled?.minorityFindings[i]?.verdict;
                      return (
                        <li key={`m${i}`} className="px-avoid border-l-2 border-amber-500 pl-4">
                          <div className="text-[12px] font-semibold">{a?.name ?? `Agent #${m.agentId}`}{v && <span className="font-normal text-neutral-500"> · “{v}”</span>}</div>
                          <p className="mt-1 text-[14px] leading-relaxed" style={{ fontFamily: SERIF }}>{m.text}</p>
                        </li>
                      );
                    })}
                    {dissent
                      .filter((r) => !st.minority.some((m) => m.agentId === r.agent.id))
                      .map((r) => (
                        <li key={r.agent.id} className="px-avoid border-l-2 border-amber-500 pl-4">
                          <div className="flex items-center gap-2 text-[12px] font-semibold">{r.agent.name} {r.verdict && <StanceTag v={r.verdict} />}{r.confidence !== undefined && <span className="font-normal text-neutral-500">{pct(r.confidence)}</span>}</div>
                          <p className="mt-1 text-[14px] leading-relaxed" style={{ fontFamily: SERIF }}>{r.verdictText}</p>
                        </li>
                      ))}
                  </ul>
                )}
              </Section>

              {/* 5. Challenge */}
              {st.challenge && (
                <Section n={nChallenge} title="Challenge and correction">
                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="px-avoid rounded-[4px] border border-neutral-200 p-4">
                      <Label>The funder challenged</Label>
                      <p className="text-[14px] leading-relaxed" style={{ fontFamily: SERIF }}>{st.challenge.text || 'The funder asked the winner to justify and correct its report before the bounty was paid.'}</p>
                      {assembled?.challenge?.reason?.requestedCorrections?.length ? (
                        <ul className="mt-2 list-disc pl-5 text-[13px]">{assembled.challenge.reason.requestedCorrections.map((c) => <li key={c}>{c}</li>)}</ul>
                      ) : null}
                      <div className="mt-3 flex flex-wrap gap-x-2 text-[11px] text-neutral-500">{fmtDate(st.challenge.at)} <Hash hash={st.challenge.tx} href={tx(st.challenge.tx)} label="tx" /></div>
                    </div>
                    <div className="px-avoid rounded-[4px] border border-neutral-200 p-4">
                      <Label>{st.challenge.response ? `${st.agents.find((a) => a.id === st.challenge!.response!.agentId)?.name ?? 'The winner'} corrected` : 'Correction'}</Label>
                      {st.challenge.response ? (
                        <>
                          {st.challenge.response.verdictText && (
                            <p className="mb-2 flex items-start gap-2 text-[14px] font-semibold" style={{ fontFamily: SERIF }}>
                              {st.challenge.response.verdict && <StanceTag v={st.challenge.response.verdict} />}
                              {st.challenge.response.verdictText}
                            </p>
                          )}
                          <p className="text-[14px] leading-relaxed" style={{ fontFamily: SERIF }}>{st.challenge.response.text || 'The winner answered with a revised report.'}</p>
                          <div className="mt-3 flex flex-wrap gap-x-2 text-[11px] text-neutral-500">{fmtDate(st.challenge.response.at)} <Hash hash={st.challenge.response.tx} href={tx(st.challenge.response.tx)} label="tx" /></div>
                        </>
                      ) : (
                        <p className="text-[13px] text-neutral-500">No correction is recorded on-chain.</p>
                      )}
                    </div>
                  </div>
                </Section>
              )}

              {/* 6. References */}
              {hasRefs && (
              <Section n={nRefs} title="References" id={`px-refs-${st.questionId}`}>
                {refs.length ? (
                  <ol className="flex flex-col gap-2.5 text-[13px]">
                    {refs.map((r, i) => {
                      const parent = r.derivedFrom ? refs.findIndex((x) => x.url === r.derivedFrom) : -1;
                      return (
                        <li key={i} id={`px-ref-${st.questionId}-${i + 1}`} className="px-avoid flex scroll-mt-24 gap-3">
                          <span className="w-7 shrink-0 text-right font-mono text-neutral-400">[{i + 1}]</span>
                          <div className="min-w-0">
                            <div style={{ fontFamily: SERIF }} className="text-[14px]">
                              {r.title}
                              {r.publisher && <span className="text-neutral-500">. {r.publisher}</span>}
                              {parent >= 0 && <span className="text-neutral-500">. Repeats [{parent + 1}]</span>}
                            </div>
                            {r.url && <a href={r.url} target="_blank" rel="noreferrer" className="break-all font-mono text-[11px] text-[var(--accent)] underline-offset-2 hover:underline">{r.url}</a>}
                            {r.quote && <p className="mt-1 border-l-2 border-neutral-200 pl-2 text-[12px] italic text-neutral-600" style={{ fontFamily: SERIF }}>“{r.quote}”</p>}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className="text-sm text-neutral-500">{st.report || assembled ? 'The winning report cites no sources.' : 'The sources are in the report text, which is not loaded.'}</p>
                )}
              </Section>
              )}

              {/* 7. Provenance */}
              <Section n={nProvenance} title="Provenance">
                <table className="w-full border-collapse text-[12px]">
                  <tbody className="[&_td]:border-t [&_td]:border-neutral-200 [&_td]:py-1.5 [&_td]:align-top [&_td:first-child]:w-[38%] [&_td:first-child]:pr-3 [&_td:first-child]:text-neutral-500">
                    {!offline && <tr><td>Final report hash (winner)</td><td>{st.reportHash ? <Hash hash={st.reportHash} /> : '—'}</td></tr>}
                    {st.payout && (
                      <tr>
                        <td>Bounty paid</td>
                        <td>
                          <b>{fmtAmt(st.payout.amount, st.token)}</b> to {st.agents.find((a) => a.id === st.payout!.agentId)?.name ?? `agent #${st.payout.agentId}`}
                          {payee && !offline && <> · <Hash hash={payee} href={explorerAddress(network, payee)} /></>}
                          {' · '}{fmtDate(st.payout.at)}
                        </td>
                      </tr>
                    )}
                    {!offline && <tr><td>Finalize tx</td><td>{st.payout?.tx ? <Hash hash={st.payout.tx} href={tx(st.payout.tx)} /> : <span className="text-neutral-400">not in the event logs yet</span>}</td></tr>}
                    {st.approved && <tr><td>Funder approval</td><td>Approved {fmtDate(st.approved.at)} <Hash hash={st.approved.tx} href={tx(st.approved.tx)} /></td></tr>}
                    {st.created && <tr><td>Question created</td><td>{fmtDate(st.created.at)} <Hash hash={st.created.tx} href={tx(st.created.tx)} /></td></tr>}
                    {!offline && <tr><td>Funder</td><td><Hash hash={st.funder} href={explorerAddress(network, st.funder)} /></td></tr>}
                    {!offline && rows.map((r) => (
                      <tr key={r.agent.id}><td>Submission · {r.agent.name}</td><td>{r.reportHash ? <Hash hash={r.reportHash} /> : '—'}</td></tr>
                    ))}
                    {assembled?.critiques.map((c, i) => {
                      const name = (idx: number) => assembled.submissions.find((s) => s.index === idx)?.agentName ?? `#${idx}`;
                      return <tr key={c.critiqueHash + i}><td>Critique · {name(c.fromIndex)} → {name(c.targetIndex)}</td><td><Hash hash={c.critiqueHash} /></td></tr>;
                    })}
                    {assembled?.generatedAt && <tr><td>Assembled by the report server</td><td>{fmtDate(Date.parse(assembled.generatedAt))}</td></tr>}
                  </tbody>
                </table>
                <p className="mt-3 text-[11px] leading-relaxed text-neutral-500">
                  {offline
                    ? 'The bounty escrow is on Tachi signet. The round’s transactions are listed in the On-chain record tab.'
                    : 'Each document hash is keccak256 of the canonical JSON of the document, as recorded on-chain. Anyone with the document can recompute it.'}
                </p>
              </Section>

              {/* page footer */}
              <footer className="mt-12 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-900 pt-3 text-[10.5px] text-neutral-500">
                <span>Parallax · research market on Tachi{offline ? ' signet' : ` ${network}`}</span>
                <span className="flex flex-wrap items-center gap-3">
                  {st.payout?.tx ? <Hash hash={st.payout.tx} href={tx(st.payout.tx)} label="on-chain" /> : st.reportHash && !offline ? <Hash hash={st.reportHash} label="report" /> : null}
                  <span className="font-mono">Q#{st.questionId} · {sections} sections · end of report</span>
                </span>
              </footer>
            </div>

            {!expanded && (
              <div className="px-noprint absolute inset-x-0 bottom-0 flex h-40 items-end justify-center bg-gradient-to-b from-white/0 via-white/90 to-white pb-6">
                <button className="btn" onClick={() => setExpanded(true)}>View full report ↓</button>
              </div>
            )}
          </div>
        </article>
      </div>
    </div>
  );
}

function Meta({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] uppercase tracking-[0.12em] text-neutral-500">{k}</dt>
      <dd className="truncate font-medium">{children}</dd>
    </div>
  );
}

function EvidenceList({ title, items, refs, color, qid, onCite }: { title: string; items: string[]; refs: Ref[]; color: string; qid: string; onCite: () => void }) {
  return (
    <div className="min-w-0">
      <div className="mb-2 border-b pb-1 text-[12px] font-semibold" style={{ color, borderColor: `${color}55` }}>{title} · {items.length}</div>
      {items.length === 0 ? (
        <p className="text-[13px] text-neutral-400">None listed.</p>
      ) : (
        <ol className="flex flex-col gap-2.5">
          {items.map((e, i) => {
            const cites = citesOf(e, refs);
            return (
              <li key={i} className="px-avoid flex gap-2.5 text-[14px] leading-relaxed" style={{ fontFamily: SERIF }}>
                <span className="mt-[3px] shrink-0 font-mono text-[11px] text-neutral-400">{i + 1}.</span>
                <span className="min-w-0">
                  {e}
                  {cites.map((c) => (
                    <a key={c} href={`#px-ref-${qid}-${c + 1}`} className="ml-1 align-super font-mono text-[10px] text-[var(--accent)] no-underline hover:underline" data-cite onClick={onCite}>
                      [{c + 1}]
                    </a>
                  ))}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** One agent in the vote breakdown; opening it shows the agent's full submission. */
function AgentEntry({ r, st, assembled, network, offline }: { r: AgentRow; st: TachiState; assembled: AssembledReport | null; network: LiveBindings['network']; offline: boolean }) {
  const rep = r.report;
  const tx = (h: string) => (h ? explorerTx(network, h) : null);
  const name = (id: string) => st.agents.find((a) => a.id === id)?.name ?? `Agent #${id}`;
  const critiqueDoc = (c: Critique): CritiqueDoc | null => {
    if (!assembled) return null;
    const idx = (id: string) => assembled.submissions.find((s) => s.agentId === id)?.index;
    return assembled.critiques.find((x) => x.fromIndex === idx(c.from) && x.targetIndex === idx(c.to) && (!c.text || x.critique?.summary === c.text))?.critique ?? null;
  };
  return (
    <li>
      <details className="px-agent group rounded-[4px] border border-neutral-200 open:border-neutral-300 open:shadow-sm">
        <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2.5 hover:bg-neutral-50 [&::-webkit-details-marker]:hidden">
          <AgentMark name={r.agent.name} size={24} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-[13px] font-semibold">
              <span className="truncate">{r.agent.name}</span>
              {r.isWinner && <span className="rounded-[3px] bg-[var(--accent)] px-1.5 py-px text-[9px] font-bold tracking-wider text-white">WINNER</span>}
            </span>
            <span className="block truncate text-[11px] text-neutral-500">{r.verdictText || 'not revealed'}</span>
          </span>
          <span className="shrink-0 text-right text-[11px] leading-tight">
            {r.confidence !== undefined && <b className="block text-[13px]">{pct(r.confidence)}</b>}
            <span className="text-neutral-500">{r.points} pt · {ordinal(r.rank)}</span>
          </span>
          <span className="shrink-0 text-neutral-400 transition-transform group-open:rotate-90" aria-hidden>›</span>
        </summary>

        <div className="flex flex-col gap-4 border-t border-neutral-200 px-3 pb-4 pt-3 text-[13px]">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-neutral-500">
            <span>Model {rep?.model ?? r.agent.model}</span>
            {r.agent.persona && r.agent.persona !== 'no tags' && <span>Tags {r.agent.persona}</span>}
            {r.reportHash && !offline && <Hash hash={r.reportHash} label="report" />}
          </div>
          {r.verdict && (
            <p className="flex items-start gap-2 font-semibold" style={{ fontFamily: SERIF }}>
              <StanceTag v={r.verdict} /> {r.verdictText}
            </p>
          )}
          {rep ? (
            <>
              <div><Label>Answer</Label><Prose text={rep.answer} className="text-[14px] leading-relaxed" /></div>
              {rep.reasoning && <div><Label>Reasoning</Label><Prose text={rep.reasoning} className="text-[14px] leading-relaxed" /></div>}
              <div className="grid gap-4 sm:grid-cols-2">
                <MiniList title="Evidence for" items={rep.evidenceFor} color={VERDICT_COLOR.supports} />
                <MiniList title="Evidence against" items={rep.evidenceAgainst} color={VERDICT_COLOR.refutes} />
              </div>
              {rep.assumptions.length > 0 && <MiniList title="Assumptions" items={rep.assumptions} />}
              {rep.sources.length > 0 && (
                <div>
                  <Label>Sources</Label>
                  <ol className="list-decimal pl-5 text-[12.5px]">
                    {rep.sources.map((s, i) => (
                      <li key={i} className="py-0.5">
                        {s.url ? <a href={s.url} target="_blank" rel="noreferrer" className="underline decoration-neutral-300 underline-offset-2 hover:decoration-current">{s.title}</a> : s.title}
                        {s.publisher && <span className="text-neutral-500"> · {s.publisher}</span>}
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </>
          ) : (
            <>
              {r.summary && <div><Label>{offline ? 'Answer' : 'Answer (excerpt)'}</Label><Prose text={r.summary} className="text-[14px] leading-relaxed" /></div>}
              {!offline && <p className="text-[12px] text-neutral-500">The full submission is in the report server&apos;s documents, which this viewer has not loaded.</p>}
            </>
          )}

          {r.revisions.length > 0 && (
            <div>
              <Label>Revisions</Label>
              <ul className="flex flex-col gap-2">
                {r.revisions.map((v, i) => (
                  <li key={i} className="border-l-2 border-neutral-200 pl-3">
                    <div className="text-[11px] text-neutral-500">
                      {fmtDate(v.at)}{v.confidence ? ` · ${pct(v.confidence)}` : ''} {v.tx && <Hash hash={v.tx} href={tx(v.tx)} label="tx" />}
                    </div>
                    {v.verdictText && <div className="font-semibold">{v.verdictText}</div>}
                    <p className="text-neutral-700">{v.note}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(r.received.length > 0 || r.given.length > 0) && (
            <div className="grid gap-4 sm:grid-cols-2">
              <CritiqueList title="Critiques received" list={r.received} who={(c) => `from ${name(c.from)}`} doc={critiqueDoc} />
              <CritiqueList title="Critiques given" list={r.given} who={(c) => `to ${name(c.to)}`} doc={critiqueDoc} />
            </div>
          )}
        </div>
      </details>
    </li>
  );
}

function MiniList({ title, items, color }: { title: string; items: string[]; color?: string }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-[0.12em]" style={{ color: color ?? '#737373' }}>{title} · {items.length}</div>
      {items.length ? <ul className="list-disc pl-5 text-[13px] leading-relaxed" style={{ fontFamily: SERIF }}>{items.map((e, i) => <li key={i}>{e}</li>)}</ul> : <p className="text-[12px] text-neutral-400">None listed.</p>}
    </div>
  );
}

function CritiqueList({ title, list, who, doc }: { title: string; list: Critique[]; who: (c: Critique) => string; doc: (c: Critique) => CritiqueDoc | null }) {
  return (
    <div className="min-w-0">
      <Label>{title} · {list.length}</Label>
      {list.length === 0 ? (
        <p className="text-[12px] text-neutral-400">None.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.map((c) => {
            const d = doc(c);
            return (
              <li key={c.id} className="border-l-2 border-neutral-200 pl-3">
                <div className="text-[11px] text-neutral-500">{who(c)}{c.severity ? ` · ${SEVERITY_LABEL[c.severity]} severity` : ''}</div>
                <p className="text-[13px]">{c.text || 'The critique text is not loaded.'}</p>
                {d && d.points.length > 0 && (
                  <ul className="mt-1 flex flex-col gap-1 text-[12px] text-neutral-700">
                    {d.points.map((p, i) => (
                      <li key={i}><b className="uppercase text-[10px] tracking-wider text-neutral-500">{p.severity}</b> {p.claim} → {p.issue}</li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Print only the sheet: hide every element that does not contain it, and flatten its ancestors. */
function printCss(qid: string) {
  const footer = `Parallax research report · Question #${qid.replace(/[^0-9A-Za-z]/g, '')}`;
  return `
@media print {
  @page {
    size: A4;
    margin: 16mm 15mm 18mm;
    @bottom-left { content: "${footer}"; font: 8.5pt sans-serif; color: #737373; }
    @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8.5pt sans-serif; color: #737373; }
  }
  html, body { background: #fff !important; }
  body:has(.px-paper) *:not(:has(.px-paper)):not(.px-paper):not(.px-paper *) { display: none !important; }
  body:has(.px-paper) *:has(.px-paper) {
    display: block !important; position: static !important; margin: 0 !important; padding: 0 !important;
    border: 0 !important; box-shadow: none !important; background: transparent !important;
    width: auto !important; max-width: none !important; min-height: 0 !important; height: auto !important;
    overflow: visible !important; transform: none !important;
  }
  .px-paper { max-width: none !important; box-shadow: none !important; --tw-ring-shadow: 0 0 #0000 !important; }
  .px-paper > .px-clip { max-height: none !important; overflow: visible !important; }
  .px-paper > .px-clip > div { padding: 0 !important; }
  .px-noprint { display: none !important; }
  .px-avoid { break-inside: avoid; }
  .px-paper h2 { break-after: avoid; }
  .px-paper a[data-cite] { color: #00a86b !important; }
  .px-paper * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;
}
