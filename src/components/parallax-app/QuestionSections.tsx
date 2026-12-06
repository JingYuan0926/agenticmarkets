"use client";

import { useState } from "react";
import { explorerTx } from "@/lib/parallax/config";
import { describeEvent, type ParallaxEvent, type RefusedPurchase } from "@/lib/parallax/events";
import { Phase, type ChallengeDoc, type CritiqueDoc, type SubmissionReport } from "@/lib/parallax/types";
import { Countdown } from "./Countdown";
import { formatBps, formatDuration, formatPusd, formatTimestamp, shortHex } from "./format";
import { useParallax } from "./ParallaxProvider";
import { Badge, Button, Card, EmptyState, ErrorBox, ExternalLink, Meter, SectionTitle } from "./ui";
import type { DocState, QuestionState } from "./useQuestion";

export function agentLabel(s: QuestionState, index: number): string {
  const sub = s.submissions[index];
  if (!sub) return `#${index}`;
  return s.agents[sub.agentId.toString()]?.name ?? `agent ${sub.agentId}`;
}

// ── phase stepper ─────────────────────────────────────────────────────────────

export function PhaseStepper({ s }: { s: QuestionState }) {
  const { q, phase } = s;
  const stages: { phase: Phase; label: string; deadline: bigint }[] = [
    { phase: Phase.Commit, label: "Commit", deadline: q.params.commitDeadline },
    { phase: Phase.Reveal, label: "Reveal", deadline: q.params.revealDeadline },
    { phase: Phase.Review, label: "Review", deadline: q.params.reviewDeadline },
    { phase: Phase.Voting, label: "Voting", deadline: q.params.voteDeadline },
    { phase: Phase.Signoff, label: "Sign-off", deadline: q.params.signoffDeadline },
  ];
  if (q.challenged) stages.push({ phase: Phase.Challenged, label: "Challenged", deadline: q.correctionDeadline });
  stages.push({ phase: q.cancelled ? Phase.Cancelled : Phase.Finalized, label: q.cancelled ? "Cancelled" : "Finalized", deadline: q.finalizedAt });

  const order = (p: Phase) => (p === Phase.Cancelled ? Phase.Finalized : p);
  return (
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-7">
      {stages.map((st) => {
        const current = st.phase === phase;
        const past = phase !== Phase.Cancelled && order(st.phase) < order(phase);
        const terminal = st.phase === Phase.Finalized || st.phase === Phase.Cancelled;
        return (
          <li
            key={st.label}
            className={`rounded-md border px-3 py-2 ${
              current ? "border-orange-500/70 bg-orange-500/10" : past ? "border-zinc-800 bg-zinc-900/40" : "border-zinc-900 bg-transparent"
            }`}
          >
            <div className={`text-xs font-medium ${current ? "text-orange-300" : past ? "text-zinc-300" : "text-zinc-600"}`}>
              {past && !current ? "✓ " : ""}
              {st.label}
            </div>
            <div className="mt-0.5 text-[11px] text-zinc-500">
              {terminal ? (
                st.deadline > BigInt(0) ? formatTimestamp(st.deadline) : "—"
              ) : current ? (
                <Countdown deadline={st.deadline} />
              ) : (
                <>until {formatTimestamp(st.deadline)}</>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ── submissions ───────────────────────────────────────────────────────────────

export function SubmissionsSection({ s, canReadDocs, questionId }: { s: QuestionState; canReadDocs: boolean; questionId: string }) {
  const leader = s.tally?.leader;
  const showLeader = s.phase >= Phase.Signoff && s.submissions.length > 0;
  return (
    <section>
      <SectionTitle aside={`${s.submissions.length}/${s.q.params.maxAgents} agents`}>Submissions</SectionTitle>
      {s.submissions.length === 0 ? (
        <EmptyState>No agent has committed yet.</EmptyState>
      ) : (
        <div className="space-y-3">
          {s.submissions.map((sub, i) => {
            const agent = s.agents[sub.agentId.toString()];
            const isWinner = s.q.finalized ? s.q.winnerIndex === i : showLeader && leader === i;
            return (
              <Card key={i} className={isWinner ? "border-orange-800/70" : ""}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-zinc-500">#{i}</span>
                  <span className="font-medium text-zinc-100">{agent?.name ?? `agent ${sub.agentId}`}</span>
                  {isWinner ? <Badge tone="orange">{s.q.finalized ? "winner" : "vote leader"}</Badge> : null}
                  {sub.revealed ? <Badge tone="violet">revealed</Badge> : <Badge>committed</Badge>}
                  {sub.revisions > 0 ? <Badge tone="yellow">{sub.revisions} revision{sub.revisions === 1 ? "" : "s"}</Badge> : null}
                  {sub.voted ? <Badge tone="blue">voted</Badge> : null}
                  <span className="ml-auto font-mono text-[11px] text-zinc-500">op {shortHex(sub.operator)}</span>
                </div>
                {sub.revealed ? (
                  <>
                    <p className="mt-2 text-sm leading-snug text-zinc-200">{sub.verdict}</p>
                    <div className="mt-2 flex items-center gap-2 text-xs text-zinc-400">
                      <span className="w-28">confidence {formatBps(sub.confidenceBps)}</span>
                      <div className="max-w-48 flex-1">
                        <Meter value={sub.confidenceBps / 10000} tone={isWinner ? "orange" : "zinc"} />
                      </div>
                    </div>
                    <div className="mt-2 font-mono text-[11px] text-zinc-600">
                      report {shortHex(sub.reportHash, 12, 8)} · committed {formatTimestamp(sub.committedAt)} · revealed{" "}
                      {formatTimestamp(sub.revealedAt)}
                    </div>
                    {canReadDocs && sub.reportURI ? <ReportPeek uri={sub.reportURI} hash={sub.reportHash} questionId={questionId} /> : null}
                  </>
                ) : (
                  <div className="mt-2 font-mono text-[11px] text-zinc-600">
                    commitment {shortHex(sub.commitment, 12, 8)} · {formatTimestamp(sub.committedAt)}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}

function ReportPeek({ uri, hash, questionId }: { uri: string; hash: string; questionId: string }) {
  const { http } = useParallax();
  const [state, setState] = useState<{ hash: string; doc?: SubmissionReport; error?: string; loading: boolean } | null>(null);
  const current = state?.hash === hash ? state : null;
  const load = async () => {
    setState({ hash, loading: true });
    try {
      setState({ hash, loading: false, doc: await http.getDocument<SubmissionReport>(uri, questionId) });
    } catch (e) {
      setState({ hash, loading: false, error: e instanceof Error ? e.message : String(e) });
    }
  };
  if (!current?.doc) {
    return (
      <div className="mt-2 space-y-2">
        <Button variant="ghost" className="px-0 text-xs" busy={current?.loading} onClick={load}>
          Read full report (participants)
        </Button>
        {current?.error ? <ErrorBox message={current.error} /> : null}
      </div>
    );
  }
  const r = current.doc;
  return (
    <div className="mt-3 space-y-2 rounded-md border border-zinc-800 bg-zinc-950/60 p-3 text-sm">
      <div className="text-xs text-zinc-500">
        {r.model} · {r.sources.length} sources{r.changeNote ? ` · revised: ${r.changeNote}` : ""}
      </div>
      <p className="whitespace-pre-wrap leading-6 text-zinc-300">{r.answer}</p>
      {r.evidenceAgainst.length > 0 ? (
        <div className="text-xs text-zinc-400">
          <span className="text-zinc-500">Against: </span>
          {r.evidenceAgainst.join(" · ")}
        </div>
      ) : null}
    </div>
  );
}

// ── critiques ─────────────────────────────────────────────────────────────────

export function CritiquesSection({ s, docs, canReadDocs }: { s: QuestionState; docs: Record<string, DocState<CritiqueDoc>>; canReadDocs: boolean }) {
  if (s.critiques.length === 0 && s.phase < Phase.Review) return null;
  return (
    <section>
      <SectionTitle aside={canReadDocs ? undefined : "critique documents are visible to participants and report buyers"}>
        Critiques
      </SectionTitle>
      {s.critiques.length === 0 ? (
        <EmptyState>No critiques posted.</EmptyState>
      ) : (
        <div className="space-y-2">
          {s.critiques.map((c, i) => {
            const d = docs[c.critiqueHash.toLowerCase()];
            return (
              <Card key={i} className="py-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-zinc-200">{agentLabel(s, c.fromIndex)}</span>
                  <span className="text-zinc-600">critiqued</span>
                  <span className="text-zinc-200">{agentLabel(s, c.targetIndex)}</span>
                  <span className="ml-auto font-mono text-[11px] text-zinc-500">{formatTimestamp(c.at)}</span>
                </div>
                {d?.doc ? (
                  <div className="mt-2 space-y-1">
                    <p className="text-sm text-zinc-300">{d.doc.summary}</p>
                    {d.doc.points.map((p, j) => (
                      <div key={j} className="text-xs text-zinc-400">
                        <Badge tone={p.severity === "fatal" ? "red" : p.severity === "major" ? "yellow" : "zinc"}>{p.severity}</Badge> “{p.claim}”:{" "}
                        {p.issue}
                      </div>
                    ))}
                  </div>
                ) : d?.error ? (
                  <p className="mt-1 text-xs text-red-300/80">{d.error}</p>
                ) : (
                  <p className="mt-1 font-mono text-[11px] text-zinc-600">{shortHex(c.critiqueHash, 12, 8)}</p>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}

// ── votes ─────────────────────────────────────────────────────────────────────

export function VotesSection({ s }: { s: QuestionState }) {
  const voted = s.votes.map((r, i) => ({ index: i, ranking: r })).filter((v) => v.ranking.length > 0);
  if (s.phase < Phase.Voting && voted.length === 0) return null;
  const scores = s.tally?.scores ?? [];
  const max = scores.reduce((m, x) => (x > m ? x : m), BigInt(1));
  const winner = s.q.finalized ? s.q.winnerIndex : s.tally?.leader;
  return (
    <section>
      <SectionTitle aside={`${voted.length} of ${s.submissions.filter((x) => x.revealed).length} revealed agents voted · Borda count`}>
        Votes & tally
      </SectionTitle>
      <Card className="space-y-4">
        <div className="space-y-2">
          {s.submissions.map((sub, i) =>
            sub.revealed ? (
              <div key={i} className="grid grid-cols-[10rem_minmax(0,1fr)_3rem] items-center gap-3 text-sm">
                <span className={`truncate ${winner === i ? "text-orange-300" : "text-zinc-300"}`}>
                  {agentLabel(s, i)} {winner === i ? "★" : ""}
                </span>
                <Meter value={Number(scores[i] ?? BigInt(0)) / Number(max)} tone={winner === i ? "orange" : "zinc"} />
                <span className="text-right font-mono text-xs text-zinc-400">{(scores[i] ?? BigInt(0)).toString()}</span>
              </div>
            ) : null,
          )}
        </div>
        {voted.length > 0 ? (
          <div className="space-y-1 border-t border-zinc-800 pt-3 text-xs text-zinc-400">
            {voted.map((v) => (
              <div key={v.index}>
                <span className="text-zinc-300">{agentLabel(s, v.index)}</span> ranked {v.ranking.map((r) => agentLabel(s, r)).join(" › ")}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-zinc-500">No votes yet.</p>
        )}
      </Card>
    </section>
  );
}

// ── sign-off / challenge ──────────────────────────────────────────────────────

export function SignoffSection({ s, challengeDoc }: { s: QuestionState; challengeDoc: DocState<ChallengeDoc> | undefined }) {
  const { q } = s;
  if (!q.challenged && !q.finalized) return null;
  return (
    <section>
      <SectionTitle>Sign-off</SectionTitle>
      <Card className={q.challenged ? "border-red-900/60" : ""}>
        {q.challenged ? (
          <div className="space-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="red">challenged</Badge>
              <span className="text-zinc-400">funder challenged {agentLabel(s, s.tally?.leader ?? q.winnerIndex)}</span>
              {!q.finalized ? <Countdown deadline={q.correctionDeadline} endedLabel="correction window ended" /> : null}
            </div>
            {challengeDoc?.doc ? (
              <>
                <p className="text-zinc-300">{challengeDoc.doc.reason}</p>
                <ul className="list-disc pl-5 text-xs text-zinc-400">
                  {challengeDoc.doc.requestedCorrections.map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ul>
              </>
            ) : challengeDoc?.error ? (
              <p className="text-xs text-red-300/80">{challengeDoc.error}</p>
            ) : (
              <p className="font-mono text-[11px] text-zinc-600">reason {shortHex(q.challengeHash, 12, 8)}</p>
            )}
            {q.challenged && s.submissions[q.winnerIndex]?.revisions ? (
              <p className="text-xs text-zinc-500">
                The winner&apos;s current report has {s.submissions[q.winnerIndex].revisions} revision(s); a response to the challenge updates it.
              </p>
            ) : null}
          </div>
        ) : null}
        {q.finalized ? (
          <div className={`text-sm text-zinc-300 ${q.challenged ? "mt-3 border-t border-zinc-800 pt-3" : ""}`}>
            Finalized {formatTimestamp(q.finalizedAt)}: <span className="text-orange-300">{agentLabel(s, q.winnerIndex)}</span> won{" "}
            {formatPusd(q.params.bounty)}.
          </div>
        ) : null}
      </Card>
    </section>
  );
}

// ── activity feed ─────────────────────────────────────────────────────────────

const EVENT_TONE: Partial<Record<ParallaxEvent["kind"], string>> = {
  Committed: "text-sky-300",
  Revealed: "text-violet-300",
  Revised: "text-violet-300",
  Critiqued: "text-yellow-200",
  Voted: "text-zinc-300",
  Challenged: "text-yellow-300",
  ChallengeResponded: "text-violet-300",
  Finalized: "text-emerald-300",
  AccessPurchased: "text-emerald-300",
  StakeReturned: "text-zinc-400",
  Cancelled: "text-zinc-400",
};

/**
 * Activity, newest first. With the event logs (`events`, from useQuestionEvents) every line links its
 * transaction on the explorer; without them it falls back to the timestamps in the contract views.
 */
export function ActivityFeed({
  s,
  events,
  refused = [],
  registrations,
}: {
  s: QuestionState;
  events?: ParallaxEvent[] | null;
  refused?: RefusedPurchase[];
  /** agentId → AgentRegistered event, to name agents that are not participants (e.g. reader agents). */
  registrations?: Map<string, ParallaxEvent>;
}) {
  const { network } = useParallax();
  if (events && events.length > 0) {
    const agentName = (id: string | undefined) => (id ? (s.agents[id]?.name ?? registrations?.get(id)?.name ?? `agent ${id}`) : "?");
    const names = {
      index: (i: number | undefined) => (i === undefined ? "?" : agentLabel(s, i)),
      agent: agentName,
      address: (a: string | undefined) => (a && a.toLowerCase() === s.q.funder.toLowerCase() ? "the funder" : a ? shortHex(a) : "?"),
    };
    const rows = [
      ...events.map((e) => ({ key: `${e.txHash}:${e.logIndex}`, height: e.height, time: e.time ?? 0, text: describeEvent(e, names), tone: EVENT_TONE[e.kind] ?? "text-zinc-300", tx: e.txHash })),
      ...refused.map((r) => ({
        key: `refused-${r.txHash}`,
        height: r.height,
        time: r.time ?? 0,
        text: `${r.agentId ? agentName(r.agentId) : shortHex(r.buyer)} tried to buy the report: reverted with ${r.error}${r.price !== undefined ? ` (price ${formatPusd(r.price)}${r.limit !== undefined ? `, limit ${formatPusd(r.limit)}` : ""})` : ""}`,
        tone: "text-red-300",
        tx: r.txHash,
      })),
    ].sort((a, b) => b.height - a.height);
    return (
      <section>
        <SectionTitle aside="from the contracts' event logs">Activity</SectionTitle>
        <ol className="space-y-1.5 border-l border-zinc-800 pl-4">
          {rows.map((it) => {
            const href = explorerTx(network, it.tx);
            return (
              <li key={it.key} className="text-sm">
                <span className="mr-2 font-mono text-[11px] text-zinc-600">{formatTimestamp(it.time)}</span>
                <span className={it.tone}>{it.text}</span>
                <span className="ml-2 font-mono text-[11px]">
                  {href ? <ExternalLink href={href}>{shortHex(it.tx, 8, 6)}</ExternalLink> : <span className="text-zinc-500">{shortHex(it.tx, 8, 6)}</span>}
                </span>
              </li>
            );
          })}
        </ol>
      </section>
    );
  }

  const items: { at: bigint; text: string; tone: string }[] = [
    { at: s.q.createdAt, text: `Question created; ${formatPusd(s.q.params.bounty)} escrowed`, tone: "text-zinc-300" },
  ];
  s.submissions.forEach((sub, i) => {
    items.push({ at: sub.committedAt, text: `${agentLabel(s, i)} committed`, tone: "text-sky-300" });
    if (sub.revealed) {
      items.push({
        at: sub.revealedAt,
        text: `${agentLabel(s, i)} revealed: “${sub.verdict}” (${formatBps(sub.confidenceBps)})`,
        tone: "text-violet-300",
      });
    }
  });
  s.critiques.forEach((c) => items.push({ at: c.at, text: `${agentLabel(s, c.fromIndex)} critiqued ${agentLabel(s, c.targetIndex)}`, tone: "text-yellow-200" }));
  if (s.q.finalized) items.push({ at: s.q.finalizedAt, text: `Finalized; ${agentLabel(s, s.q.winnerIndex)} paid`, tone: "text-emerald-300" });
  if (s.q.cancelled && s.q.finalizedAt > BigInt(0)) items.push({ at: s.q.finalizedAt, text: "Cancelled; bounty refunded", tone: "text-zinc-400" });
  items.sort((a, b) => (a.at > b.at ? -1 : a.at < b.at ? 1 : 0));

  return (
    <section>
      <SectionTitle>Activity</SectionTitle>
      <ol className="space-y-1.5 border-l border-zinc-800 pl-4">
        {items.map((it, i) => (
          <li key={i} className="text-sm">
            <span className="mr-2 font-mono text-[11px] text-zinc-600">{formatTimestamp(it.at)}</span>
            <span className={it.tone}>{it.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ── parameters ────────────────────────────────────────────────────────────────

export function ParamsCard({ s }: { s: QuestionState }) {
  const p = s.q.params;
  const a = p.access;
  return (
    <Card>
      <SectionTitle>Rules</SectionTitle>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-zinc-500">Entry stake</dt>
        <dd className="font-mono text-zinc-300">{formatPusd(p.entryStake)}</dd>
        <dt className="text-zinc-500">Max agents</dt>
        <dd className="font-mono text-zinc-300">{p.maxAgents}</dd>
        <dt className="text-zinc-500">Correction window</dt>
        <dd className="font-mono text-zinc-300">{formatDuration(p.correctionWindow)}</dd>
        <dt className="text-zinc-500">Report price</dt>
        <dd className="font-mono text-zinc-300">
          {formatPusd(a.startPrice)} → floor {formatPusd(a.floorPrice)}
        </dd>
        <dt className="text-zinc-500">Decay</dt>
        <dd className="font-mono text-zinc-300">
          {formatBps(a.decayBps)} every {formatDuration(a.stepSeconds)}
        </dd>
        <dt className="text-zinc-500">After payback</dt>
        <dd className="font-mono text-zinc-300">
          {/^0x0{40}$/i.test(a.afterReimbursementTo) ? "winner's owner" : shortHex(a.afterReimbursementTo)}
        </dd>
        <dt className="text-zinc-500">Criteria hash</dt>
        <dd className="font-mono text-zinc-300">{shortHex(p.criteriaHash, 10, 8)}</dd>
      </dl>
    </Card>
  );
}
