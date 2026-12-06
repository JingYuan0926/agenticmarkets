"use client";

import type { EVMCallResult, EVMReceipt } from "@tachibtc/tachi-sdk-ts";
import type { Abi, AbiFunction, AbiParameter } from "viem";
import { abiPlaceholder, decodeLogs, decodeReturn, decodeRevert } from "../../_lib/evm";
import { errorMessage, safeStringify } from "../../_lib/format";
import { usePlayground } from "../../_lib/store";
import { Badge, ErrorBox, JsonView, Label, inputClass } from "../ui";

/** One text input per ABI parameter; values stay strings until parseAbiArgs. */
export function AbiInputs({
  params,
  values,
  onChange,
}: {
  params: readonly AbiParameter[];
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const { key } = usePlayground();
  if (params.length === 0) return null;
  const set = (i: number, v: string) => onChange(params.map((_, j) => (j === i ? v : (values[j] ?? ""))));
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {params.map((p, i) => {
        const wide = /\[\d*\]$/.test(p.type) || p.type === "tuple" || p.type === "string" || p.type === "bytes";
        return (
          <label key={i} className={`block min-w-0 ${wide ? "sm:col-span-2" : ""}`}>
            <Label
              hint={
                p.type === "address" && key ? (
                  <button type="button" className="text-orange-400 hover:underline" onClick={() => set(i, key.evmAddress)}>
                    use my EVM address
                  </button>
                ) : (
                  <span className="font-mono">{p.type}</span>
                )
              }
            >
              {p.name || `arg${i}`}
            </Label>
            <input
              className={inputClass}
              value={values[i] ?? ""}
              placeholder={abiPlaceholder(p)}
              spellCheck={false}
              onChange={(e) => set(i, e.target.value)}
            />
          </label>
        );
      })}
    </div>
  );
}

/**
 * An evmCall result or a receipt, decoded with the ABI: return values (when
 * `fn` is given), custom-error reverts, and events.
 */
export function ExecutionResult({
  result,
  abi,
  fn,
  committed,
  hideRaw,
}: {
  result: EVMCallResult | EVMReceipt;
  abi: Abi;
  fn?: AbiFunction;
  /** True for a receipt of an applied tx (status 0 then means inputs were spent). */
  committed?: boolean;
  /** Skip the raw JSON, e.g. when the caller already shows it. */
  hideRaw?: boolean;
}) {
  const ok = result.status === 1;
  const revert = ok ? null : decodeRevert(abi, result.return_data);
  const logs = decodeLogs(abi, result.logs ?? []);
  let decodedReturn: { value: unknown } | { error: string } | null = null;
  if (ok && fn && fn.outputs.length > 0 && result.return_data && result.return_data !== "0x") {
    try {
      decodedReturn = { value: decodeReturn(fn, result.return_data) };
    } catch (e) {
      decodedReturn = { error: errorMessage(e) };
    }
  }

  return (
    <div className="flex flex-col gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={ok ? "green" : "red"}>status {result.status}</Badge>
        <span className="text-zinc-400">
          gas used <span className="font-mono text-zinc-200">{result.gas_used.toLocaleString("en-US")}</span>
        </span>
        {!ok && committed ? <span className="text-yellow-200">Applied anyway: inputs spent, gas charged, nonce used.</span> : null}
      </div>
      {!ok ? (
        <ErrorBox
          message={
            revert
              ? `Reverted: ${revert.errorName}(${(revert.args ?? []).map((a) => safeStringify(a, 0)).join(", ")})${result.error ? `\n${result.error}` : ""}`
              : `Failed: ${result.error ?? "no reason"}${result.return_data && result.return_data !== "0x" ? `\nrevert data ${result.return_data}` : ""}`
          }
        />
      ) : null}
      {decodedReturn ? (
        "error" in decodedReturn ? (
          <ErrorBox message={`Could not decode return data: ${decodedReturn.error}`} />
        ) : (
          <div>
            <Label>Decoded return</Label>
            <JsonView value={decodedReturn.value} maxHeight="12rem" />
          </div>
        )
      ) : null}
      {logs.length > 0 ? (
        <div>
          <Label>Events ({logs.length})</Label>
          <JsonView value={logs} maxHeight="16rem" />
        </div>
      ) : null}
      {hideRaw ? null : (
        <details>
          <summary className="cursor-pointer text-zinc-500 hover:text-zinc-300">Raw {committed ? "receipt" : "result"}</summary>
          <div className="mt-2">
            <JsonView value={result} maxHeight="16rem" />
          </div>
        </details>
      )}
    </div>
  );
}
