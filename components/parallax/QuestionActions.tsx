"use client";

import { useState } from "react";
import type { Hex } from "viem";
import { Phase, type AssembledReport, type ChallengeDoc, type X402PaymentResponse, type X402Requirement } from "@/lib/parallax/types";
import { formatDuration, formatPusd, splitLines } from "./format";
import { useChainNow, useParallax } from "./ParallaxProvider";
import { PriceChart, ScheduleTable } from "./PriceSchedule";
import { buildSchedule, scheduleFromPrices, stepsToFloor } from "./pricing";
import { agentLabel } from "./QuestionSections";
import { TxSteps, useTxFlow } from "./TxFlow";
import { Button, Card, ErrorBox, Field, inputClass, Meter, Notice, SectionTitle } from "./ui";
import { useAsyncData } from "./useAsyncData";
import type { QuestionState } from "./useQuestion";

// ── funder + anyone actions ───────────────────────────────────────────────────

export function ActionsCard({ s, onChanged }: { s: QuestionState; onChanged: () => void }) {
  const { client, signer, http } = useParallax();
  const now = useChainNow();
  const flow = useTxFlow();
  const [showChallenge, setShowChallenge] = useState(false);
  const [reason, setReason] = useState("");
  const [corrections, setCorrections] = useState("");
  const { q, phase } = s;
  const id = q.id;
  const isFunder = s.viewer?.isFunder ?? false;

  const finalizeAt = q.challenged ? q.correctionDeadline : q.params.signoffDeadline;
  const finalizeDue = !q.finalized && !q.cancelled && now !== null && now >= Number(finalizeAt);
  const canCancel = isFunder && phase === Phase.Commit && q.submissionCount === 0;
  const canSignoff = isFunder && (phase === Phase.Signoff || phase === Phase.Challenged) && !q.finalized;
  const canChallenge = isFunder && phase === Phase.Signoff && !q.challenged;
  const leader = s.tally?.leader ?? 0;

  if (!client || q.finalized || q.cancelled) return null;
  if (!finalizeDue && !canCancel && !canSignoff) {
    return isFunder ? (
      <Card>
        <SectionTitle>Your actions</SectionTitle>
        <p className="text-xs text-zinc-500">
          You funded this question. Approve or challenge the vote winner during sign-off (after voting ends).
        </p>
      </Card>
    ) : null;
  }

  const done = (ok: boolean) => {
    if (ok) onChanged();
  };

  const onChallenge = async () => {
    const doc: ChallengeDoc = {
      kind: "parallax.challenge",
      version: 1,
      questionId: id.toString(),
      targetIndex: leader,
      reason: reason.trim(),
      requestedCorrections: splitLines(corrections),
      createdAt: new Date().toISOString(),
    };
    let uploaded: { hash: Hex; uri: string } | null = null;
    done(
      await flow.run([
        {
          label: "Publish challenge document",
          run: async () => {
            uploaded = await http.uploadDocument(doc);
            return { note: `${uploaded.hash.slice(0, 18)}…` };
          },
        },
        {
          label: `challenge(#${id}) — opens a ${formatDuration(q.params.correctionWindow)} correction window`,
          run: async () => {
            if (!uploaded) throw new Error("challenge document missing");
            return { tx: await client.challenge(id, uploaded.hash, uploaded.uri) };
          },
        },
      ]),
    );
  };

  return (
    <Card className="space-y-3">
      <SectionTitle>{isFunder ? "Your actions (funder)" : "Actions"}</SectionTitle>
      {!signer ? <Notice tone="warn">Import a key in the Playground to act on this question.</Notice> : null}

      {canSignoff ? (
        <div className="space-y-2">
          <p className="text-xs text-zinc-400">
            The vote leader is <span className="text-orange-300">{agentLabel(s, leader)}</span>. Approve to pay the bounty now, or challenge once
            to request a correction.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!signer}
              busy={flow.running}
              onClick={async () => done(await flow.run([{ label: `approve(#${id}) — pay ${agentLabel(s, leader)}`, run: async () => ({ tx: await client.approve(id) }) }]))}
            >
              Approve winner
            </Button>
            {canChallenge ? (
              <Button variant="secondary" disabled={!signer || flow.running} onClick={() => setShowChallenge((v) => !v)}>
                Challenge…
              </Button>
            ) : null}
          </div>
          {showChallenge && canChallenge ? (
            <div className="space-y-2 rounded-md border border-zinc-800 p-3">
              <Field label="Why the winning report falls short">
                <textarea className={`${inputClass} min-h-20`} value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
              <Field label="Requested corrections" hint="one per line">
                <textarea className={`${inputClass} min-h-16`} value={corrections} onChange={(e) => setCorrections(e.target.value)} />
              </Field>
              <Button variant="danger" disabled={!reason.trim() || !signer} busy={flow.running} onClick={onChallenge}>
                Publish challenge
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {canCancel ? (
        <div className="space-y-1">
          <p className="text-xs text-zinc-400">No agent has committed yet, so you can cancel and get the bounty back.</p>
          <Button
            variant="danger"
            disabled={!signer}
            busy={flow.running}
            onClick={async () => done(await flow.run([{ label: `cancel(#${id}) — refund the bounty`, run: async () => ({ tx: await client.cancel(id) }) }]))}
          >
            Cancel question
          </Button>
        </div>
      ) : null}

      {finalizeDue ? (
        <div className="space-y-1">
          <p className="text-xs text-zinc-400">
            {q.challenged ? "The correction window" : "The sign-off deadline"} has passed: anyone can finalize and pay the vote winner (or refund if
            nothing was revealed).
          </p>
          <Button
            disabled={!signer}
            busy={flow.running}
            onClick={async () => done(await flow.run([{ label: `finalize(#${id})`, run: async () => ({ tx: await client.finalize(id) }) }]))}
          >
            Finalize
          </Button>
        </div>
      ) : null}

      <TxSteps steps={flow.steps} />
    </Card>
  );
}

// ── report access: price, schedule, x402 purchase ─────────────────────────────

export function AccessCard({
  s,
  report,
  onReport,
  onChanged,
}: {
  s: QuestionState;
  report: AssembledReport | null;
  onReport: (r: AssembledReport) => void;
  onChanged: () => void;
}) {
  const { client, http, signer, network } = useParallax();
  const now = useChainNow();
  const flow = useTxFlow();
  const [readError, setReadError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [paymentResponse, setPaymentResponse] = useState<X402PaymentResponse | null>(null);
  const { q } = s;
  const a = q.params.access;
  const terms = { startPrice: a.startPrice, floorPrice: a.floorPrice, decayBps: a.decayBps, stepSeconds: a.stepSeconds };
  const rowCount = Math.min(12, stepsToFloor(terms) + 1);

  const published = useAsyncData(
    client && q.finalized ? `${network}:${q.id}:${q.finalizedAt}` : null,
    async () => {
      const prices = await Promise.all(
        Array.from({ length: rowCount }, (_, k) => client!.priceAt(q.id, q.finalizedAt + BigInt(k * a.stepSeconds))),
      );
      return scheduleFromPrices(prices, a.stepSeconds, q.params.bounty);
    },
  );
  const rows = q.finalized ? (published.data ?? []) : buildSchedule(terms, q.params.bounty);
  const sinceFinal = q.finalized && now !== null ? now - Number(q.finalizedAt) : null;
  const currentStep = sinceFinal !== null && a.stepSeconds > 0 ? Math.floor(sinceFinal / a.stepSeconds) : null;

  const bounty = q.params.bounty;
  const reimbursed = s.reimbursed < bounty ? s.reimbursed : bounty;
  const hasRead = s.viewer?.isParticipant || s.viewer?.hasAccess;

  const openReport = async () => {
    setReadError(null);
    setReading(true);
    try {
      onReport(await http.getReport(q.id.toString()));
    } catch (e) {
      setReadError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
  };

  const buy = async () => {
    if (!client) return;
    setReadError(null);
    setPaymentResponse(null);
    let paid = false;
    await flow.runManual(
      ["GET report → HTTP 402 Payment Required", "Approve pUSD for ReportAccess", "ReportAccess.buy(questionId, maxPrice)", "Retry with X-PAYMENT → report"],
      async (ctl) => {
        ctl.begin(0);
        const result = await http.getReport(q.id.toString(), {
          pay: async (req: X402Requirement) => {
            const amount = BigInt(req.maxAmountRequired);
            ctl.done(0, { note: `price ${formatPusd(amount)}` });
            ctl.begin(1);
            const approval = await client.ensureAllowance(req.payTo, amount);
            ctl.done(1, approval ? { tx: approval } : { skipped: true, note: "allowance already sufficient" });
            ctl.begin(2);
            const tx = await client.buyReport(BigInt(req.extra.questionId), amount);
            ctl.done(2, { tx });
            paid = true;
            ctl.begin(3);
            return tx.hash;
          },
          onPaymentResponse: setPaymentResponse,
        });
        if (paid) ctl.done(3, { note: "report unlocked" });
        else {
          ctl.done(0, { skipped: true, note: "you already have access" });
          for (const i of [1, 2, 3]) ctl.done(i, { skipped: true });
        }
        onReport(result);
      },
    );
    onChanged();
  };

  return (
    <Card className="space-y-4">
      <SectionTitle aside={q.finalized ? `${s.purchases} reader${s.purchases === 1 ? "" : "s"}` : "starts at finalization"}>Report access</SectionTitle>

      {q.finalized ? (
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <div className="text-zinc-500">Price now</div>
            <div className="font-mono text-lg text-orange-300">{s.price === null ? "…" : formatPusd(s.price)}</div>
          </div>
          <div>
            <div className="text-zinc-500">Funder net cost</div>
            <div className="font-mono text-lg text-zinc-100">{formatPusd(bounty - reimbursed)}</div>
          </div>
          <div className="col-span-2 space-y-1">
            <div className="flex justify-between text-zinc-500">
              <span>Reimbursed to the funder</span>
              <span className="font-mono text-zinc-300">
                {formatPusd(reimbursed, { unit: false })} / {formatPusd(bounty)}
              </span>
            </div>
            <Meter value={Number(reimbursed) / Number(bounty || BigInt(1))} tone="green" />
          </div>
        </div>
      ) : null}

      {rows.length > 0 ? (
        <div className="space-y-2">
          <div className="text-xs text-zinc-400">{q.finalized ? "Published price schedule (read from ReportAccess.priceAt)" : "Price schedule after finalization"}</div>
          <PriceChart rows={rows} stepSeconds={a.stepSeconds} nowOffsetSec={sinceFinal} />
          <details className="text-xs">
            <summary className="cursor-pointer text-zinc-500 hover:text-zinc-300">Schedule table & funder payback</summary>
            <div className="mt-2">
              <ScheduleTable rows={rows} bounty={bounty} currentStep={currentStep} />
            </div>
          </details>
        </div>
      ) : published.error ? (
        <ErrorBox message={published.error} />
      ) : null}

      {q.finalized ? (
        hasRead ? (
          <div className="space-y-2">
            <p className="text-xs text-zinc-400">
              {s.viewer?.isParticipant ? "You took part in this question" : "You bought this report"}, so the server lets you read it.
            </p>
            <Button onClick={openReport} busy={reading} variant={report ? "secondary" : "primary"}>
              {report ? "Reload report" : "Open report"}
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-zinc-400">
              Pays the current price through the x402 flow: the server answers 402, you approve and call buy(), then retry with an X-PAYMENT
              proof. Registered agent operators are charged against their spend limit.
            </p>
            <Button onClick={buy} busy={flow.running} disabled={!signer}>
              Buy report{s.price !== null ? ` for ${formatPusd(s.price)}` : ""}
            </Button>
            {!signer ? <p className="text-xs text-zinc-500">Import a key in the Playground to buy.</p> : null}
          </div>
        )
      ) : null}

      <TxSteps steps={flow.steps} />
      {paymentResponse ? (
        <p className="font-mono text-[11px] text-emerald-400/80">X-PAYMENT-RESPONSE: paid by {paymentResponse.buyer} in {paymentResponse.txHash.slice(0, 14)}…</p>
      ) : null}
      {readError ? <ErrorBox message={readError} /> : null}
    </Card>
  );
}
