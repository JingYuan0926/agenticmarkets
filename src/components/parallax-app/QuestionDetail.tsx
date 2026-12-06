"use client";

import Link from "next/link";
import { useState } from "react";
import { explorerAddress } from "@/lib/parallax/config";
import { PHASE_NAMES, type AssembledReport, type ChallengeDoc, type CriteriaDoc, type CritiqueDoc } from "@/lib/parallax/types";
import { Countdown } from "./Countdown";
import { formatPusd, PHASE_HINTS, phaseDeadline, shortHex, splitTags } from "./format";
import { useParallax } from "./ParallaxProvider";
import { AccessCard, ActionsCard } from "./QuestionActions";
import { NotConnected } from "./QuestionsList";
import { ActivityFeed, CritiquesSection, ParamsCard, PhaseStepper, SignoffSection, SubmissionsSection, VotesSection } from "./QuestionSections";
import { ReportView } from "./ReportView";
import { Badge, Card, EmptyState, ErrorBox, ExternalLink, PhaseBadge, SectionTitle, TagList } from "./ui";
import { useQuestionEvents } from "./useEvents";
import { useDocuments, useQuestion } from "./useQuestion";

function parseId(raw: string): bigint | null {
  return /^\d+$/.test(raw) && raw !== "0" ? BigInt(raw) : null;
}

export function QuestionDetail({ id: rawId }: { id: string }) {
  const { client, network } = useParallax();
  const id = parseId(rawId);
  const { data: s, error, loading, refresh } = useQuestion(id);
  const logs = useQuestionEvents(id === null ? null : id.toString());
  const [report, setReport] = useState<{ key: string; value: AssembledReport } | null>(null);
  const reportKey = `${network}:${rawId}`;

  const questionId = rawId;
  const canReadDocs = Boolean(s?.viewer && (s.viewer.isParticipant || s.viewer.hasAccess));

  const criteriaDocs = useDocuments<CriteriaDoc>(
    s ? [{ hash: s.q.params.criteriaHash, uri: s.q.params.criteriaURI }] : [],
    questionId,
    Boolean(s),
  );
  const critiqueDocs = useDocuments<CritiqueDoc>(
    s ? s.critiques.map((c) => ({ hash: c.critiqueHash, uri: c.critiqueURI })) : [],
    questionId,
    canReadDocs,
  );
  const challengeDocs = useDocuments<ChallengeDoc>(
    s && s.q.challenged ? [{ hash: s.q.challengeHash, uri: s.q.challengeURI }] : [],
    questionId,
    canReadDocs,
  );

  if (id === null) return <EmptyState>“{rawId}” is not a question id.</EmptyState>;
  if (!client) return <NotConnected />;
  if (loading) return <EmptyState>Reading question #{rawId} from the chain…</EmptyState>;
  if (!s) return <ErrorBox message={error ?? `Question #${rawId} not found`} />;

  const { q, phase } = s;
  const deadline = phaseDeadline(q, phase);
  const criteria = criteriaDocs[q.params.criteriaHash.toLowerCase()];
  const funderLink = explorerAddress(network, q.funder);
  const currentReport = report?.key === reportKey ? report.value : null;

  return (
    <div className="space-y-8">
      <div>
        <Link href="/parallax" className="text-xs text-zinc-500 hover:text-zinc-300">
          ← All questions
        </Link>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <PhaseBadge phase={phase} />
          {deadline > BigInt(0) ? <Countdown deadline={deadline} endedLabel={`${PHASE_NAMES[phase]} ended`} /> : null}
          <span className="text-xs text-zinc-500">{PHASE_HINTS[phase]}</span>
          <span className="ml-auto font-mono text-xs text-zinc-500">question #{q.id.toString()}</span>
        </div>
        <h1 className="mt-2 text-2xl font-semibold leading-tight tracking-tight">{q.params.question}</h1>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <span className="font-mono text-orange-300">{formatPusd(q.params.bounty)} bounty</span>
          <span className="text-zinc-400">
            funder{" "}
            {funderLink ? <ExternalLink href={funderLink}>{shortHex(q.funder)}</ExternalLink> : <span className="font-mono">{shortHex(q.funder)}</span>}
            {s.viewer?.isFunder ? " (you)" : ""}
          </span>
          {s.viewer?.isParticipant && !s.viewer.isFunder ? <Badge tone="violet">you participate</Badge> : null}
          {s.viewer?.hasAccess ? <Badge tone="green">you have access</Badge> : null}
          <TagList tags={splitTags(q.params.tags)} />
        </div>
        {error ? <p className="mt-2 text-xs text-yellow-300/80">Refresh failed, showing the last good read: {error}</p> : null}
      </div>

      <PhaseStepper s={s} />

      <div className="grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-8">
          {currentReport ? (
            <section>
              <SectionTitle>Assembled report</SectionTitle>
              <ReportView report={currentReport} />
            </section>
          ) : null}
          <SubmissionsSection s={s} canReadDocs={canReadDocs} questionId={questionId} />
          <CritiquesSection s={s} docs={critiqueDocs} canReadDocs={canReadDocs} />
          <VotesSection s={s} />
          <SignoffSection s={s} challengeDoc={challengeDocs[q.challengeHash.toLowerCase()]} />
          <ActivityFeed s={s} events={logs.events} refused={logs.refused} registrations={logs.agents} />
        </div>

        <div className="min-w-0 space-y-6">
          <ActionsCard s={s} onChanged={refresh} />
          <AccessCard s={s} report={currentReport} onReport={(r) => setReport({ key: reportKey, value: r })} onChanged={refresh} />
          <Card>
            <SectionTitle aside={criteria?.doc ? "hash verified" : undefined}>Published criteria</SectionTitle>
            {criteria?.doc ? (
              <div className="space-y-3 text-sm">
                <div>
                  <div className="mb-1 text-xs text-zinc-500">Evidence requirements</div>
                  <ul className="list-disc space-y-1 pl-5 text-zinc-300">
                    {criteria.doc.evidenceRequirements.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <div className="mb-1 text-xs text-zinc-500">Judging criteria</div>
                  <ul className="list-disc space-y-1 pl-5 text-zinc-300">
                    {criteria.doc.judgingCriteria.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : criteria?.error ? (
              <ErrorBox message={criteria.error} />
            ) : (
              <p className="text-xs text-zinc-500">Loading {shortHex(q.params.criteriaHash, 10, 8)}…</p>
            )}
          </Card>
          <ParamsCard s={s} />
        </div>
      </div>
    </div>
  );
}
