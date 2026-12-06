import {
  MAX_GAS_PER_EVM_CALL,
  MIN_GAS_PRICE,
  buildCallTx,
  buildDeployTx,
  contractAddress,
  evmAddressFromPubKey,
  evmTxHash,
  evmTxHex,
  evmSigHash,
  maxGasFeeSats,
  refundVtxoId,
  signEVMTx,
  type CometRPCResponse,
  type EVMLog,
  type EVMReceipt,
  type EVMSigner,
  type EVMTx,
  type EVMTxOutput,
  type TachiClient,
  type VTXOItem,
} from "@tachibtc/tachi-sdk-ts";
import {
  decodeErrorResult,
  decodeEventLog,
  decodeFunctionResult,
  encodeDeployData,
  encodeFunctionData,
  isAddress,
  isHex,
  toFunctionSignature,
  type Abi,
  type AbiFunction,
  type AbiParameter,
  type Hex,
} from "viem";
import { bytesToHex, errorMessage, hexToBytes, with0x } from "./format";

// Logic behind the SatVM / EVM section, kept free of React so it can be run
// from node against a live daemon.

// tsconfig targets ES2017, which has no bigint literals.
const ZERO = BigInt(0);

/** viem does not re-export abitype's AbiConstructor. */
export type AbiConstructor = Extract<Abi[number], { type: "constructor" }>;

// ── gas & VTXO selection ─────────────────────────────────────────────────────

/** Gas limit to sign with for a simulated `gas_used`: 20% headroom, capped at the per-tx maximum. */
export function suggestGasLimit(gasUsed: number): bigint {
  const padded = BigInt(Math.ceil(gasUsed * 1.2));
  return padded > MAX_GAS_PER_EVM_CALL ? MAX_GAS_PER_EVM_CALL : padded;
}

/** The key's VTXOs an EVM tx can spend: unspent and not bound to a vault, largest first. */
export async function fetchSpendableVtxos(client: TachiClient, pubKeyHex: string): Promise<VTXOItem[]> {
  const res = await client.getAddressVtxos(pubKeyHex);
  return res.vtxos.filter((v) => !v.spent && !v.locked).sort((a, b) => b.amount - a.amount);
}

export function sumSats(vtxos: Pick<VTXOItem, "amount">[]): bigint {
  return vtxos.reduce((acc, v) => acc + BigInt(v.amount), ZERO);
}

/**
 * Pick VTXOs (largest first) until they cover `neededSats`. Returns the ids
 * picked, or null when all of them together are not enough.
 */
export function autoSelectVtxos(vtxos: Pick<VTXOItem, "id" | "amount">[], neededSats: bigint): string[] | null {
  const sorted = [...vtxos].sort((a, b) => b.amount - a.amount);
  const picked: string[] = [];
  let total = ZERO;
  for (const v of sorted) {
    if (total >= neededSats && picked.length > 0) break;
    picked.push(v.id);
    total += BigInt(v.amount);
  }
  return total >= neededSats && picked.length > 0 ? picked : null;
}

export interface CostBreakdown {
  /** Sats set aside for gas: gasLimit × gasPrice / 1000, rounded up. */
  maxGasFee: bigint;
  /** Sum of the selected input VTXOs. */
  inputsTotal: bigint;
  /** Inputs − max gas fee, returned as a change VTXO to the sender (0 → no change output). */
  change: bigint;
  /** True when the inputs cover the max gas fee. */
  covered: boolean;
}

export function costBreakdown(gasLimit: bigint, gasPrice: bigint, inputsTotal: bigint): CostBreakdown {
  const maxGasFee = maxGasFeeSats({ gasLimit, gasPrice });
  const change = inputsTotal - maxGasFee;
  return { maxGasFee, inputsTotal, change: change > ZERO ? change : ZERO, covered: change >= ZERO };
}

// ── build → sign → send → receipt ────────────────────────────────────────────

export interface EvmTxPlan {
  kind: "deploy" | "call";
  /** Sender's 32-byte x-only public key, hex. */
  pubKeyHex: string;
  /** Contract to call (calls only). */
  to?: string;
  /** Init code (deploy, constructor args appended) or calldata (call), hex. */
  data: string;
  gasLimit: bigint;
  /** Millisats per gas. */
  gasPrice: bigint;
  /** Input VTXOs to spend; they must cover the max gas fee. */
  inputs: Pick<VTXOItem, "id" | "amount">[];
  /** Nonce to sign with; fetched with getEvmNonce when omitted. */
  nonce?: bigint;
}

/** Outputs for a plan: all of the inputs beyond the max gas fee go back to the sender as change. */
export function changeOutputs(plan: EvmTxPlan): EVMTxOutput[] {
  const cost = costBreakdown(plan.gasLimit, plan.gasPrice, sumSats(plan.inputs));
  if (!cost.covered) {
    throw new Error(
      `Inputs (${cost.inputsTotal} sats) do not cover the max gas fee (${cost.maxGasFee} sats). Select more VTXOs or lower the gas limit.`,
    );
  }
  return cost.change > ZERO ? [{ owner: plan.pubKeyHex, amount: cost.change }] : [];
}

/** Build the unsigned TxDeploy / TxCall for a plan whose nonce is known. */
export function buildPlannedTx(plan: EvmTxPlan & { nonce: bigint }): EVMTx {
  const common = {
    inputs: plan.inputs.map((v) => v.id),
    outputs: changeOutputs(plan),
    pubKey: plan.pubKeyHex,
    nonce: plan.nonce,
    gasLimit: plan.gasLimit,
    gasPrice: plan.gasPrice,
  };
  if (plan.kind === "deploy") return buildDeployTx({ ...common, initCode: plan.data });
  if (!plan.to) throw new Error("A contract call needs a `to` address");
  return buildCallTx({ ...common, to: plan.to, data: plan.data });
}

/**
 * Broadcast a signed EVM tx. sendEvmTx resolves even when CheckTx rejects the
 * tx (non-zero `result.code`), so turn that into an error.
 */
export async function broadcastEvmTx(client: TachiClient, signed: EVMTx): Promise<CometRPCResponse> {
  const res = await client.sendEvmTx(signed);
  const result = res.result as { code?: number; log?: string; codespace?: string } | undefined;
  if (result?.code) {
    throw new Error(`CheckTx rejected the tx (code ${result.code}${result.codespace ? `, ${result.codespace}` : ""}): ${result.log ?? "no log"}`);
  }
  return res;
}

/** Poll getEvmReceipt until the daemon has applied the tx (it rejects until then). */
export async function waitForReceipt(
  client: TachiClient,
  hash: string,
  opts: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal; onAttempt?: (attempt: number, lastError: string) => void } = {},
): Promise<EVMReceipt> {
  const { timeoutMs = 120_000, intervalMs = 2_000, signal, onAttempt } = opts;
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 1; ; attempt++) {
    try {
      return await client.getEvmReceipt(hash);
    } catch (e) {
      const msg = errorMessage(e);
      onAttempt?.(attempt, msg);
      if (Date.now() + intervalMs > deadline) {
        throw new Error(`No receipt for ${hash} after ${Math.round(timeoutMs / 1000)}s. Last error: ${msg}`);
      }
    }
    await new Promise<void>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(new Error("Stopped waiting for the receipt"));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", stop);
        resolve();
      }, intervalMs);
      if (signal?.aborted) stop();
      else signal?.addEventListener("abort", stop, { once: true });
    });
  }
}

export type EvmStep = "nonce" | "build" | "sign" | "broadcast" | "receipt";

export interface EvmStepEvent {
  step: EvmStep;
  state: "running" | "done" | "failed";
  /** Human-readable one-liner. */
  message?: string;
  /** Data produced by the step (tx, hash, receipt …) for display. */
  detail?: unknown;
}

export interface EvmTxRun {
  nonce: bigint;
  unsigned: EVMTx;
  signed: EVMTx;
  sigHashHex: string;
  txHex: string;
  txHash: string;
  /** VTXO that receives unused gas, if any gas goes unused. */
  refundVtxoId: string;
  /** Deploys: the CREATE address, contractAddress(sender, nonce). */
  predictedContract?: string;
  broadcast: CometRPCResponse;
  receipt: EVMReceipt;
}

/** Optional wrapper around each network call, e.g. the playground's call log. */
export type CallTracker = <T>(method: string, params: unknown, fn: () => Promise<T>) => Promise<T>;

const untracked: CallTracker = (_method, _params, fn) => fn();

/**
 * The full TxDeploy / TxCall flow: nonce → build → sign (BIP-340) → broadcast
 * (CheckTx) → poll the receipt. Reports each step through `onStep`. A receipt
 * with status 0 is returned, not thrown: the tx applied and spent its inputs.
 */
export async function runEvmTx(
  client: TachiClient,
  plan: EvmTxPlan,
  signer: EVMSigner,
  opts: { onStep?: (e: EvmStepEvent) => void; track?: CallTracker; signal?: AbortSignal } = {},
): Promise<EvmTxRun> {
  const onStep = opts.onStep ?? (() => {});
  const track = opts.track ?? untracked;
  const step = async <T>(name: EvmStep, fn: () => Promise<T>, describe: (r: T) => Pick<EvmStepEvent, "message" | "detail">) => {
    onStep({ step: name, state: "running" });
    try {
      const r = await fn();
      onStep({ step: name, state: "done", ...describe(r) });
      return r;
    } catch (e) {
      onStep({ step: name, state: "failed", message: errorMessage(e) });
      throw e;
    }
  };

  const nonce = await step(
    "nonce",
    async () => plan.nonce ?? (await track("getEvmNonce", plan.pubKeyHex, () => client.getEvmNonce(plan.pubKeyHex))),
    (n) => ({ message: `nonce ${n}${plan.nonce === undefined ? " (from getEvmNonce)" : " (given)"}` }),
  );

  const unsigned = await step(
    "build",
    async () => buildPlannedTx({ ...plan, nonce }),
    (tx) => ({
      message: `${plan.kind === "deploy" ? "TxDeploy" : "TxCall"}: ${tx.inputs.length} input(s), ${tx.outputs.length} change output(s), max gas fee ${maxGasFeeSats(tx)} sats`,
      detail: tx,
    }),
  );

  const { signed, sigHashHex } = await step(
    "sign",
    async () => {
      const sigHash = await evmSigHash(unsigned);
      return { signed: await signEVMTx(unsigned, signer), sigHashHex: bytesToHex(sigHash) };
    },
    (r) => ({ message: `BIP-340 signature over sighash ${r.sigHashHex}`, detail: { sigHash: r.sigHashHex, signature: r.signed.signature } }),
  );

  const txHex = evmTxHex(signed);
  const txHash = await evmTxHash(signed);
  const refundId = await refundVtxoId(signed);
  const predictedContract = plan.kind === "deploy" ? contractAddress(evmAddressFromPubKey(plan.pubKeyHex), nonce) : undefined;

  const broadcast = await step(
    "broadcast",
    () => track("sendEvmTx", { txHash, bytes: txHex.length / 2 }, () => broadcastEvmTx(client, signed)),
    (r) => ({ message: `accepted into the mempool, tx ${txHash}`, detail: r }),
  );

  const receipt = await step(
    "receipt",
    () =>
      track("getEvmReceipt (poll)", { hash: txHash }, () =>
        waitForReceipt(client, txHash, {
          signal: opts.signal,
          onAttempt: (n) => onStep({ step: "receipt", state: "running", message: `waiting for a block… (poll ${n})` }),
        }),
      ),
    (r) => ({
      message: r.status === 1 ? `status 1, gas used ${r.gas_used}` : `status 0 (${r.error ?? "reverted"}); inputs were still spent`,
      detail: r,
    }),
  );

  return { nonce, unsigned, signed, sigHashHex, txHex, txHash, refundVtxoId: refundId, predictedContract, broadcast, receipt };
}

// ── ABI helpers ──────────────────────────────────────────────────────────────

/** Parse ABI JSON: a bare array, or a compiler/Remix artifact with an `abi` field. */
export function parseAbiJson(text: string): Abi {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error(`ABI is not valid JSON: ${errorMessage(e)}`);
  }
  const abi = Array.isArray(parsed) ? parsed : (parsed as { abi?: unknown } | null)?.abi;
  if (!Array.isArray(abi)) throw new Error("ABI must be a JSON array (or an artifact object with an `abi` array)");
  for (const [i, item] of abi.entries()) {
    if (!item || typeof item !== "object" || typeof (item as { type?: unknown }).type !== "string") {
      throw new Error(`ABI item ${i} has no "type"`);
    }
  }
  return abi as Abi;
}

/** Normalise pasted creation bytecode: accepts with/without 0x, or a Remix `{ object }` bytecode JSON. */
export function parseBytecode(text: string): Hex {
  let raw = text.trim();
  if (raw.startsWith("{")) {
    try {
      const obj = JSON.parse(raw) as { object?: unknown; bytecode?: { object?: unknown } };
      raw = String(obj.object ?? obj.bytecode?.object ?? "");
    } catch (e) {
      throw new Error(`Bytecode JSON is invalid: ${errorMessage(e)}`);
    }
  }
  const hex = with0x(raw);
  if (hex === "0x") throw new Error("Bytecode is empty");
  if (!isHex(hex)) throw new Error("Bytecode is not hex. Unlinked libraries (__$…$__ placeholders) are not supported.");
  if ((hex.length - 2) % 2 !== 0) throw new Error("Bytecode has an odd number of hex digits");
  return hex;
}

export function abiConstructor(abi: Abi): AbiConstructor | undefined {
  return abi.find((i): i is AbiConstructor => i.type === "constructor");
}

export function abiFunctions(abi: Abi): AbiFunction[] {
  return abi.filter((i): i is AbiFunction => i.type === "function");
}

export function isReadOnly(fn: AbiFunction): boolean {
  return fn.stateMutability === "view" || fn.stateMutability === "pure";
}

/** Unique key for a function, overloads included: `name(type,…)`. */
export function functionKey(fn: AbiFunction): string {
  return toFunctionSignature(fn);
}

/**
 * Convert a form value into what viem expects for `param`: integers → bigint,
 * bools, checked addresses, hex bytes; arrays and tuples as JSON.
 */
export function parseAbiValue(param: AbiParameter, raw: unknown): unknown {
  const label = param.name || param.type;
  const arrayMatch = /^(.*)\[(\d*)\]$/.exec(param.type);
  if (arrayMatch) {
    const list = typeof raw === "string" ? parseJsonValue(raw, label) : raw;
    if (!Array.isArray(list)) throw new Error(`${label}: expected a JSON array`);
    if (arrayMatch[2] && list.length !== Number(arrayMatch[2])) {
      throw new Error(`${label}: expected ${arrayMatch[2]} items, got ${list.length}`);
    }
    const inner = { ...param, type: arrayMatch[1] } as AbiParameter;
    return list.map((v) => parseAbiValue(inner, v));
  }
  if (param.type === "tuple") {
    const components = (param as { components?: readonly AbiParameter[] }).components ?? [];
    const value = typeof raw === "string" ? parseJsonValue(raw, label) : raw;
    if (Array.isArray(value)) return components.map((c, i) => parseAbiValue(c, value[i]));
    if (value && typeof value === "object") {
      const obj = value as Record<string, unknown>;
      return Object.fromEntries(components.map((c, i) => [c.name ?? String(i), parseAbiValue(c, obj[c.name ?? String(i)])]));
    }
    throw new Error(`${label}: expected a JSON array or object for the tuple`);
  }
  const untrimmed = typeof raw === "string" ? raw : raw === undefined || raw === null ? "" : String(raw);
  // Strings are passed verbatim: surrounding spaces are part of the value.
  if (param.type === "string") return untrimmed;
  const text = untrimmed.trim();
  if (/^u?int\d*$/.test(param.type)) {
    if (text === "") throw new Error(`${label}: enter an integer`);
    try {
      return BigInt(text);
    } catch {
      throw new Error(`${label}: "${text}" is not an integer (decimal or 0x hex)`);
    }
  }
  if (param.type === "bool") {
    if (text === "true" || text === "1") return true;
    if (text === "false" || text === "0") return false;
    throw new Error(`${label}: enter true or false`);
  }
  if (param.type === "address") {
    if (!isAddress(text, { strict: false })) throw new Error(`${label}: "${text}" is not a 20-byte 0x address`);
    return text;
  }
  if (param.type.startsWith("bytes")) {
    const hex = with0x(text);
    if (!isHex(hex) || (hex.length - 2) % 2 !== 0) throw new Error(`${label}: enter 0x hex bytes`);
    const size = Number(param.type.slice(5));
    if (size && (hex.length - 2) / 2 !== size) throw new Error(`${label}: expected ${size} bytes`);
    return hex;
  }
  throw new Error(`${label}: unsupported ABI type ${param.type}`);
}

function parseJsonValue(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${label}: invalid JSON (${errorMessage(e)})`);
  }
}

export function parseAbiArgs(params: readonly AbiParameter[], raw: string[]): unknown[] {
  return params.map((p, i) => parseAbiValue(p, raw[i] ?? ""));
}

/** Input placeholder for an ABI parameter. */
export function abiPlaceholder(param: AbiParameter): string {
  if (/\[\d*\]$/.test(param.type) || param.type === "tuple") return `JSON, e.g. ${param.type === "tuple" ? "[…]" : '["…"]'}`;
  if (/^u?int/.test(param.type)) return "integer (decimal or 0x)";
  if (param.type === "bool") return "true / false";
  if (param.type === "address") return "0x… (20 bytes)";
  if (param.type.startsWith("bytes")) return "0x…";
  return param.type;
}

/** Decode a function's return data. Passing the single ABI item keeps overloads unambiguous. */
export function decodeReturn(fn: AbiFunction, data: string): unknown {
  if (!isHex(data)) throw new Error("Return data is not hex");
  return decodeFunctionResult({ abi: [fn], functionName: fn.name, data });
}

/** Calldata for `fn(args)`; the single ABI item keeps overloads unambiguous. */
export function encodeCall(fn: AbiFunction, args: unknown[]): Hex {
  return encodeFunctionData({ abi: [fn], functionName: fn.name, args });
}

/** Init code: creation bytecode with the ABI-encoded constructor args appended. */
export function encodeDeploy(abi: Abi, bytecode: Hex, args: unknown[]): Hex {
  return encodeDeployData({ abi, bytecode, args });
}

export interface DecodedLog {
  address: string;
  eventName?: string;
  args?: unknown;
  /** Set when no event in the ABI matched the log. */
  raw?: EVMLog;
}

/** Decode receipt / evmCall logs with the ABI; logs no event matches are returned raw. */
export function decodeLogs(abi: Abi, logs: EVMLog[]): DecodedLog[] {
  return logs.map((log) => {
    try {
      const decoded = decodeEventLog({
        abi,
        data: log.data as Hex,
        topics: log.topics as [Hex, ...Hex[]],
      });
      return { address: log.address, eventName: decoded.eventName, args: decoded.args };
    } catch {
      return { address: log.address, raw: log };
    }
  });
}

export interface DecodedRevert {
  errorName: string;
  args?: readonly unknown[];
}

/**
 * Decode revert data with the ABI's custom errors (plus the built-in
 * Error(string) and Panic(uint256)). Null when there is no revert data or
 * nothing matches.
 */
export function decodeRevert(abi: Abi, data: string | undefined): DecodedRevert | null {
  if (!data || data === "0x" || !isHex(data)) return null;
  try {
    const decoded = decodeErrorResult({ abi, data: data as Hex });
    return { errorName: decoded.errorName, args: decoded.args };
  } catch {
    return null;
  }
}

// ── saved contracts ──────────────────────────────────────────────────────────

/** A deployed (or imported) contract remembered per network in localStorage. */
export interface SavedContract {
  address: string;
  name: string;
  abi: Abi;
  /** Deploy tx hash, when deployed from the playground. */
  txHash?: string;
  savedAt: number;
}

export function parseSavedContracts(json: string): SavedContract[] {
  try {
    const list: unknown = JSON.parse(json);
    if (!Array.isArray(list)) return [];
    return list.filter(
      (c): c is SavedContract =>
        !!c && typeof c === "object" && typeof (c as SavedContract).address === "string" && Array.isArray((c as SavedContract).abi),
    );
  } catch {
    return [];
  }
}

// ── JSON ⇄ EVMTx for the low-level cards ─────────────────────────────────────

/**
 * Accepts a bigint as a JSON number, a decimal/0x string, or the "123n" form
 * the playground's JSON view prints.
 */
export function toBigIntLoose(v: unknown, field: string): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === "string" && /^(0x[0-9a-f]+|\d+)n?$/i.test(v.trim())) return BigInt(v.trim().replace(/n$/, ""));
  throw new Error(`${field} must be an integer (number, "123", "123n" or "0x…")`);
}

function bytesField(v: unknown, field: string): Uint8Array {
  if (typeof v !== "string") throw new Error(`${field} must be a hex string`);
  try {
    return hexToBytes(v);
  } catch {
    throw new Error(`${field} is not valid hex`);
  }
}

/**
 * Rebuild an EVMTx from its JSON form (as the playground prints one: bytes as
 * 0x hex, bigints as "123n"), so a built or signed tx can be pasted between
 * cards.
 */
export function evmTxFromJson(value: unknown): EVMTx {
  if (!value || typeof value !== "object") throw new Error("Expected a tx object");
  const o = value as Record<string, unknown>;
  const type = Number(o.type);
  if (type !== 8 && type !== 9) throw new Error("type must be 8 (TX_DEPLOY) or 9 (TX_CALL)");
  if (!Array.isArray(o.inputs)) throw new Error("inputs must be an array of VTXO ids");
  const outputs = o.outputs === undefined ? [] : o.outputs;
  if (!Array.isArray(outputs)) throw new Error("outputs must be an array");
  return {
    type: type as EVMTx["type"],
    inputs: o.inputs.map((id, i) => bytesField(id, `inputs[${i}]`)),
    outputs: outputs.map((out: unknown, i) => {
      const r = (out ?? {}) as Record<string, unknown>;
      return { owner: bytesField(r.owner, `outputs[${i}].owner`), amount: toBigIntLoose(r.amount, `outputs[${i}].amount`) };
    }),
    pubKey: bytesField(o.pubKey, "pubKey"),
    nonce: toBigIntLoose(o.nonce, "nonce"),
    gasLimit: toBigIntLoose(o.gasLimit, "gasLimit"),
    gasPrice: o.gasPrice === undefined ? MIN_GAS_PRICE : toBigIntLoose(o.gasPrice, "gasPrice"),
    to: o.to === undefined ? new Uint8Array(20) : bytesField(o.to, "to"),
    data: o.data === undefined ? new Uint8Array(0) : bytesField(o.data, "data"),
    signature: o.signature === undefined || o.signature === null || o.signature === "" ? undefined : bytesField(o.signature, "signature"),
  };
}

/** Parse VTXO ids from a JSON array or a comma/whitespace separated list. */
export function parseIdList(raw: string): string[] {
  const text = raw.trim();
  if (text.startsWith("[")) {
    const list = parseJsonValue(text, "inputs");
    if (!Array.isArray(list) || !list.every((x) => typeof x === "string")) throw new Error("inputs must be a JSON array of hex strings");
    return list;
  }
  return text.split(/[\s,]+/).filter(Boolean);
}

/** Parse `[{ owner, amount }]` outputs, amounts in sats (bigint-loose). */
export function parseOutputs(value: unknown): EVMTxOutput[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("outputs must be a JSON array of { owner, amount }");
  return value.map((o: unknown, i) => {
    const r = (o ?? {}) as Record<string, unknown>;
    if (typeof r.owner !== "string") throw new Error(`outputs[${i}].owner must be a 32-byte x-only key in hex`);
    return { owner: r.owner, amount: toBigIntLoose(r.amount, `outputs[${i}].amount`) };
  });
}
