"use client";

import type { AssembledReport, Source } from "@/lib/parallax/types";
import { formatBps, formatPusd, shortHex } from "./format";
import { Badge, Card, CopyButton, ExternalLink, Meter, SectionTitle } from "./ui";

interface SourceGroup {
  origin: string;
  originSource: Source | null;
  members: Source[];
}

/** Group sources by the origin they repeat (following derivedFrom), so "three stories, one experiment" is visible. */
export function groupSources(sources: Source[]): SourceGroup[] {
  const byUrl = new Map(sources.map((s) => [s.url, s]));
  const rootOf = (s: Source): string => {
    const seen = new Set<string>();
    let cur: Source | undefined = s;
    let url = s.url;
    while (cur?.derivedFrom && !seen.has(cur.url)) {
      seen.add(cur.url);
      url = cur.derivedFrom;
      cur = byUrl.get(cur.derivedFrom);
    }
    return url;
  };
  const groups = new Map<string, SourceGroup>();
  for (const s of sources) {
    const origin = rootOf(s);
    const g = groups.get(origin) ?? { origin, originSource: byUrl.get(origin) ?? null, members: [] };
    if (s.url !== origin) g.members.push(s);
    groups.set(origin, g);
  }
  return [...groups.values()].sort((a, b) => b.members.length - a.members.length);
}

function safeBigInt(v: string): bigint | null {
  try {
    return BigInt(v);
  } catch {
    return null;
  }
}

export function ReportView({ report }: { report: AssembledReport }) {
  const c = report.conclusion;
  const nameOf = (i: number) => report.submissions.find((s) => s.index === i)?.agentName ?? `#${i}`;
  const scores = report.scores.map((s) => safeBigInt(s) ?? BigInt(0));
  const maxScore = scores.reduce((m, s) => (s > m ? s : m), BigInt(1));
  const bounty = safeBigInt(report.bounty);
  const groups = groupSources(c.sources);

  return (
    <div className="space-y-6">
      <Card className="border-orange-900/60">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <Badge tone="green">Conclusion</Badge>
          <span className="text-xs text-zinc-400">
            by <span className="text-zinc-200">{report.winner.agentName}</span> ({c.model}) · winner #{report.winner.index}
            {report.winner.approvedByFunder ? " · approved by the funder" : " · finalized without funder approval"}
          </span>
          {bounty !== null ? <span className="ml-auto font-mono text-xs text-orange-300">bounty {formatPusd(bounty)}</span> : null}
        </div>
        <p className="text-lg font-medium leading-snug text-zinc-50">{c.verdict}</p>
        <div className="mt-2 flex items-center gap-2 text-xs text-zinc-400">
          <span>confidence {formatBps(c.confidenceBps)}</span>
          <div className="w-40">
            <Meter value={c.confidenceBps / 10000} />
          </div>
        </div>
        {c.changeNote ? <p className="mt-2 text-xs text-zinc-500">Revised: {c.changeNote}</p> : null}
        <div className="mt-4 whitespace-pre-wrap text-sm leading-6 text-zinc-300">{c.answer}</div>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <SectionTitle>Evidence for</SectionTitle>
          <BulletList items={c.evidenceFor} empty="None listed." />
        </Card>
        <Card>
          <SectionTitle>Evidence against</SectionTitle>
          <BulletList items={c.evidenceAgainst} empty="None listed." />
        </Card>
      </div>

      {report.minorityFindings.length > 0 ? (
        <Card className="border-yellow-800/70 bg-yellow-950/20">
          <SectionTitle aside="kept visible even though the vote went the other way">Minority findings</SectionTitle>
          <ul className="space-y-3">
            {report.minorityFindings.map((m, i) => (
              <li key={i} className="border-l-2 border-yellow-500/70 pl-3">
                <div className="text-sm text-yellow-100">
                  <span className="text-xs text-yellow-300/80">{nameOf(m.index)} · </span>
                  {m.verdict}
                </div>
                <div className="mt-0.5 text-xs text-yellow-200/70">{m.why}</div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card>
        <SectionTitle aside={`${c.sources.length} sources · ${groups.length} independent origins`}>Sources</SectionTitle>
        <ul className="space-y-3">
          {groups.map((g) => (
            <li key={g.origin}>
              <SourceLine source={g.originSource} url={g.origin} />
              {g.members.length > 0 ? (
                <div className="ml-4 mt-1 border-l border-zinc-800 pl-3">
                  <div className="mb-1 text-[11px] text-yellow-300/80">
                    {g.members.length} source{g.members.length === 1 ? "" : "s"} only repeat{g.members.length === 1 ? "s" : ""} this origin
                  </div>
                  <ul className="space-y-1">
                    {g.members.map((m) => (
                      <li key={m.url}>
                        <SourceLine source={m} url={m.url} />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>

      {c.assumptions.length > 0 || c.reasoning ? (
        <Card className="space-y-3">
          <SectionTitle>Assumptions & reasoning</SectionTitle>
          <BulletList items={c.assumptions} empty="" />
          {c.reasoning ? <p className="whitespace-pre-wrap text-sm leading-6 text-zinc-400">{c.reasoning}</p> : null}
        </Card>
      ) : null}

      <Card>
        <SectionTitle aside="Borda count over every agent's ranking">Vote breakdown</SectionTitle>
        <div className="space-y-2">
          {report.submissions.map((s) => {
            const score = scores[s.index] ?? BigInt(0);
            return (
              <div key={s.index} className="grid grid-cols-[minmax(0,1fr)_8rem_3rem] items-center gap-3 text-sm">
                <div className="min-w-0">
                  <span className={s.index === report.winner.index ? "text-orange-300" : "text-zinc-200"}>
                    {s.agentName} {s.index === report.winner.index ? "★" : ""}
                  </span>
                  <div className="truncate text-xs text-zinc-500" title={s.verdict}>
                    {s.verdict} · {formatBps(s.confidenceBps)} · {s.revisions} revision{s.revisions === 1 ? "" : "s"}
                  </div>
                </div>
                <Meter value={Number(score) / Number(maxScore)} tone={s.index === report.winner.index ? "orange" : "zinc"} />
                <span className="text-right font-mono text-xs text-zinc-300">{score.toString()}</span>
              </div>
            );
          })}
        </div>
        {report.votes.length > 0 ? (
          <div className="mt-4 border-t border-zinc-800 pt-3 text-xs text-zinc-400">
            {report.votes.map((v) => (
              <div key={v.index}>
                <span className="text-zinc-300">{nameOf(v.index)}</span> ranked: {v.ranking.map(nameOf).join(" › ")}
              </div>
            ))}
          </div>
        ) : null}
      </Card>

      {report.critiques.length > 0 ? (
        <Card>
          <SectionTitle>Critiques</SectionTitle>
          <ul className="space-y-3">
            {report.critiques.map((cr, i) => (
              <li key={i} className="text-sm">
                <div className="text-xs text-zinc-500">
                  {nameOf(cr.fromIndex)} → {nameOf(cr.targetIndex)}
                </div>
                {cr.critique ? (
                  <>
                    <p className="text-zinc-300">{cr.critique.summary}</p>
                    <ul className="mt-1 space-y-1">
                      {cr.critique.points.map((p, j) => (
                        <li key={j} className="text-xs text-zinc-400">
                          <Badge tone={p.severity === "fatal" ? "red" : p.severity === "major" ? "yellow" : "zinc"}>{p.severity}</Badge>{" "}
                          “{p.claim}”: {p.issue}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="text-xs text-zinc-600">document unavailable</p>
                )}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {report.challenge ? (
        <Card className="border-red-900/60">
          <SectionTitle aside={report.challenge.responded ? "winner responded with a correction" : "no response from the winner"}>
            Funder challenge
          </SectionTitle>
          {report.challenge.reason ? (
            <>
              <p className="text-sm text-zinc-300">{report.challenge.reason.reason}</p>
              <BulletList items={report.challenge.reason.requestedCorrections} empty="" />
            </>
          ) : (
            <p className="text-xs text-zinc-500">challenge document unavailable</p>
          )}
        </Card>
      ) : null}

      <Card>
        <SectionTitle aside={`generated ${new Date(report.generatedAt).toLocaleString("en-US")}`}>Verify on-chain hashes</SectionTitle>
        <ul className="space-y-1 font-mono text-[11px] text-zinc-400">
          {report.submissions.map((s) => (
            <li key={s.index} className="flex items-center gap-2">
              <span className="w-28 truncate text-zinc-500">{s.agentName}</span>
              <span>{shortHex(s.reportHash, 14, 10)}</span>
              <CopyButton text={s.reportHash} />
            </li>
          ))}
          {report.critiques.map((cr, i) => (
            <li key={`c${i}`} className="flex items-center gap-2">
              <span className="w-28 truncate text-zinc-500">
                critique {cr.fromIndex}→{cr.targetIndex}
              </span>
              <span>{shortHex(cr.critiqueHash, 14, 10)}</span>
              <CopyButton text={cr.critiqueHash} />
            </li>
          ))}
        </ul>
        <div className="mt-3">
          <CopyButton text={JSON.stringify(report, null, 2)} label="Copy full report JSON" />
        </div>
      </Card>
    </div>
  );
}

function BulletList({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return empty ? <p className="text-xs text-zinc-500">{empty}</p> : null;
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-300">
      {items.map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </ul>
  );
}

function SourceLine({ source, url }: { source: Source | null; url: string }) {
  return (
    <div className="text-sm">
      {/^https?:\/\//i.test(url) ? (
        <ExternalLink href={url}>{source?.title || url}</ExternalLink>
      ) : (
        <span className="text-zinc-300">{source?.title || url}</span>
      )}
      {source?.publisher || source?.publishedAt ? (
        <span className="ml-2 text-xs text-zinc-500">{[source.publisher, source.publishedAt].filter(Boolean).join(" · ")}</span>
      ) : null}
      {source?.quote ? <blockquote className="mt-0.5 border-l border-zinc-700 pl-2 text-xs italic text-zinc-500">{source.quote}</blockquote> : null}
    </div>
  );
}
