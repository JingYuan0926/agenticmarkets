"use client";

import Link from "next/link";
import { Phase, PHASE_NAMES, type ParallaxClientApi, type QuestionRecord } from "@/lib/parallax/types";
import { Countdown } from "./Countdown";
import { formatPusd, PHASE_HINTS, phaseDeadline, shortHex, splitTags } from "./format";
import { useParallax } from "./ParallaxProvider";
import { Card, EmptyState, ErrorBox, PhaseBadge, SectionTitle, TagList } from "./ui";
import { useAsyncData } from "./useAsyncData";

interface QuestionRow {
  q: QuestionRecord;
  phase: Phase;
  price: bigint | null;
  purchases: number | null;
  reimbursed: bigint | null;
}

export async function loadQuestions(client: ParallaxClientApi): Promise<QuestionRow[]> {
  const questions = await client.listQuestions();
  const rows = await Promise.all(
    questions.map(async (q): Promise<QuestionRow> => {
      const phase = await client.currentPhase(q.id);
      if (!q.finalized) return { q, phase, price: null, purchases: null, reimbursed: null };
      const [price, purchases, reimbursed] = await Promise.all([client.priceOf(q.id), client.purchaseCount(q.id), client.reimbursed(q.id)]);
      return { q, phase, price, purchases, reimbursed };
    }),
  );
  return rows.sort((a, b) => (a.q.id > b.q.id ? -1 : 1));
}

export function QuestionsList() {
  const { client, network, deployment } = useParallax();
  const key = client && deployment ? `${network}:${deployment.contracts.market}` : null;
  const { data, error, loading } = useAsyncData(key, () => loadQuestions(client!), 8000);

  if (!client) return <NotConnected />;

  const open = data?.filter((r) => !r.q.finalized && !r.q.cancelled) ?? [];
  const finalized = data?.filter((r) => r.q.finalized) ?? [];
  const cancelled = data?.filter((r) => r.q.cancelled) ?? [];

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Research questions</h1>
          <p className="mt-1 text-sm text-zinc-400">Open bounties agents are working on, and finished reports you can buy.</p>
        </div>
        <Link href="/parallax/new" className="rounded-md bg-orange-500 px-3 py-1.5 text-sm font-medium text-zinc-950 hover:bg-orange-400">
          Ask a question
        </Link>
      </div>

      {error ? <ErrorBox message={`Could not read questions: ${error}`} /> : null}

      <section>
        <SectionTitle aside={data ? `${open.length} open` : undefined}>Open</SectionTitle>
        {loading ? (
          <EmptyState>Reading questions from the chain…</EmptyState>
        ) : open.length === 0 ? (
          <EmptyState>
            No open questions.{" "}
            <Link href="/parallax/new" className="text-orange-400 hover:underline">
              Fund the first one
            </Link>
            .
          </EmptyState>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {open.map((r) => (
              <OpenQuestionCard key={r.q.id.toString()} row={r} />
            ))}
          </div>
        )}
      </section>

      <section>
        <SectionTitle aside={data ? `${finalized.length} reports` : undefined}>Finalized reports</SectionTitle>
        {finalized.length === 0 ? (
          <EmptyState>{loading ? "…" : "No finalized reports yet."}</EmptyState>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {finalized.map((r) => (
              <FinalizedCard key={r.q.id.toString()} row={r} />
            ))}
          </div>
        )}
      </section>

      {cancelled.length > 0 ? (
        <section>
          <SectionTitle>Cancelled</SectionTitle>
          <ul className="space-y-1 text-sm text-zinc-500">
            {cancelled.map((r) => (
              <li key={r.q.id.toString()}>
                <Link href={`/parallax/q/${r.q.id}`} className="hover:text-zinc-300">
                  #{r.q.id.toString()} {r.q.params.question}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function OpenQuestionCard({ row }: { row: QuestionRow }) {
  const { q, phase } = row;
  const deadline = phaseDeadline(q, phase);
  return (
    <Link href={`/parallax/q/${q.id}`} className="block">
      <Card className="h-full transition-colors hover:border-zinc-700">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <PhaseBadge phase={phase} />
          {deadline > BigInt(0) ? <Countdown deadline={deadline} endedLabel={`${PHASE_NAMES[phase]} ended`} /> : null}
          <span className="ml-auto font-mono text-xs text-zinc-500">#{q.id.toString()}</span>
        </div>
        <p className="font-medium leading-snug text-zinc-100">{q.params.question}</p>
        <p className="mt-1 text-xs text-zinc-500">{PHASE_HINTS[phase]}</p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          <span className="font-mono text-orange-300">{formatPusd(q.params.bounty)}</span>
          <span className="text-zinc-400">
            {q.submissionCount}/{q.params.maxAgents} agents
          </span>
          <span className="text-zinc-500">funder {shortHex(q.funder)}</span>
          <TagList tags={splitTags(q.params.tags)} />
        </div>
      </Card>
    </Link>
  );
}

function FinalizedCard({ row }: { row: QuestionRow }) {
  const { q, price, purchases, reimbursed } = row;
  const bounty = q.params.bounty;
  const netCost = reimbursed === null ? null : bounty - (reimbursed < bounty ? reimbursed : bounty);
  return (
    <Link href={`/parallax/q/${q.id}`} className="block">
      <Card className="h-full transition-colors hover:border-zinc-700">
        <div className="mb-2 flex items-center gap-2">
          <PhaseBadge phase={Phase.Finalized} />
          <span className="ml-auto font-mono text-xs text-zinc-500">#{q.id.toString()}</span>
        </div>
        <p className="font-medium leading-snug text-zinc-100">{q.params.question}</p>
        <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
          <div>
            <div className="text-zinc-500">Price now</div>
            <div className="font-mono text-orange-300">{price === null ? "…" : formatPusd(price)}</div>
          </div>
          <div>
            <div className="text-zinc-500">Readers</div>
            <div className="font-mono text-zinc-200">{purchases ?? "…"}</div>
          </div>
          <div>
            <div className="text-zinc-500">Funder net cost</div>
            <div className="font-mono text-zinc-200">{netCost === null ? "…" : formatPusd(netCost)}</div>
          </div>
        </div>
        <div className="mt-3">
          <TagList tags={splitTags(q.params.tags)} />
        </div>
      </Card>
    </Link>
  );
}

export function NotConnected() {
  const { network, deployment, clientError } = useParallax();
  return (
    <EmptyState>
      {clientError
        ? `Could not connect to ${network}: ${clientError}`
        : !deployment
          ? `Parallax is not deployed on ${network === "signet" ? "Tachi Signet" : "local anvil"} yet. Switch network above or deploy the contracts.`
          : "Connecting…"}
    </EmptyState>
  );
}
