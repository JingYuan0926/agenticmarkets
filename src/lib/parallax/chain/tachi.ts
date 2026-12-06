/**
 * ChainClient for Tachi (EVM on Bitcoin Signet). Browser-safe.
 *
 * Every TxDeploy/TxCall spends the sender's VTXOs: inputs cover the change outputs plus
 * maxGasFeeSats(gasLimit, gasPrice); unused gas comes back as a refund VTXO once the block
 * commits. Sends for one key are therefore serialized, and each send waits until its change and
 * refund VTXOs are visible before the next one selects inputs.
 */
import {
  MAX_GAS_PER_EVM_CALL,
  MIN_GAS_PRICE,
  TachiClient,
  buildCallTx,
  buildDeployTx,
  evmTxHash,
  evmTxHex,
  gasFeeSats,
  maxGasFeeSats,
  refundVtxoId,
  signEVMTx,
  vtxoId,
  type EVMReceipt,
  type EVMTx,
  type VTXOItem,
} from "@tachibtc/tachi-sdk-ts";
import { schnorr } from "@noble/curves/secp256k1.js";
import { getAddress, hexToBigInt, zeroAddress, type Address, type Hex } from "viem";
import { NETWORKS, TACHI_CHAIN_ID, explorerTx } from "../config";
import { evmAddressFromXOnly, parseSecretKey, tachiAddressFromXOnly, xOnlyPublicKey } from "../signer";
import type { ChainClient, TxResult } from "../types";
import { ParallaxRevertError, decodeRevert } from "./errors";

/**
 * In the browser, the signet RPC refuses broadcasts (its CORS allows only the explorer's origin),
 * so broadcasts go through this app's /api/tachi-broadcast route. Every other call goes direct.
 */
function browserSafeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (typeof window !== "undefined") {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const m = /\/tachi_txBroadcast(Sync|Async)(?:[?#]|$)/.exec(url);
    if (m) return globalThis.fetch(`/api/tachi-broadcast?mode=${m[1].toLowerCase()}`, init);
  }
  return globalThis.fetch(input, init);
}

export interface TachiChainOptions {
  rpcUrl?: string;
  /** 32-byte BIP-340 secret key hex; omit for a read-only client. */
  secretKeyHex?: string;
  /** Millisats per gas (default MIN_GAS_PRICE = 1). */
  gasPrice?: bigint;
  receiptTimeoutMs?: number;
  vtxoTimeoutMs?: number;
  pollIntervalMs?: number;
  fetch?: typeof globalThis.fetch;
}

export interface SpendableVtxo {
  id: string;
  amount: bigint;
}

export interface SignedTachiTx {
  tx: EVMTx;
  /** Wire hex (no 0x), as broadcast / validateTransaction take it. */
  hex: string;
  hash: Hex;
  maxGasFee: bigint;
  change: bigint;
}

const GAS_HEADROOM_NUM = BigInt(125);
const GAS_HEADROOM_DEN = BigInt(100);
// EIP-150 (63/64 forwarding) and refund accounting can need a little more than the measured gas.
const GAS_EXTRA = BigInt(10_000);
const ZERO = BigInt(0);

// TIMESTAMP PUSH0 MSTORE PUSH1 0x20 PUSH0 RETURN: simulating this "deploy" returns block.timestamp.
const TIMESTAMP_INIT_CODE = "0x425f5260205ff3";

/** Per-key send queues and locally spent VTXOs, shared by every client instance in this runtime. */
const sendQueues = new Map<string, Promise<void>>();
const locallySpent = new Map<string, Set<string>>();

function runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = sendQueues.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  sendQueues.set(key, tail);
  void tail.then(() => {
    if (sendQueues.get(key) === tail) sendQueues.delete(key);
  });
  return run;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function strip0x(hex: string): string {
  return hex.startsWith("0x") ? hex.slice(2) : hex;
}

function with0x(hex: string): Hex {
  return (hex.startsWith("0x") ? hex : `0x${hex}`) as Hex;
}

/** Gas limit from a simulated gas_used: ×1.25 plus a fixed margin, capped at Tachi's 1,000,000. */
export function sizeGasLimit(simulatedGasUsed: number | bigint): bigint {
  const used = BigInt(simulatedGasUsed);
  const sized = (used * GAS_HEADROOM_NUM + GAS_HEADROOM_DEN - BigInt(1)) / GAS_HEADROOM_DEN + GAS_EXTRA;
  return sized > MAX_GAS_PER_EVM_CALL ? MAX_GAS_PER_EVM_CALL : sized;
}

/**
 * Smallest set of VTXOs covering `needed` sats: the smallest single VTXO that covers it if one
 * exists, otherwise the largest ones first until covered. Null when the total is insufficient.
 */
export function selectVtxos(vtxos: SpendableVtxo[], needed: bigint): SpendableVtxo[] | null {
  const ascending = [...vtxos].sort((a, b) => (a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : a.id.localeCompare(b.id)));
  const single = ascending.find((v) => v.amount >= needed);
  if (single) return [single];
  const picked: SpendableVtxo[] = [];
  let total = ZERO;
  for (const v of ascending.reverse()) {
    picked.push(v);
    total += v.amount;
    if (total >= needed) return picked;
  }
  return null;
}

function isReceiptPending(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /no evm receipt/i.test(message) || /not found/i.test(message);
}

export class TachiChainClient implements ChainClient {
  readonly network = "signet" as const;
  readonly chainId = TACHI_CHAIN_ID;
  readonly address?: Address;
  /** x-only public key hex (no 0x): the Tachi account that owns the VTXOs. */
  readonly pubKey?: string;
  /** tb1p… taproot address of the key, for the faucet and the explorer. */
  readonly tachiAddress?: string;
  readonly rpc: TachiClient;

  private readonly secretKey?: Uint8Array;
  private readonly gasPrice: bigint;
  private readonly receiptTimeoutMs: number;
  private readonly vtxoTimeoutMs: number;
  private readonly pollIntervalMs: number;

  constructor(options: TachiChainOptions = {}) {
    const fetchImpl = options.fetch ?? browserSafeFetch;
    this.rpc = new TachiClient({ baseUrl: options.rpcUrl ?? NETWORKS.signet.rpcUrl, fetch: fetchImpl });
    this.gasPrice = options.gasPrice ?? MIN_GAS_PRICE;
    this.receiptTimeoutMs = options.receiptTimeoutMs ?? 120_000;
    this.vtxoTimeoutMs = options.vtxoTimeoutMs ?? 60_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_500;
    if (options.secretKeyHex) {
      this.secretKey = parseSecretKey(options.secretKeyHex);
      this.pubKey = xOnlyPublicKey(this.secretKey);
      this.address = evmAddressFromXOnly(this.pubKey);
      this.tachiAddress = tachiAddressFromXOnly(this.pubKey);
    }
  }

  // ── reads ──────────────────────────────────────────────────────────────────

  async call(to: Address, data: Hex): Promise<Hex> {
    const res = await this.rpc.evmCall({ from: this.address ?? zeroAddress, to, data });
    if (res.status !== 1) {
      throw new ParallaxRevertError(decodeRevert(res.return_data) ?? res.error ?? "execution failed", `call to ${to}`);
    }
    return with0x(res.return_data || "0x");
  }

  async now(): Promise<bigint> {
    const res = await this.rpc.evmCall({ data: TIMESTAMP_INIT_CODE });
    if (res.status !== 1 || !res.return_data) throw new Error(`Could not read Tachi block time: ${res.error ?? "no data"}`);
    return hexToBigInt(with0x(res.return_data));
  }

  async getReceipt(hash: Hex): Promise<TxResult | null> {
    try {
      return this.toTxResult(hash, await this.rpc.getEvmReceipt(strip0x(hash)));
    } catch (err) {
      if (isReceiptPending(err)) return null;
      throw err;
    }
  }

  /** Unspent, unlocked VTXOs of this key, minus any this runtime has just spent. */
  async spendableVtxos(): Promise<SpendableVtxo[]> {
    const pubKey = this.requirePubKey();
    const { vtxos } = await this.rpc.getAddressVtxos(pubKey);
    const pending = locallySpent.get(pubKey);
    const listedUnspent = new Set<string>();
    const spendable: SpendableVtxo[] = [];
    for (const v of vtxos as VTXOItem[]) {
      if (v.spent || v.locked || v.amount <= 0) continue;
      const id = v.id.toLowerCase();
      listedUnspent.add(id);
      if (pending?.has(id)) continue;
      spendable.push({ id, amount: BigInt(v.amount) });
    }
    // Once the node stops listing a VTXO as unspent, our local record of spending it is redundant.
    if (pending) for (const id of [...pending]) if (!listedUnspent.has(id)) pending.delete(id);
    return spendable;
  }

  async balanceSats(): Promise<bigint> {
    return (await this.spendableVtxos()).reduce((sum, v) => sum + v.amount, ZERO);
  }

  // ── writes ─────────────────────────────────────────────────────────────────

  /**
   * Build and sign a TxCall (or TxDeploy when `to` is undefined) spending `inputs`, with the change
   * back to this key. Does not broadcast.
   */
  async signTx(params: {
    to: Address | undefined;
    data: Hex;
    gasLimit: bigint;
    nonce: bigint;
    inputs: SpendableVtxo[];
  }): Promise<SignedTachiTx> {
    const secretKey = this.requireSecretKey();
    const pubKey = this.requirePubKey();
    const maxGasFee = maxGasFeeSats({ gasLimit: params.gasLimit, gasPrice: this.gasPrice });
    const inputTotal = params.inputs.reduce((sum, v) => sum + v.amount, ZERO);
    const change = inputTotal - maxGasFee;
    if (change < ZERO) throw new Error(`Inputs (${inputTotal} sats) do not cover the gas reserve (${maxGasFee} sats)`);
    const common = {
      inputs: params.inputs.map((v) => v.id),
      outputs: change > ZERO ? [{ owner: pubKey, amount: change }] : [],
      pubKey,
      nonce: params.nonce,
      gasLimit: params.gasLimit,
      gasPrice: this.gasPrice,
    };
    const unsigned = params.to ? buildCallTx({ ...common, to: params.to, data: params.data }) : buildDeployTx({ ...common, initCode: params.data });
    const tx = await signEVMTx(unsigned, (sigHash) => schnorr.sign(sigHash, secretKey));
    return { tx, hex: evmTxHex(tx), hash: with0x(await evmTxHash(tx)), maxGasFee, change };
  }

  /**
   * Send a call (or deploy) and wait for its receipt. Without `opts.gasLimit` the call is simulated
   * first and a revert throws ParallaxRevertError without spending anything; with an explicit
   * gasLimit the transaction is broadcast regardless, so a revert lands on-chain (status "reverted").
   */
  send(to: Address | undefined, data: Hex, opts?: { gasLimit?: bigint }): Promise<TxResult> {
    const pubKey = this.requirePubKey();
    return runExclusive(pubKey, () => this.sendNow(to, data, opts?.gasLimit));
  }

  private async sendNow(to: Address | undefined, data: Hex, explicitGasLimit?: bigint): Promise<TxResult> {
    const pubKey = this.requirePubKey();
    const context = to ? `call to ${to}` : "deploy";

    let gasLimit = explicitGasLimit;
    if (gasLimit === undefined) {
      const sim = await this.rpc.evmCall({ from: this.address, to, data });
      if (sim.status !== 1) throw new ParallaxRevertError(decodeRevert(sim.return_data) ?? sim.error ?? "execution failed", context);
      if (BigInt(sim.gas_used) > MAX_GAS_PER_EVM_CALL) {
        throw new Error(`${context} needs ${sim.gas_used} gas, above Tachi's per-tx cap of ${MAX_GAS_PER_EVM_CALL}`);
      }
      gasLimit = sizeGasLimit(sim.gas_used);
    }
    if (gasLimit > MAX_GAS_PER_EVM_CALL) throw new Error(`gasLimit ${gasLimit} exceeds Tachi's cap of ${MAX_GAS_PER_EVM_CALL}`);

    const needed = maxGasFeeSats({ gasLimit, gasPrice: this.gasPrice });
    const vtxos = await this.spendableVtxos();
    const inputs = selectVtxos(vtxos, needed);
    if (!inputs) {
      const have = vtxos.reduce((sum, v) => sum + v.amount, ZERO);
      throw new Error(
        `Not enough Tachi signet sats for ${this.tachiAddress}: need ${needed} for gas, ${have} spendable. Fund it from https://faucet.tachibtc.com/signet`,
      );
    }

    const nonce = await this.rpc.getEvmNonce(pubKey);
    const signed = await this.signTx({ to, data, gasLimit, nonce, inputs });
    const broadcast = (await this.rpc.sendEvmTx(signed.tx)) as {
      result?: { code?: number; log?: string };
      error?: { message?: string; data?: string };
    };
    if (broadcast.error) throw new Error(`Tachi rejected the transaction: ${broadcast.error.data ?? broadcast.error.message ?? "unknown error"}`);
    const code = broadcast.result?.code ?? 0;
    if (code !== 0) throw new Error(`Tachi rejected the transaction (code ${code}): ${broadcast.result?.log ?? ""}`);

    const spent = locallySpent.get(pubKey) ?? new Set<string>();
    for (const v of inputs) spent.add(v.id);
    locallySpent.set(pubKey, spent);

    const receipt = await this.waitForReceipt(signed.hash);
    await this.waitForOwnOutputs(signed, receipt);
    return this.toTxResult(signed.hash, receipt);
  }

  private async waitForReceipt(hash: Hex): Promise<EVMReceipt> {
    const deadline = Date.now() + this.receiptTimeoutMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
      try {
        return await this.rpc.getEvmReceipt(strip0x(hash));
      } catch (err) {
        lastError = err;
        if (!isReceiptPending(err) && !/timed out|fetch failed|50\d/i.test(String((err as Error)?.message))) throw err;
      }
      await sleep(this.pollIntervalMs);
    }
    const detail = lastError instanceof Error ? ` (last: ${lastError.message})` : "";
    throw new Error(`No receipt for Tachi tx ${hash} after ${this.receiptTimeoutMs / 1000}s${detail}`);
  }

  /** Waits until the change and refund VTXOs of `signed` are listed, so the next send can spend them. */
  private async waitForOwnOutputs(signed: SignedTachiTx, receipt: EVMReceipt): Promise<void> {
    const pubKey = this.requirePubKey();
    const expected: string[] = [];
    if (signed.change > ZERO) expected.push((await vtxoId(signed.tx, 0)).toLowerCase());
    const refund = signed.maxGasFee - gasFeeSats(BigInt(receipt.gas_used), this.gasPrice);
    if (refund > ZERO) expected.push((await refundVtxoId(signed.tx)).toLowerCase());
    if (expected.length === 0) return;

    const deadline = Date.now() + this.vtxoTimeoutMs;
    while (Date.now() < deadline) {
      const { vtxos } = await this.rpc.getAddressVtxos(pubKey);
      const unspent = new Set(vtxos.filter((v) => !v.spent).map((v) => v.id.toLowerCase()));
      if (expected.every((id) => unspent.has(id))) return;
      await sleep(this.pollIntervalMs);
    }
    // The tx itself succeeded; a slow indexer only delays coin selection, so don't fail the send.
    console.warn(`[parallax] Tachi change/refund VTXOs for ${signed.hash} not visible after ${this.vtxoTimeoutMs / 1000}s`);
  }

  private toTxResult(hash: Hex, receipt: EVMReceipt): TxResult {
    const status = receipt.status === 1 ? "success" : "reverted";
    return {
      hash: with0x(hash),
      status,
      gasUsed: BigInt(receipt.gas_used),
      logs: (receipt.logs ?? []).map((log) => ({
        address: getAddress(log.address),
        topics: log.topics.map(with0x),
        data: with0x(log.data || "0x"),
      })),
      contractAddress: receipt.contract_address ? getAddress(receipt.contract_address) : undefined,
      error: status === "reverted" ? (decodeRevert(receipt.return_data) ?? receipt.error ?? "execution failed") : undefined,
      explorerUrl: explorerTx("signet", hash) ?? undefined,
    };
  }

  private requireSecretKey(): Uint8Array {
    if (!this.secretKey) throw new Error("This Tachi client is read-only (no secret key)");
    return this.secretKey;
  }

  private requirePubKey(): string {
    if (!this.pubKey) throw new Error("This Tachi client is read-only (no secret key)");
    return this.pubKey;
  }
}
