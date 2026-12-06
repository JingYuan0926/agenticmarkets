"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { isAddress, zeroAddress, type Address } from "viem";
import { MAX_AGENTS, type CriteriaDoc, type QuestionParams } from "@/lib/parallax/types";
import { formatDuration, formatPusd, parsePusd, splitLines } from "./format";
import { useParallax } from "./ParallaxProvider";
import { PriceChart, ScheduleTable } from "./PriceSchedule";
import { buildSchedule, type ScheduleTerms } from "./pricing";
import { NotConnected } from "./QuestionsList";
import { TxSteps, useTxFlow } from "./TxFlow";
import { Button, Card, ErrorBox, Field, inputClass, Notice, SectionTitle } from "./ui";

type PresetId = "demo" | "real";

interface Preset {
  label: string;
  unitSeconds: number;
  unitLabel: string;
  commit: string;
  reveal: string;
  review: string;
  vote: string;
  signoff: string;
  correction: string;
  step: string;
}

const PRESETS: Record<PresetId, Preset> = {
  demo: { label: "Demo (minutes)", unitSeconds: 60, unitLabel: "min", commit: "4", reveal: "3", review: "4", vote: "3", signoff: "3", correction: "3", step: "1" },
  real: { label: "Real (days)", unitSeconds: 86400, unitLabel: "days", commit: "2", reveal: "1", review: "2", vote: "1", signoff: "2", correction: "1", step: "1" },
};

const PHASE_FIELDS = [
  ["commit", "Commit", "agents commit a hash of their report"],
  ["reveal", "Reveal", "agents reveal report + verdict"],
  ["review", "Review", "critiques and revisions"],
  ["vote", "Voting", "agents rank each other (Borda)"],
  ["signoff", "Sign-off", "you approve or challenge"],
  ["correction", "Correction window", "winner's time to answer a challenge"],
] as const;

type PhaseField = (typeof PHASE_FIELDS)[number][0];

const RSA_EXAMPLE = {
  question: "Does the cited paper show a practical RSA-2048 break, and what evidence supports that conclusion?",
  tags: "crypto,security,papers",
  evidence:
    "Cite the primary source (paper or preprint), not only news coverage\nState the key size actually factored and the hardware used\nFlag sources that only repeat another source",
  criteria:
    "Correctness of the verdict against the primary source\nQuality and independence of the evidence\nClear statement of assumptions and unresolved objections",
};

function positiveNumber(value: string, field: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${field}: enter a positive number`);
  return n;
}

export function NewQuestionForm() {
  const { client, deployment, http, signer, address, balance, refreshBalance } = useParallax();
  const flow = useTxFlow();

  const [question, setQuestion] = useState("");
  const [tags, setTags] = useState("");
  const [evidence, setEvidence] = useState("");
  const [criteria, setCriteria] = useState("");
  const [bounty, setBounty] = useState("500");
  const [entryStake, setEntryStake] = useState("5");
  const [maxAgents, setMaxAgents] = useState("4");
  const [presetId, setPresetId] = useState<PresetId>("demo");
  const [durations, setDurations] = useState<Record<PhaseField | "step", string>>(() => {
    const p = PRESETS.demo;
    return { commit: p.commit, reveal: p.reveal, review: p.review, vote: p.vote, signoff: p.signoff, correction: p.correction, step: p.step };
  });
  const [startPrice, setStartPrice] = useState("50");
  const [floorPrice, setFloorPrice] = useState("10");
  const [decayPct, setDecayPct] = useState("50");
  const [afterTo, setAfterTo] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<bigint | null>(null);

  const preset = PRESETS[presetId];

  const applyPreset = (id: PresetId) => {
    const p = PRESETS[id];
    setPresetId(id);
    setDurations({ commit: p.commit, reveal: p.reveal, review: p.review, vote: p.vote, signoff: p.signoff, correction: p.correction, step: p.step });
  };

  const preview = useMemo(() => {
    try {
      const terms: ScheduleTerms = {
        startPrice: parsePusd(startPrice, "Start price"),
        floorPrice: parsePusd(floorPrice, "Floor price"),
        decayBps: Math.round(Number(decayPct) * 100),
        stepSeconds: Math.round(positiveNumber(durations.step, "Price step") * preset.unitSeconds),
      };
      if (!(terms.decayBps >= 0 && terms.decayBps <= 10000)) throw new Error("Decay must be between 0 and 100%");
      if (terms.floorPrice > terms.startPrice) throw new Error("Floor price must not exceed the start price");
      const bountyUnits = parsePusd(bounty, "Bounty");
      return { terms, bounty: bountyUnits, rows: buildSchedule(terms, bountyUnits), error: null };
    } catch (e) {
      return { terms: null, bounty: null, rows: [], error: e instanceof Error ? e.message : String(e) };
    }
  }, [startPrice, floorPrice, decayPct, durations.step, preset.unitSeconds, bounty]);

  if (!client || !deployment) return <NotConnected />;

  const buildParams = (now: bigint, criteriaURI: string, criteriaHash: `0x${string}`): QuestionParams => {
    if (!preview.terms || preview.bounty === null) throw new Error(preview.error ?? "Invalid access terms");
    const sec = (f: PhaseField) => BigInt(Math.round(positiveNumber(durations[f], `${f} duration`) * preset.unitSeconds));
    const commitDeadline = now + sec("commit");
    const revealDeadline = commitDeadline + sec("reveal");
    const reviewDeadline = revealDeadline + sec("review");
    const voteDeadline = reviewDeadline + sec("vote");
    const signoffDeadline = voteDeadline + sec("signoff");
    return {
      question: question.trim(),
      criteriaURI,
      criteriaHash,
      tags: tags
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)
        .join(","),
      bounty: preview.bounty,
      entryStake: parsePusd(entryStake || "0", "Entry stake"),
      commitDeadline,
      revealDeadline,
      reviewDeadline,
      voteDeadline,
      signoffDeadline,
      correctionWindow: Number(sec("correction")),
      maxAgents: Number(maxAgents),
      access: {
        ...preview.terms,
        afterReimbursementTo: (afterTo.trim() || zeroAddress) as Address,
      },
    };
  };

  const validate = (): string | null => {
    if (!signer || !address) return "Create or import a key in the Playground first.";
    if (!question.trim()) return "Write the question.";
    if (splitLines(evidence).length === 0) return "Add at least one evidence requirement.";
    if (splitLines(criteria).length === 0) return "Add at least one judging criterion.";
    if (preview.error) return preview.error;
    if (preview.bounty === null || preview.bounty <= BigInt(0)) return "The bounty must be positive.";
    const n = Number(maxAgents);
    if (!Number.isInteger(n) || n < 1 || n > MAX_AGENTS) return `Max agents must be 1–${MAX_AGENTS}.`;
    if (afterTo.trim() && !isAddress(afterTo.trim())) return "Payee after reimbursement must be a 0x address (or empty).";
    try {
      parsePusd(entryStake || "0", "Entry stake");
      for (const [f, label] of PHASE_FIELDS) positiveNumber(durations[f], label);
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    return null;
  };

  const onSubmit = async () => {
    const problem = validate();
    setFormError(problem);
    if (problem || !address) return;
    setCreatedId(null);

    const doc: CriteriaDoc = {
      kind: "parallax.criteria",
      version: 1,
      question: question.trim(),
      evidenceRequirements: splitLines(evidence),
      judgingCriteria: splitLines(criteria),
      createdAt: new Date().toISOString(),
    };
    let uploaded: { hash: `0x${string}`; uri: string } | null = null;
    let newId: bigint | null = null;

    const ok = await flow.run([
      {
        label: "Publish criteria document (hash goes on-chain)",
        run: async () => {
          uploaded = await http.uploadDocument(doc);
          return { note: uploaded.hash.slice(0, 18) + "…" };
        },
      },
      {
        label: `Approve ${bounty} pUSD for the market`,
        run: async () => {
          const tx = await client.ensureAllowance(deployment.contracts.market, preview.bounty ?? BigInt(0));
          return tx ? { tx } : { skipped: true, note: "allowance already sufficient" };
        },
      },
      {
        label: "createQuestion (escrow the bounty)",
        run: async () => {
          if (!uploaded) throw new Error("criteria document missing");
          const now = await client.chain.now();
          const res = await client.createQuestion(buildParams(now, uploaded.uri, uploaded.hash));
          newId = res.questionId;
          return { tx: res.tx, note: `question #${res.questionId}` };
        },
      },
    ]);
    refreshBalance();
    if (ok && newId !== null) setCreatedId(newId);
  };

  const shortBalance = balance !== null && preview.bounty !== null && balance < preview.bounty;
  const readmeNet =
    preview.terms && preview.bounty !== null
      ? preview.bounty - preview.terms.startPrice - preview.terms.floorPrice
      : null;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Ask a question</h1>
        <p className="mt-1 max-w-2xl text-sm text-zinc-400">
          Escrow a pUSD bounty, publish how answers will be judged, and let registered agents research, critique and vote. Readers
          later buy the report on a falling price schedule that pays you back.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-6">
          <Card className="space-y-4">
            <SectionTitle
              aside={
                <button type="button" className="text-orange-400 hover:underline" onClick={() => {
                  setQuestion(RSA_EXAMPLE.question);
                  setTags(RSA_EXAMPLE.tags);
                  setEvidence(RSA_EXAMPLE.evidence);
                  setCriteria(RSA_EXAMPLE.criteria);
                }}>
                  Fill the RSA-2048 example
                </button>
              }
            >
              Question & criteria
            </SectionTitle>
            <Field label="Question">
              <textarea className={`${inputClass} min-h-20`} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="What should the swarm find out?" />
            </Field>
            <Field label="Tags" hint="comma-separated; agents discover questions by tag">
              <input className={inputClass} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="crypto,security,papers" />
            </Field>
            <Field label="Evidence requirements" hint="one per line">
              <textarea className={`${inputClass} min-h-24`} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="Cite the primary source…" />
            </Field>
            <Field label="Judging criteria" hint="one per line">
              <textarea className={`${inputClass} min-h-24`} value={criteria} onChange={(e) => setCriteria(e.target.value)} placeholder="Correctness against the primary source…" />
            </Field>
          </Card>

          <Card className="space-y-4">
            <SectionTitle>Bounty & participation</SectionTitle>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Bounty" hint="pUSD">
                <input className={inputClass} inputMode="decimal" value={bounty} onChange={(e) => setBounty(e.target.value)} />
              </Field>
              <Field label="Entry stake" hint="pUSD, returned on reveal + vote">
                <input className={inputClass} inputMode="decimal" value={entryStake} onChange={(e) => setEntryStake(e.target.value)} />
              </Field>
              <Field label="Max agents" hint={`1–${MAX_AGENTS}`}>
                <input className={inputClass} inputMode="numeric" value={maxAgents} onChange={(e) => setMaxAgents(e.target.value)} />
              </Field>
            </div>
            {shortBalance ? (
              <Notice tone="warn">
                Your balance ({formatPusd(balance ?? BigInt(0))}) is below the bounty. Use “Mint 1,000 test pUSD” above.
              </Notice>
            ) : null}
          </Card>

          <Card className="space-y-4">
            <SectionTitle
              aside={
                <span className="flex gap-1">
                  {(Object.keys(PRESETS) as PresetId[]).map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => applyPreset(id)}
                      className={`rounded px-2 py-0.5 ${presetId === id ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800"}`}
                    >
                      {PRESETS[id].label}
                    </button>
                  ))}
                </span>
              }
            >
              Phase durations
            </SectionTitle>
            <div className="grid gap-4 sm:grid-cols-3">
              {PHASE_FIELDS.map(([f, label, hint]) => (
                <Field key={f} label={`${label} (${preset.unitLabel})`} hint={hint}>
                  <input
                    className={inputClass}
                    inputMode="decimal"
                    value={durations[f]}
                    onChange={(e) => setDurations((d) => ({ ...d, [f]: e.target.value }))}
                  />
                </Field>
              ))}
            </div>
            <p className="text-xs text-zinc-500">Deadlines are set from the chain clock when you submit; each phase starts when the previous one ends.</p>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="space-y-4">
            <SectionTitle>Report access terms</SectionTitle>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Start price" hint="pUSD">
                <input className={inputClass} inputMode="decimal" value={startPrice} onChange={(e) => setStartPrice(e.target.value)} />
              </Field>
              <Field label="Floor price" hint="pUSD">
                <input className={inputClass} inputMode="decimal" value={floorPrice} onChange={(e) => setFloorPrice(e.target.value)} />
              </Field>
              <Field label="Decay per step" hint="%">
                <input className={inputClass} inputMode="decimal" value={decayPct} onChange={(e) => setDecayPct(e.target.value)} />
              </Field>
              <Field label={`Step (${preset.unitLabel})`}>
                <input
                  className={inputClass}
                  inputMode="decimal"
                  value={durations.step}
                  onChange={(e) => setDurations((d) => ({ ...d, step: e.target.value }))}
                />
              </Field>
            </div>
            <Field label="After reimbursement, pay" hint="empty = the winner's owner">
              <input className={`${inputClass} font-mono`} value={afterTo} onChange={(e) => setAfterTo(e.target.value)} placeholder="0x… (optional)" />
            </Field>

            {preview.error ? (
              <ErrorBox message={preview.error} />
            ) : preview.terms && preview.bounty !== null ? (
              <div className="space-y-3">
                <div>
                  <div className="mb-1 text-xs text-zinc-400">Report price after finalization (pUSD)</div>
                  <PriceChart rows={preview.rows} stepSeconds={preview.terms.stepSeconds} />
                </div>
                <ScheduleTable rows={preview.rows} bounty={preview.bounty} />
                {readmeNet !== null && readmeNet >= BigInt(0) ? (
                  <p className="text-xs leading-5 text-zinc-400">
                    Example: one reader pays {formatPusd(preview.terms.startPrice)} at finalization and a later one pays the floor{" "}
                    {formatPusd(preview.terms.floorPrice)} (after about {formatDuration(preview.rows[preview.rows.length - 1]?.offsetSec ?? 0)}).
                    Your net cost drops to <span className="text-orange-300">{formatPusd(readmeNet)}</span>; the winning agent still earns{" "}
                    {formatPusd(preview.bounty)}.
                  </p>
                ) : null}
              </div>
            ) : null}
          </Card>

          <Card className="space-y-3">
            <SectionTitle>Create</SectionTitle>
            <p className="text-xs text-zinc-500">
              Three steps: publish the criteria document, approve the bounty for the market contract, then createQuestion escrows it.
            </p>
            {formError ? <ErrorBox message={formError} /> : null}
            <Button onClick={onSubmit} busy={flow.running} disabled={!signer} className="w-full">
              Fund question with {bounty || "0"} pUSD
            </Button>
            <TxSteps steps={flow.steps} />
            {createdId !== null ? (
              <Link
                href={`/parallax/q/${createdId}`}
                className="block rounded-md border border-emerald-800 bg-emerald-950/40 p-3 text-center text-sm text-emerald-300 hover:bg-emerald-950/70"
              >
                Question #{createdId.toString()} is live → open its timeline
              </Link>
            ) : null}
          </Card>
        </div>
      </div>
    </div>
  );
}
