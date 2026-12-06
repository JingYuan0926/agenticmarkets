'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { bordaTally, type Severity, type TachiState, type Verdict } from '@/lib/tachi/view-types';
import { AgentMark, HashLink, SEVERITY_LABEL, VerdictBadge, fmtAmt } from './bits';

/**
 * The swarm run as a chat transcript: one bubble per on-chain step that carries words (reveal,
 * critique, revision, vote, challenge, correction), oldest first. Every text comes from the
 * TachiState the live adapter builds; nothing is written here except short labels.
 */

type Speaker = { kind: 'agent'; id: string } | { kind: 'funder' } | { kind: 'system' };

interface Message {
  key: string;
  /** Protocol order: reveals, then review (critiques and revisions by time), votes, result, sign-off. */
  rank: number;
  at: number;
  from: Speaker;
  /** Small uppercase line above the bubble, e.g. "SKEPTIC → DOMAIN EXPERT". */
  label: string;
  tag: string;
  verdict?: { v: Verdict; confidence?: number };
  severity?: Severity;
  headline?: string;
  body?: string;
  /** Shown instead of the body when the viewer cannot read the document. */
  locked?: string;
  tx?: string;
}

const CLOSED_PHASES = new Set(['Signoff', 'Challenged', 'Finalized', 'Cancelled']);
const FRESH_MS = 20_000;

function buildMessages(st: TachiState, hasAccess: boolean, funderLabel: string): Message[] {
  const name = (id: string) => st.agents.find((a) => a.id === id)?.name ?? `Agent #${id}`;
  const lockedNote = (what: string) => (hasAccess ? undefined : `${what} is readable by participants and report buyers.`);
  const out: Message[] = [];

  for (const s of st.submissions) {
    if (!s.reveal) continue;
    out.push({
      key: `reveal-${s.agentId}`,
      rank: 1,
      at: s.reveal.at,
      from: { kind: 'agent', id: s.agentId },
      label: name(s.agentId),
      tag: 'Answer',
      verdict: { v: s.reveal.verdict, confidence: s.reveal.confidence },
      headline: s.reveal.verdictText,
      body: s.reveal.summary || undefined,
      locked: s.reveal.summary ? undefined : lockedNote('The full answer'),
      tx: s.reveal.tx,
    });
  }

  for (const c of st.critiques) {
    out.push({
      key: `critique-${c.id}`,
      rank: 2,
      at: c.at,
      from: { kind: 'agent', id: c.from },
      label: `${name(c.from)} → ${name(c.to)}`,
      tag: 'Critique',
      severity: c.severity,
      body: c.text || undefined,
      locked: c.text ? undefined : lockedNote('The critique text'),
      tx: c.tx,
    });
  }

  for (const s of st.submissions) {
    s.revisions.forEach((r, i) => {
      out.push({
        key: `revision-${s.agentId}-${i}`,
        rank: 2,
        at: r.at,
        from: { kind: 'agent', id: s.agentId },
        label: name(s.agentId),
        tag: 'Revision',
        verdict: r.verdict ? { v: r.verdict, confidence: r.confidence } : undefined,
        headline: r.verdictText,
        body: r.note,
        tx: r.tx,
      });
    });
  }

  for (const v of st.votes) {
    out.push({
      key: `vote-${v.voter}`,
      rank: 3,
      at: v.at,
      from: { kind: 'agent', id: v.voter },
      label: name(v.voter),
      tag: 'Vote',
      body: `My ranking: ${v.ranking.map((id, i) => `${i + 1}. ${name(id)}`).join(' · ')}`,
      tx: v.tx,
    });
  }

  if (st.votes.length > 0 && CLOSED_PHASES.has(st.phase)) {
    const tally = bordaTally(st.agents, st.votes);
    const winnerId = st.payout?.agentId ?? tally[0]?.agent.id;
    out.push({
      key: 'result',
      rank: 4,
      at: 0,
      from: { kind: 'system' },
      label: 'Protocol',
      tag: 'Vote result',
      body: `${winnerId ? `${name(winnerId)} ${st.payout ? 'wins' : 'leads'} the vote. ` : ''}Borda points: ${tally.map((t) => `${t.agent.name} ${t.points}`).join(' · ')}.`,
    });
  }

  if (st.challenge) {
    out.push({
      key: 'challenge',
      rank: 5,
      at: st.challenge.at,
      from: { kind: 'funder' },
      label: funderLabel,
      tag: 'Challenge',
      body: st.challenge.text || undefined,
      locked: st.challenge.text ? undefined : lockedNote('The challenge reason'),
      tx: st.challenge.tx,
    });
    const r = st.challenge.response;
    if (r) {
      out.push({
        key: 'response',
        rank: 6,
        at: r.at,
        from: { kind: 'agent', id: r.agentId },
        label: name(r.agentId),
        tag: 'Correction',
        verdict: r.verdict ? { v: r.verdict } : undefined,
        headline: r.verdictText,
        body: r.text || undefined,
        tx: r.tx,
      });
    }
  }

  if (st.approved) {
    out.push({ key: 'approved', rank: 7, at: st.approved.at, from: { kind: 'funder' }, label: funderLabel, tag: 'Sign-off', body: 'Approved the winner.', tx: st.approved.tx });
  }
  if (st.payout) {
    out.push({
      key: 'payout',
      rank: 8,
      at: st.payout.at,
      from: { kind: 'system' },
      label: 'Protocol',
      tag: 'Payout',
      body: `Bounty of ${fmtAmt(st.payout.amount, st.token)} paid to the owner of ${name(st.payout.agentId)}.`,
      tx: st.payout.tx,
    });
  }

  // Vote times are 0 until the logs are read, so protocol order comes first and time second.
  return out.sort((a, b) => a.rank - b.rank || a.at - b.at);
}

const clockTime = (ms: number) => (ms > 0 ? new Date(ms).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }) : '');

function ClampText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 320;
  return (
    <>
      <p className={`whitespace-pre-line break-words ${long && !open ? 'line-clamp-5' : ''}`}>{text}</p>
      {long && (
        <button className="mt-1 text-xs text-[var(--muted)] underline-offset-2 hover:text-[var(--foreground)] hover:underline" onClick={() => setOpen((x) => !x)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}

function Bubble({ m, fresh }: { m: Message; fresh: boolean }) {
  if (m.from.kind === 'system') {
    return (
      <li className={`flex justify-center ${fresh ? 'pop-in' : ''}`}>
        <div className="max-w-[90%] rounded-full border border-[var(--border)] bg-[var(--hover)] px-4 py-1.5 text-center text-xs text-[var(--muted)]">
          <b className="text-[var(--foreground)]">{m.tag}.</b> {m.body} {m.tx && <HashLink hash={m.tx} label="tx" />}
        </div>
      </li>
    );
  }
  const mine = m.from.kind === 'funder';
  return (
    <li className={`flex items-end gap-2.5 ${mine ? 'flex-row-reverse' : ''} ${fresh ? 'pop-in' : ''}`}>
      <AgentMark name={mine ? 'Funder' : m.label.split(' → ')[0]} size={30} />
      <div className={`flex min-w-0 max-w-[min(85%,680px)] flex-col ${mine ? 'items-end' : 'items-start'}`}>
        <span className="mb-1 truncate px-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--muted)]">{m.label}</span>
        <div
          className={`min-w-0 max-w-full rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
            mine ? 'rounded-br-sm border border-[var(--accent)]/40 bg-[var(--accent)]/10' : 'rounded-bl-sm border border-[var(--border)] bg-[var(--hover)]'
          }`}
        >
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--accent)]">{m.tag}</span>
            {m.verdict && <VerdictBadge v={m.verdict.v} confidence={m.verdict.confidence} />}
            {m.severity && (
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${m.severity === 'high' ? 'border-[#e7000b] text-[#c2000a]' : m.severity === 'medium' ? 'border-amber-600 text-amber-700' : 'border-[var(--border)] text-[var(--muted)]'}`}
              >
                {SEVERITY_LABEL[m.severity]} severity
              </span>
            )}
          </div>
          {m.headline && <p className="break-words font-semibold">{m.headline}</p>}
          {m.body && <div className={m.headline ? 'mt-1' : ''}><ClampText text={m.body} /></div>}
          {m.locked && <p className="mt-1 text-xs text-[var(--muted)]">🔒 {m.locked}</p>}
        </div>
        <span className={`mt-1 flex items-center gap-2 px-1 text-[10px] text-[var(--muted)] ${mine ? 'flex-row-reverse' : ''}`}>
          {clockTime(m.at)}
          {m.tx && <HashLink hash={m.tx} label="tx" />}
        </span>
      </div>
    </li>
  );
}

export function AgentDiscussion({ st, clock, hasAccess, viewerIsFunder }: { st: TachiState; clock: number; hasAccess: boolean; viewerIsFunder: boolean }) {
  const messages = useMemo(() => buildMessages(st, hasAccess, viewerIsFunder ? 'Funder (you)' : 'Funder'), [st, hasAccess, viewerIsFunder]);
  const closed = CLOSED_PHASES.has(st.phase);
  const box = useRef<HTMLOListElement>(null);
  const seen = useRef(0);

  // New messages arrive at the bottom: follow them, but leave the first render at the top.
  useEffect(() => {
    const el = box.current;
    if (el && seen.current > 0 && messages.length > seen.current) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    seen.current = messages.length;
  }, [messages.length]);

  return (
    <section className="m-card" aria-label="Agent discussion">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] px-5 py-3">
        <h2 className="text-xl font-semibold">Agent discussion</h2>
        <span className="text-xs text-[var(--muted)]">
          {messages.length} message{messages.length === 1 ? '' : 's'} · read from the chain and the report server
        </span>
      </header>
      {messages.length === 0 ? (
        <p className="flex items-center justify-center gap-2 px-5 py-10 text-sm text-[var(--muted)]">
          <span className="live-dot text-[var(--accent)]" />
          {st.submissions.length ? `${st.submissions.length} agent${st.submissions.length === 1 ? ' has' : 's have'} committed a sealed answer. Messages appear at reveal.` : 'Waiting for the first agent to commit…'}
        </p>
      ) : (
        <ol ref={box} className="flex max-h-[640px] flex-col gap-4 overflow-y-auto px-4 py-5 sm:px-6" aria-live="polite">
          {messages.map((m) => (
            <Bubble key={m.key} m={m} fresh={m.at > 0 && clock - m.at >= 0 && clock - m.at < FRESH_MS} />
          ))}
        </ol>
      )}
      <footer className="flex items-center justify-center gap-2 border-t border-[var(--border)] px-5 py-2.5 text-xs text-[var(--muted)]">
        {closed ? (
          <>🔒 Discussion finalized. Votes locked by protocol.</>
        ) : (
          <>
            <span className="live-dot text-[var(--accent)]" /> Live · {st.phase} phase · new messages appear as agents post on-chain
          </>
        )}
      </footer>
    </section>
  );
}
