"use client";

import {
  GAS_PRICE_UNIT,
  MAX_GAS_PER_EVM_CALL,
  MIN_GAS_PRICE,
  contractAddress,
  type EVMCallResult,
} from "@tachibtc/tachi-sdk-ts";
import { useState, type ReactNode } from "react";
import type { Abi, AbiFunction, Hex } from "viem";
import {
  autoSelectVtxos,
  costBreakdown,
  runEvmTx,
  suggestGasLimit,
  sumSats,
  type EvmStep,
  type EvmStepEvent,
  type EvmTxRun,
} from "../../_lib/evm";
import { errorMessage, formatSats, shortHex } from "../../_lib/format";
import { signerFor } from "../../_lib/keys";
import { explorerContractUrl, explorerTxUrl, explorerVtxoUrl } from "../../_lib/networks";
import { usePlayground } from "../../_lib/store";
import { Badge, Button, ErrorBox, ExternalLink, JsonView, KeyValue, Label, Notice, Spinner, inputClass } from "../ui";
import { ExecutionResult } from "./AbiView";
import { useSpendableVtxos } from "./state";

const STEPS: { step: EvmStep; label: string }[] = [
  { step: "nonce", label: "Nonce" },
  { step: "build", label: "Build" },
  { step: "sign", label: "Sign" },
  { step: "broadcast", label: "Broadcast" },
  { step: "receipt", label: "Receipt" },
];

function parseBigInt(raw: string): bigint | null {
  try {
    return raw.trim() === "" ? null : BigInt(raw.trim());
  } catch {
    return null;
  }
}

/**
 * Everything needed to turn `data` into an applied TxDeploy / TxCall:
 * simulate for gas, pick input VTXOs, show the cost, then
 * build → sign → broadcast → receipt with a step log.
 */
export function EvmTxSender({
  kind,
  to,
  data,
  dataError,
  abi,
  fn,
  onConfirmed,
}: {
  kind: "deploy" | "call";
  to?: string;
  /** Init code or calldata; null while the form above cannot encode it. */
  data: Hex | null;
  dataError?: string | null;
  abi: Abi;
  fn?: AbiFunction;
  onConfirmed?: (run: EvmTxRun) => void;
}) {
  const { client, key, network, track } = usePlayground();
  const spendable = useSpendableVtxos();

  const [gasLimitRaw, setGasLimitRaw] = useState("");
  const [gasPriceRaw, setGasPriceRaw] = useState(MIN_GAS_PRICE.toString());
  const [nonceRaw, setNonceRaw] = useState("");
  // `for` is the data that was simulated, so a result for older inputs can be flagged.
  const [sim, setSim] = useState<({ result: EVMCallResult; suggested: bigint } | { error: string }) & { for: Hex } | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  // null = auto-select; otherwise the ids the user ticked.
  const [manualInputs, setManualInputs] = useState<string[] | null>(null);
  const [steps, setSteps] = useState<Partial<Record<EvmStep, EvmStepEvent>>>({});
  const [run, setRun] = useState<EvmTxRun | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const gasLimit = parseBigInt(gasLimitRaw);
  const gasPrice = parseBigInt(gasPriceRaw);
  const nonce = parseBigInt(nonceRaw);
  const gasLimitError =
    gasLimitRaw.trim() === ""
      ? "Simulate first, or enter a gas limit"
      : gasLimit === null || gasLimit <= BigInt(0) || gasLimit > MAX_GAS_PER_EVM_CALL
        ? `Gas limit must be 1 – ${MAX_GAS_PER_EVM_CALL.toLocaleString("en-US")}`
        : null;
  const gasPriceError = gasPrice === null || gasPrice < MIN_GAS_PRICE ? `Gas price must be ≥ ${MIN_GAS_PRICE} millisat/gas` : null;

  const vtxos = spendable.vtxos ?? [];
  const maxGasFee = gasLimit && gasPrice && !gasLimitError && !gasPriceError ? costBreakdown(gasLimit, gasPrice, BigInt(0)).maxGasFee : null;
  const autoPick = maxGasFee !== null ? autoSelectVtxos(vtxos, maxGasFee) : null;
  const selectedIds = manualInputs ?? autoPick ?? [];
  const selected = vtxos.filter((v) => selectedIds.includes(v.id));
  const cost = maxGasFee !== null && gasLimit && gasPrice ? costBreakdown(gasLimit, gasPrice, sumSats(selected)) : null;

  // The tx will be signed by the key, so simulate as its EVM address.
  const simFrom = key?.evmAddress;

  async function simulate() {
    if (!data) return;
    setSimBusy(true);
    const request = { from: simFrom, to: kind === "call" ? to : undefined, data };
    try {
      const result = await track("evm", "evmCall (simulate)", request, () => client.evmCall(request));
      const suggested = suggestGasLimit(result.gas_used);
      setSim({ result, suggested, for: data });
      setGasLimitRaw(suggested.toString());
    } catch (e) {
      setSim({ error: errorMessage(e), for: data });
    } finally {
      setSimBusy(false);
    }
  }

  async function fetchNonce() {
    if (!key) return;
    try {
      const n = await track("evm", "getEvmNonce", { pubKey: key.pubKeyHex }, () => client.getEvmNonce(key.pubKeyHex));
      setNonceRaw(n.toString());
    } catch (e) {
      setRunError(errorMessage(e));
    }
  }

  async function send() {
    if (!key || !data || !gasLimit || !gasPrice) return;
    setSending(true);
    setRun(null);
    setRunError(null);
    setSteps({});
    try {
      const result = await runEvmTx(
        client,
        { kind, pubKeyHex: key.pubKeyHex, to, data, gasLimit, gasPrice, inputs: selected, nonce: nonce ?? undefined },
        signerFor(key),
        {
          onStep: (e) => setSteps((s) => ({ ...s, [e.step]: e })),
          track: (method, params, f) => track("evm", method, params, f),
        },
      );
      setRun(result);
      setManualInputs(null);
      setNonceRaw("");
      spendable.refresh();
      onConfirmed?.(result);
    } catch (e) {
      setRunError(errorMessage(e));
      // Inputs may have been spent if the failure came after broadcast.
      spendable.refresh();
    } finally {
      setSending(false);
    }
  }

  const toggleInput = (id: string) =>
    setManualInputs((cur) => {
      const base = cur ?? selectedIds;
      return base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    });

  const nonceError = nonceRaw.trim() !== "" && nonce === null ? "Nonce must be an integer (or blank)" : null;
  const canSend = !!key && !!data && !gasLimitError && !gasPriceError && !nonceError && !!cost?.covered && selected.length > 0 && !sending;
  const deployer = key?.evmAddress;
  const predicted = kind === "deploy" && deployer && nonce !== null ? contractAddress(deployer, nonce) : null;
  const txUrl = run ? explorerTxUrl(network, run.txHash) : null;
  // A failed deploy still reports contract_address, but nothing lives there.
  const contractAddr = run?.receipt.status === 1 ? (run.receipt.contract_address ?? run.predictedContract) : undefined;
  const contractUrl = kind === "deploy" && contractAddr ? explorerContractUrl(network, contractAddr) : null;

  return (
    <div className="flex flex-col gap-4">
      {dataError ? <ErrorBox message={dataError} /> : null}

      {/* 1. gas */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block w-40">
            <Label hint="gas units">Gas limit</Label>
            <input className={inputClass} value={gasLimitRaw} onChange={(e) => setGasLimitRaw(e.target.value)} placeholder="simulate →" />
          </label>
          <label className="block w-40">
            <Label hint="millisat / gas">Gas price</Label>
            <input className={inputClass} value={gasPriceRaw} onChange={(e) => setGasPriceRaw(e.target.value)} />
          </label>
          <Button variant="secondary" onClick={simulate} busy={simBusy} disabled={!data}>
            Simulate (evmCall)
          </Button>
        </div>
        <p className="text-[11px] leading-4 text-zinc-500">
          Simulation runs against committed state with nothing committed, as {simFrom ? <code>{shortHex(simFrom)}</code> : "the zero address"}.
          The gas limit is filled with gas used × 1.2 (max {MAX_GAS_PER_EVM_CALL.toLocaleString("en-US")}). Fee = gas × price ÷{" "}
          {GAS_PRICE_UNIT.toString()} sats, rounded up.
        </p>
        {sim && sim.for !== data ? (
          <Notice tone="warn">The arguments changed since this simulation: simulate again to size the gas limit for the new data.</Notice>
        ) : null}
        {sim ? (
          "error" in sim ? (
            <ErrorBox message={sim.error} />
          ) : (
            <div className="rounded-md border border-zinc-800 p-3">
              <div className="mb-2 text-[11px] text-zinc-500">
                Simulation → suggested gas limit <span className="font-mono text-zinc-200">{sim.suggested.toString()}</span>
                {sim.result.status === 0 ? <span className="ml-2 text-yellow-200">Sending this would revert and still cost gas.</span> : null}
              </div>
              <ExecutionResult result={sim.result} abi={abi} fn={fn} />
            </div>
          )
        ) : null}
      </div>

      {/* 2. inputs */}
      <div>
        <div className="mb-1 flex items-center justify-between gap-2">
          <Label>Input VTXOs (pay for gas)</Label>
          <div className="flex items-center gap-1">
            {manualInputs ? (
              <Button variant="ghost" className="px-2! py-0.5! text-xs" onClick={() => setManualInputs(null)}>
                Auto-select
              </Button>
            ) : (
              <Badge tone="blue">auto</Badge>
            )}
            <Button variant="ghost" className="px-2! py-0.5! text-xs" onClick={spendable.refresh} disabled={!key} busy={spendable.loading}>
              Refresh
            </Button>
          </div>
        </div>
        {!key ? (
          <Notice tone="warn">Create or import a key on the Account tab: it signs the tx and its VTXOs pay for gas.</Notice>
        ) : spendable.error ? (
          <ErrorBox message={spendable.error} />
        ) : spendable.vtxos && vtxos.length === 0 ? (
          <Notice tone="warn">
            This key has no spendable VTXOs (unspent and not vault-locked), so it cannot pay for gas yet. Fund{" "}
            <code>{shortHex(key.address, 10, 6)}</code>
            {network.faucetUrl ? (
              <>
                {" "}from the <ExternalLink href={network.faucetUrl}>faucet</ExternalLink>
              </>
            ) : null}{" "}
            and press Refresh. Simulation works without funds.
          </Notice>
        ) : (
          <div className="max-h-48 overflow-auto rounded-md border border-zinc-800">
            {spendable.loading && !spendable.vtxos ? (
              <div className="flex items-center gap-2 p-3 text-xs text-zinc-500">
                <Spinner /> Loading VTXOs…
              </div>
            ) : (
              vtxos.map((v) => {
                const url = explorerVtxoUrl(network, v.id);
                return (
                  <label key={v.id} className="flex cursor-pointer items-center gap-3 border-b border-zinc-800/70 px-3 py-1.5 text-xs last:border-0 hover:bg-zinc-900">
                    <input type="checkbox" className="accent-orange-500" checked={selectedIds.includes(v.id)} onChange={() => toggleInput(v.id)} />
                    <span className="font-mono text-zinc-300">{shortHex(v.id, 10, 8)}</span>
                    <span className="ml-auto font-mono text-zinc-200">{formatSats(v.amount)}</span>
                    <span className="text-zinc-500">h{v.height}</span>
                    {url ? (
                      <a href={url} target="_blank" rel="noopener noreferrer" className="text-orange-400 hover:underline">
                        ↗
                      </a>
                    ) : null}
                  </label>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* 3. cost */}
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <KeyValue
          rows={[
            ["Max gas fee", maxGasFee !== null ? `${formatSats(maxGasFee)} (gasLimit × gasPrice ÷ ${GAS_PRICE_UNIT})` : (gasLimitError ?? gasPriceError ?? "–")],
            ["Inputs", cost ? `${formatSats(cost.inputsTotal)} from ${selected.length} VTXO(s)` : "–"],
            [
              "Change output",
              cost ? (cost.covered ? `${formatSats(cost.change)} → back to your key` : <span className="text-red-300">inputs do not cover the max gas fee</span>) : "–",
            ],
            ["Refund", "unused gas returns as a separate refund VTXO after the change output"],
            [
              "Nonce",
              <span key="nonce" className="flex flex-wrap items-center gap-2">
                <input
                  className={`${inputClass} w-28! py-0.5!`}
                  value={nonceRaw}
                  placeholder="auto"
                  onChange={(e) => setNonceRaw(e.target.value)}
                />
                <button type="button" className="text-orange-400 hover:underline disabled:opacity-50" disabled={!key} onClick={fetchNonce}>
                  getEvmNonce
                </button>
                <span className={nonceError ? "text-red-300" : "text-zinc-500"}>{nonceError ?? "blank = fetched when sending"}</span>
              </span>,
            ],
            ...(predicted ? ([["Contract address", `${predicted} (contractAddress(me, ${nonce}))`]] as [string, string][]) : []),
          ]}
        />
        <div className="flex items-end">
          <Button onClick={send} busy={sending} disabled={!canSend}>
            {kind === "deploy" ? "Deploy" : "Send tx"}: build → sign → send
          </Button>
        </div>
      </div>

      {/* 4. step log */}
      {Object.keys(steps).length > 0 ? (
        <ol className="flex flex-col gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 p-3 text-xs">
          {STEPS.map(({ step, label }) => {
            const e = steps[step];
            if (!e) return null;
            return (
              <li key={step} className="flex flex-col gap-1">
                <div className="flex items-start gap-2">
                  <span className="w-4 shrink-0 pt-0.5">
                    {e.state === "running" ? <Spinner /> : e.state === "done" ? <span className="text-emerald-400">✓</span> : <span className="text-red-400">✗</span>}
                  </span>
                  <span className="w-20 shrink-0 font-medium text-zinc-300">{label}</span>
                  <span className={`min-w-0 break-all font-mono ${e.state === "failed" ? "text-red-300" : "text-zinc-400"}`}>{e.message ?? "…"}</span>
                </div>
                {e.detail !== undefined && step !== "receipt" ? (
                  <details className="ml-6">
                    <summary className="cursor-pointer text-zinc-500 hover:text-zinc-300">details</summary>
                    <div className="mt-1">
                      <JsonView value={e.detail} maxHeight="14rem" />
                    </div>
                  </details>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}

      {runError ? <ErrorBox message={runError} /> : null}

      {run ? (
        <div className="flex flex-col gap-3 rounded-md border border-zinc-800 p-3">
          <KeyValue
            rows={[
              ["Tx hash", txUrl ? <ExternalLink href={txUrl}>{run.txHash}</ExternalLink> : run.txHash],
              ...(kind === "deploy" && contractAddr
                ? ([["Contract", contractUrl ? <ExternalLink href={contractUrl}>{contractAddr}</ExternalLink> : contractAddr]] as [string, ReactNode][])
                : []),
              ["Nonce used", run.nonce.toString()],
              ["Refund VTXO", run.refundVtxoId],
            ]}
          />
          <ExecutionResult result={run.receipt} abi={abi} fn={fn} committed />
        </div>
      ) : null}
    </div>
  );
}
