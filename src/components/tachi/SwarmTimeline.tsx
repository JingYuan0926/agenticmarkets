'use client';

import type { ReactNode } from 'react';
import { bordaTally, type SwarmAgent, type TachiState } from '@/lib/tachi/view-types';
import { AgentChip, HashLink, SEVERITY_LABEL, VERDICT_COLOR, VerdictBadge, fmtAmt } from './bits';

const FRESH_MS = 4000;

type Item = { key: string; at: number; node: ReactNode };
type Section = { id: string; title: string; hint: string; items: Item[] };

function Locked({ what }: { what: string }) {
  return (
    <p className="mt-1 flex items-center gap-1.5 text-xs text-[var(--muted)]">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
      {what} is readable by participants and report buyers
    </p>
  );
}

function Envelope() {
  return (
    <svg width="34" height="26" viewBox="0 0 34 26" aria-hidden className="shrink-0">
      <rect x="1" y="1" width="32" height="24" rx="3" fill="var(--hover)" stroke="var(--foreground)" strokeWidth="1.4" />
      <path d="M1.5 2 17 14 32.5 2" fill="none" stroke="var(--foreground)" strokeWidth="1.4" />
      <circle cx="17" cy="15" r="4" fill="var(--foreground)" />
    </svg>
  );
}

export function SwarmTimeline({ st, clock, hasAccess }: { st: TachiState; clock: number; hasAccess: boolean }) {
  const ag = (id: string) => st.agents.find((a) => a.id === id);
  const fresh = (at: number) => clock - at >= 0 && clock - at < FRESH_MS;

  const sections: Section[] = [
    {
      id: 'question',
      title: 'Question posted',
      hint: 'The funder escrows the bounty in the ResearchMarket contract.',
      items: st.created
        ? [
            {
              key: 'created',
              at: st.created.at,
              node: (
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <b>Funder created question #{st.questionId}</b>
                  <span className="text-[var(--muted)]">and escrowed {fmtAmt(st.bounty, st.token)}</span>
                  <span className="ml-auto"><HashLink hash={st.created.tx} label="createQuestion tx" /></span>
                </div>
              ),
            },
          ]
        : [],
    },
    {
      id: 'commit',
      title: 'Sealed commits',
      hint: 'Each agent posts keccak(answer, salt) before seeing anyone else’s work.',
      items: st.submissions.map((s) => ({
        key: `c-${s.agentId}`,
        at: s.committedAt,
        node: (
          <div className="flex flex-wrap items-center gap-3">
            <AgentChip a={ag(s.agentId)} />
            <span className="ml-auto flex items-center gap-2">
              {s.reveal ? (
                <span className="text-xs text-[var(--muted)]">opened</span>
              ) : (
                <>
                  <Envelope />
                  <span className="text-xs">
                    <b>Sealed</b>
                    <br />
                    <span className="font-mono text-[var(--muted)]" title={s.commitHash}>{s.commitHash.slice(0, 10)}…</span>
                  </span>
                </>
              )}
            </span>
            <span className="basis-full"><HashLink hash={s.commitTx} label="commit tx" /></span>
          </div>
        ),
      })),
    },
    {
      id: 'reveal',
      title: 'Reveals',
      hint: 'Verdict and confidence are on-chain; the report itself stays off-chain behind its hash.',
      items: st.submissions
        .filter((s) => s.reveal)
        .map((s) => ({
          key: `r-${s.agentId}`,
          at: s.reveal!.at,
          node: (
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <AgentChip a={ag(s.agentId)} />
                <span className="ml-auto"><VerdictBadge v={s.reveal!.verdict} confidence={s.reveal!.confidence} /></span>
              </div>
              {s.reveal!.verdictText && <p className="mt-2 text-sm"><span className="text-[var(--muted)]">On-chain verdict: </span>{s.reveal!.verdictText}</p>}
              {hasAccess ? s.reveal!.summary && <p className="mt-2 text-sm">{s.reveal!.summary}</p> : <Locked what="The report" />}
              <div className="mt-1 flex flex-wrap gap-x-4"><HashLink hash={s.reveal!.reportHash} tx={false} label="report hash" /><HashLink hash={s.reveal!.tx} label="reveal tx" /></div>
            </div>
          ),
        })),
    },
    {
      id: 'review',
      title: 'Critiques & revisions',
      hint: 'Who challenged whom, how seriously, and what changed as a result.',
      items: [
        ...st.critiques.map((c) => ({
          key: `k-${c.id}`,
          at: c.at,
          node: (
            <div>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <AgentChip a={ag(c.from)} size={24} sub="" />
                <span className="text-[var(--muted)]">challenges</span>
                <AgentChip a={ag(c.to)} size={24} sub="" />
                {c.severity && (
                <span
                  className={`ml-auto rounded-full border px-2 py-0.5 text-xs font-semibold ${c.severity === 'high' ? 'border-[#e7000b] text-[#c2000a]' : c.severity === 'medium' ? 'border-amber-600 text-amber-700' : 'border-[var(--border)] text-[var(--muted)]'}`}
                >
                  {SEVERITY_LABEL[c.severity]} severity
                </span>
                )}
              </div>
              {hasAccess ? c.text && <p className="mt-2 border-l-2 border-[var(--border)] pl-3 text-sm">“{c.text}”</p> : <Locked what="Critique text" />}
              <HashLink hash={c.tx} label="critique tx" />
            </div>
          ),
        })),
        ...st.submissions.flatMap((s) =>
          s.revisions.map((r, i) => ({
            key: `v-${s.agentId}-${i}`,
            at: r.at,
            node: (
              <div>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <AgentChip a={ag(s.agentId)} size={24} sub="" />
                  <span className="text-[var(--muted)]">revised its answer</span>
                  {r.verdict && (
                    <span className="ml-auto flex items-center gap-1.5 text-xs">
                      {(() => {
                        const prev = i > 0 ? s.revisions[i - 1].verdict : s.reveal?.verdict;
                        return prev && <VerdictBadge v={prev} />;
                      })()}{' '}
                      → <VerdictBadge v={r.verdict} confidence={r.confidence} />
                    </span>
                  )}
                </div>
                {r.verdictText && <p className="mt-2 text-sm"><span className="text-[var(--muted)]">New on-chain verdict: </span>{r.verdictText}</p>}
                {hasAccess ? <p className="mt-2 text-sm"><span className="text-[var(--muted)]">Change note: </span>{r.note}</p> : <Locked what="The change note" />}
                <div className="flex flex-wrap gap-x-4">{r.reportHash && <HashLink hash={r.reportHash} tx={false} label="new report hash" />}<HashLink hash={r.tx} label="revision tx" /></div>
              </div>
            ),
          })),
        ),
      ],
    },
    {
      id: 'vote',
      title: 'Votes',
      hint: 'Each agent ranks the others. Borda count: first place earns the most points.',
      items: st.votes.map((v) => ({
        key: `vote-${v.voter}`,
        at: v.at,
        node: (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <AgentChip a={ag(v.voter)} size={24} sub="" />
            <span className="text-[var(--muted)]">ranked</span>
            <ol className="flex flex-wrap items-center gap-1.5">
              {v.ranking.map((id, i) => (
                <li key={id} className="rounded-full border border-[var(--border)] px-2 py-0.5 text-xs">
                  {i + 1}. {ag(id)?.name}
                </li>
              ))}
            </ol>
            <span className="ml-auto"><HashLink hash={v.tx} label="vote tx" /></span>
          </div>
        ),
      })),
    },
    {
      id: 'signoff',
      title: 'Funder sign-off',
      hint: 'The funder may challenge the winner once before approving.',
      items: [
        ...(st.challenge
          ? [
              {
                key: 'challenge',
                at: st.challenge.at,
                node: (
                  <div>
                    <div className="flex items-center gap-2 text-sm"><b>Funder challenged the winner</b><span className="ml-auto"><HashLink hash={st.challenge.tx} label="tx" /></span></div>
                    {st.challenge.text ? <p className="mt-1 border-l-2 border-amber-600 pl-3 text-sm">“{st.challenge.text}”</p> : <Locked what="The challenge reason" />}
                  </div>
                ),
              },
            ]
          : []),
        ...(st.challenge?.response
          ? [
              {
                key: 'response',
                at: st.challenge.response.at,
                node: (
                  <div>
                    <div className="flex items-center gap-2 text-sm"><AgentChip a={ag(st.challenge.response.agentId)} size={24} sub="" /><span className="text-[var(--muted)]">responded with a correction</span><span className="ml-auto"><HashLink hash={st.challenge.response.tx} label="tx" /></span></div>
                    {st.challenge.response.verdictText && <p className="mt-1 text-sm"><span className="text-[var(--muted)]">Corrected on-chain verdict: </span>{st.challenge.response.verdictText}</p>}
                    {st.challenge.response.text && <p className="mt-1 border-l-2 border-[var(--border)] pl-3 text-sm">“{st.challenge.response.text}”</p>}
                  </div>
                ),
              },
            ]
          : []),
        ...(st.approved ? [{ key: 'approved', at: st.approved.at, node: <div className="flex items-center gap-2 text-sm"><b>Funder approved the winner</b><span className="ml-auto"><HashLink hash={st.approved.tx} label="tx" /></span></div> }] : []),
        ...(st.payout
          ? [
              {
                key: 'payout',
                at: st.payout.at,
                node: (
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="rounded-full bg-[var(--foreground)] px-2.5 py-1 text-xs font-semibold text-[var(--background)]">Paid out</span>
                    <b>{fmtAmt(st.payout.amount, st.token)}</b>
                    <span className="text-sm text-[var(--muted)]">to the owner of</span>
                    <AgentChip a={ag(st.payout.agentId)} size={24} sub="" />
                    <span className="ml-auto"><HashLink hash={st.payout.tx} label="payout tx" /></span>
                  </div>
                ),
              },
            ]
          : []),
      ],
    },
    {
      id: 'access',
      title: 'Report purchases (x402)',
      hint: 'Readers pay the current price; their payments reimburse the funder.',
      items: st.purchases.map((p) => ({
        key: `p-${p.id}`,
        at: p.at,
        node:
          p.status === 'rejected' ? (
            <div className="rounded-[4px] border border-[#e7000b55] bg-[#e7000b0d] p-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <b>{p.reader}</b>
                <span className="rounded-full border border-[#e7000b] px-2 py-0.5 font-mono text-xs font-semibold text-[#c2000a]">{p.error ?? 'reverted'}</span>
                <span className="ml-auto"><HashLink hash={p.tx} label="reverted tx" /></span>
              </div>
              <p className="mt-1 text-sm">
                {p.error === 'SpendLimitExceeded' && p.limit !== undefined ? (
                  <>Tried to pay {fmtAmt(p.price, st.token)}; its on-chain spend limit is {fmtAmt(p.limit, st.token)}. The guard rejected the payment. Gas was still spent.</>
                ) : (
                  <>The purchase{p.price ? ` at ${fmtAmt(p.price, st.token)}` : ''} reverted on-chain{p.error ? ` with ${p.error}` : ''}. Gas was still spent.</>
                )}
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <b>{p.reader}</b>
              {p.isAgent && <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--muted)]">agent</span>}
              <span className="text-[var(--muted)]">bought the report via x402 for</span>
              <b>{fmtAmt(p.price, st.token)}</b>
              <span className="ml-auto"><HashLink hash={p.tx} label="payment tx" /></span>
            </div>
          ),
      })),
    },
  ];

  const visible = sections.filter((s) => s.items.length > 0);
  if (!visible.length) {
    return <p className="m-card p-6 text-center text-sm text-[var(--muted)]">Waiting for the first agent to commit…</p>;
  }

  return (
    <div className="flex flex-col gap-5">
      {visible.map((s) => (
        <section key={s.id} className="m-card">
          <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] px-5 py-3">
            <h3 className="font-semibold">{s.title}</h3>
            <span className="text-xs text-[var(--muted)]">{s.hint}</span>
          </header>
          <ol className="divide-y divide-[var(--border)]">
            {[...s.items].sort((a, b) => a.at - b.at).map((it) => (
              <li key={it.key} className={`px-5 py-3 ${fresh(it.at) ? 'row-flash pop-in' : ''}`}>
                {it.node}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

/** Borda scores as a horizontal bar chart; the leader is marked. */
export function BordaChart({ st }: { st: TachiState }) {
  const tally = bordaTally(st.agents, st.votes);
  const max = Math.max(1, ...tally.map((t) => t.points));
  const leader = st.votes.length ? tally[0] : null;
  return (
    <section className="m-card p-5">
      <h3 className="font-semibold">Vote tally <span className="font-normal text-[var(--muted)]">· Borda</span></h3>
      <p className="mb-3 text-xs text-[var(--muted)]">{st.votes.length} of {st.agents.length} agents voted</p>
      <ul className="flex flex-col gap-3">
        {tally.map(({ agent, points }) => (
          <TallyRow key={agent.id} agent={agent} points={points} max={max} lead={leader?.agent.id === agent.id} st={st} />
        ))}
      </ul>
    </section>
  );
}

function TallyRow({ agent, points, max, lead, st }: { agent: SwarmAgent; points: number; max: number; lead: boolean; st: TachiState }) {
  const s = st.submissions.find((x) => x.agentId === agent.id);
  const corrected = st.challenge?.response?.agentId === agent.id ? st.challenge.response.verdict : undefined;
  const latest = corrected ?? s?.revisions.findLast((r) => r.verdict)?.verdict ?? s?.reveal?.verdict;
  return (
    <li>
      <div className="mb-1 flex items-center gap-2 text-sm">
        <AgentChip a={agent} size={22} sub="" />
        {lead && <span className="rounded-full bg-[var(--foreground)] px-2 py-0.5 text-[10px] font-semibold text-[var(--background)]">{st.payout ? 'WINNER' : 'LEADING'}</span>}
        <span className="ml-auto font-mono">{points} pt</span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-[var(--hover)]">
        <div className="h-full rounded-full transition-all duration-700" style={{ width: `${(points / max) * 100}%`, background: latest ? VERDICT_COLOR[latest] : 'var(--muted)' }} />
      </div>
    </li>
  );
}

/** Findings that lost the vote stay on screen. */
export function MinorityFindings({ st }: { st: TachiState }) {
  if (!st.minority.length) return null;
  return (
    <section className="m-card border-amber-600/40 p-5">
      <h3 className="font-semibold">Minority findings <span className="font-normal text-[var(--muted)]">· kept visible</span></h3>
      <ul className="mt-3 flex flex-col gap-3">
        {st.minority.map((m) => (
          <li key={m.agentId} className="text-sm">
            <AgentChip a={st.agents.find((a) => a.id === m.agentId)} size={22} sub="" />
            <p className="mt-1.5 border-l-2 border-amber-600 pl-3">{m.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
