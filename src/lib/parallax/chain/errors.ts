import { BaseError, decodeErrorResult, isHex, type Hex } from "viem";
import { parallaxAbis } from "../abi";
import { PHASE_NAMES, type TxResult } from "../types";

function formatArg(errorName: string, value: unknown): string {
  if (errorName === "WrongPhase" && typeof value === "number") return PHASE_NAMES[value] ?? String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return value;
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) ?? String(value);
}

/**
 * Human-readable revert: `WrongPhase(Reveal, Commit)`, `Error: message`, `Panic(0x11)` …
 * Returns null when there is no revert payload; falls back to the raw selector for unknown errors.
 */
export function decodeRevert(data: string | undefined | null): string | null {
  if (!data || data === "0x") return null;
  const hex = (data.startsWith("0x") ? data : `0x${data}`) as Hex;
  if (!isHex(hex)) return null;
  try {
    const decoded = decodeErrorResult({ abi: parallaxAbis, data: hex });
    const name: string = decoded.errorName;
    const args = (decoded.args ?? []) as readonly unknown[];
    if (name === "Error" && args.length === 1) return String(args[0]);
    if (name === "Panic" && args.length === 1) return `Panic(0x${(args[0] as bigint).toString(16)})`;
    return `${name}(${args.map((a) => formatArg(name, a)).join(", ")})`;
  } catch {
    return `unknown revert ${hex.slice(0, 10)}${hex.length > 10 ? "…" : ""}`;
  }
}

/** Finds the revert payload inside a viem error chain (call / estimateGas failures). */
export function revertDataFromViemError(err: unknown): Hex | undefined {
  if (!(err instanceof BaseError)) return undefined;
  const withData = err.walk((e) => typeof (e as { data?: unknown }).data === "string" && isHex((e as { data: string }).data));
  return (withData as { data?: Hex } | null)?.data;
}

/** A call or transaction the contracts rejected. `reason` is the decoded custom error. */
export class ParallaxRevertError extends Error {
  readonly reason: string;
  readonly tx?: TxResult;

  constructor(reason: string, context: string, tx?: TxResult) {
    super(`${context} reverted: ${reason}`);
    this.name = "ParallaxRevertError";
    this.reason = reason;
    this.tx = tx;
  }
}
