import {
  toBytes,
  type BitcoinRPCResponse,
  type CometRPCResponse,
  type EVMCallResult,
  type EVMReceipt,
  type EVMTx,
  type ListTransactionItem,
  type RefundTx,
  type TachiClient,
  type TxValidateResponse,
} from "@tachibtc/tachi-sdk-ts";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { Badge } from "../_components/ui";
import type { FieldSpec, FieldValues, MethodSpec } from "../_components/MethodRunner";
import type { PlaygroundContext } from "./store";
import { strip0x } from "./format";
import {
  explorerAddressUrl,
  explorerContractUrl,
  explorerEpochUrl,
  explorerTxUrl,
  explorerVtxoUrl,
  type NetworkConfig,
} from "./networks";

/**
 * Specs for every TachiClient (tachi-sdk-ts) method, grouped as the Node RPC
 * section shows them. Defaults come from live chain data (`RpcSamples`) so
 * every card can be run as-is against the selected network.
 */

// ── live samples ─────────────────────────────────────────────────────────────

export interface RpcSamples {
  rpcUrl: string;
  height: number;
  epoch: number;
  recentTxs: ListTransactionItem[];
  /** Newest transaction: hash, epoch and raw hex (for decode/validate). */
  tx?: { hash: string; epoch: number; hex?: string; firstVtxoIn?: string };
  /** An x-only pubkey that recently transacted (fast address-scoped lookups). */
  account?: string;
  vtxo?: { id: string; owner: string };
  evm?: { txHash: string; contract?: string };
}

/** The daemon's receipt also carries the called contract as `to` (not in the SDK's EVMReceipt type). */
type ReceiptWithTo = EVMReceipt & { to?: string };

/** Fetch the latest height/epoch, a few recent txs, a VTXO, and an EVM contract if one was recently used. */
export async function loadRpcSamples(client: TachiClient, rpcUrl: string): Promise<RpcSamples> {
  const [stats, recent, vtxos] = await Promise.all([
    client.getStats(),
    client.listTransactions({ pageSize: 5 }),
    client.listVtxos({ page_size: 1 }),
  ]);
  const newest = recent.transactions[0];
  const evmTx = recent.transactions.find((t) => t.type.startsWith("evm_"));
  const [raw, receipt] = await Promise.allSettled([
    newest ? client.getRawTransaction(newest.tx_hash) : Promise.reject(new Error("no tx")),
    evmTx ? client.getEvmReceipt(evmTx.tx_hash) : Promise.reject(new Error("no evm tx")),
  ]);
  const vtxo = vtxos.vtxos[0];
  const rec = receipt.status === "fulfilled" ? (receipt.value as ReceiptWithTo) : undefined;
  return {
    rpcUrl,
    height: stats.height,
    epoch: stats.current_epoch,
    recentTxs: recent.transactions,
    tx: newest && {
      hash: newest.tx_hash,
      epoch: newest.epoch,
      hex: raw.status === "fulfilled" ? raw.value.hex : undefined,
      firstVtxoIn: newest.vin[0]?.vtxo_id,
    },
    account: newest?.vout[0]?.owner ?? vtxo?.owner,
    vtxo: vtxo && { id: vtxo.id, owner: vtxo.owner },
    evm: evmTx && { txHash: evmTx.tx_hash, contract: rec?.contract_address ?? rec?.to },
  };
}

// ── helpers ──────────────────────────────────────────────────────────────────

type Tone = "green" | "red" | "yellow";

/** One-line verdict shown above the raw JSON for calls whose failure hides inside a 200. */
function verdict(tone: Tone, label: string, detail?: string): ReactNode {
  return createElement(
    "div",
    { className: "flex flex-wrap items-baseline gap-2 text-xs" },
    // Children go in the rest argument (lint rule), which createElement's typing cannot see as Badge's required prop.
    createElement(Badge, { tone } as ComponentProps<typeof Badge>, label),
    detail ? createElement("span", { className: "break-all font-mono text-zinc-300" }, detail) : null,
  );
}

type Link = { label: string; href: string };

function link(label: string, href: string | null): Link[] {
  return href ? [{ label, href }] : [];
}

const str = (v: FieldValues, k: string) => v[k] as string | undefined;
const num = (v: FieldValues, k: string) => v[k] as number | undefined;
const reqStr = (v: FieldValues, k: string) => v[k] as string;
const reqNum = (v: FieldValues, k: string) => v[k] as number;

const pageFields = (pageSize = "10"): FieldSpec[] => [
  { name: "page", type: "number", placeholder: "1", help: "1-based page" },
  { name: "page_size", type: "number", defaultValue: pageSize, help: "max 100" },
];

const accountField = (s: RpcSamples | null, name = "address", label = "address"): FieldSpec => ({
  name,
  label,
  required: true,
  prefill: "address",
  defaultValue: s?.account,
  placeholder: "tb1p… or 32-byte x-only pubkey hex",
  help: "Taproot address (tb1p…/bcrt1p…) or public key hex (32 or 33 bytes).",
});

const txHashField = (defaultValue: string | undefined, label = "hash"): FieldSpec => ({
  name: "hash",
  label,
  required: true,
  defaultValue,
  placeholder: "64-char tx hash (pick one from Live samples above)",
});

const txHexField = (s: RpcSamples | null, withDefault: boolean): FieldSpec => ({
  name: "tx",
  label: "tx hex",
  type: "textarea",
  required: true,
  defaultValue: withDefault ? s?.tx?.hex : undefined,
  placeholder: "Hex-encoded Tachi transaction (no 0x prefix; a leading 0x is stripped)",
});

// The daemon rejects a request carrying both selectors, and height is prefilled,
// so a typed hash wins over the prefilled height.
function blockSelector(v: FieldValues) {
  const hash = str(v, "hash");
  return hash ? { hash } : { height: num(v, "height") };
}

function epochSelector(v: FieldValues) {
  const hash = str(v, "hash");
  return hash ? { hash } : { id: num(v, "id") };
}

function cometOutcome(result: unknown, mode: "sync" | "async"): ReactNode {
  const r = (result as CometRPCResponse<{ code?: number; log?: string; hash?: string } | undefined>).result;
  if (!r || typeof r.code !== "number") return verdict("yellow", "no result.code", "inspect the raw response below");
  if (r.code !== 0) return verdict("red", `rejected (code ${r.code})`, r.log || undefined);
  return mode === "sync"
    ? verdict("green", "accepted by CheckTx", `hash ${r.hash ?? "?"}: in the mempool, not yet in a block`)
    : verdict("yellow", "queued", "CheckTx has not run yet: check the tx with getTransaction or tachi_txStatus");
}

/** Accepts the JSON a playground JsonView shows for an EVMTx (hex bytes, "123n" bigints). */
function evmTxFromJson(json: unknown): EVMTx {
  if (!json || typeof json !== "object") throw new Error("tx must be a JSON object");
  const o = json as Record<string, unknown>;
  const big = (k: string, v: unknown) => {
    if (typeof v === "number" || typeof v === "bigint") return BigInt(v);
    if (typeof v === "string") return BigInt(v.replace(/n$/, ""));
    throw new Error(`${k} must be an integer (number, "123" or "123n")`);
  };
  // encodeEVMTx writes these fields without length prefixes, so a wrong size would shift the whole payload.
  const bytes = (k: string, v: unknown, len?: number) => {
    if (typeof v !== "string") throw new Error(`${k} must be a hex string`);
    const b = toBytes(v, k);
    if (len !== undefined && b.length !== len) throw new Error(`${k} must be ${len} bytes, got ${b.length}`);
    return b;
  };
  const type = Number(o.type);
  if (type !== 8 && type !== 9) throw new Error("type must be 8 (TxDeploy) or 9 (TxCall)");
  if (!Array.isArray(o.inputs)) throw new Error("inputs must be an array of VTXO id hex strings");
  if (o.signature === undefined) throw new Error("signature is missing: sign the tx first (SatVM / EVM section)");
  const outputs: unknown[] = Array.isArray(o.outputs) ? o.outputs : [];
  return {
    type,
    inputs: o.inputs.map((x, i) => bytes(`inputs[${i}]`, x, 32)),
    outputs: outputs.map((x, i) => {
      const out = (x ?? {}) as { owner?: unknown; amount?: unknown };
      return { owner: bytes(`outputs[${i}].owner`, out.owner, 32), amount: big(`outputs[${i}].amount`, out.amount) };
    }),
    pubKey: bytes("pubKey", o.pubKey, 32),
    nonce: big("nonce", o.nonce),
    gasLimit: big("gasLimit", o.gasLimit),
    gasPrice: big("gasPrice", o.gasPrice ?? 1),
    // A deploy carries 20 zero bytes in `to`.
    to: type === 8 && o.to === undefined ? new Uint8Array(20) : bytes("to", o.to, 20),
    data: bytes("data", o.data ?? ""),
    signature: bytes("signature", o.signature, 64),
  };
}

const REFUND_TEMPLATE: RefundTx = {
  version: 2,
  locktime: 0,
  inputs: [
    {
      prevout: { hash: "<funding txid>", index: 0 },
      sequence: 4294967293,
      witnessUtxo: { value: 0, script: "<vault output script hex>" },
      tapLeafScript: [{ leafVersion: 192, script: "<leaf script hex>", controlBlock: "<control block hex>" }],
      tapInternalKey: "<x-only internal key hex>",
      sighashType: 0,
    },
  ],
  outputs: [{ value: 0, script: "<destination script hex>" }],
  userSig: "<user schnorr signature hex>",
};

// ── groups ───────────────────────────────────────────────────────────────────

export interface RpcGroup {
  title: string;
  description?: string;
  specs: MethodSpec[];
}

export function rpcGroups(s: RpcSamples | null): RpcGroup[] {
  const heightDefault = s ? String(s.height) : undefined;
  const heightPlaceholder = s ? `latest: ${s.height}` : "block height";
  const net = (ctx: PlaygroundContext): NetworkConfig => ctx.network;

  return [
    {
      title: "Node & network",
      description: "Liveness, identity, sync and chain-wide counters. All amounts are integer satoshis.",
      specs: [
        { name: "getHealth", signature: "GET /health", description: "Liveness probe: daemon status and validator count.", run: (_v, { client }) => client.getHealth() },
        { name: "getStatus", signature: "GET /tachi_status", description: "CometBFT node info, sync status and latest block.", run: (_v, { client }) => client.getStatus() },
        { name: "getNodeInfo", signature: "GET /tachi_nodeInfo", description: "Node identity, version, sync status, peer count (the daemon also lists runtime features such as evm).", run: (_v, { client }) => client.getNodeInfo() },
        { name: "getNetInfo", signature: "GET /tachi_netInfo", description: "Listening addresses and per-peer connection info (CometBFT).", run: (_v, { client }) => client.getNetInfo() },
        { name: "getPeerInfo", signature: "GET /tachi_peerInfo", description: "This node's libp2p peer id, public key and addresses.", run: (_v, { client }) => client.getPeerInfo() },
        { name: "getConsensusState", signature: "GET /tachi_consensusState", description: "Full CometBFT consensus state dump (round, votes).", run: (_v, { client }) => client.getConsensusState() },
        {
          name: "getStats",
          signature: "GET /tachi_stats",
          description: "Height, current epoch, supply (sats), VTXO and tx counters.",
          run: (_v, { client }) => client.getStats(),
          links: (r, _v, ctx) => link(`epoch ${(r as { current_epoch: number }).current_epoch}`, explorerEpochUrl(net(ctx), (r as { current_epoch: number }).current_epoch)),
        },
        { name: "getSupply", signature: "GET /tachi_supply", description: "Total supply in sats and the VTXO count backing it.", run: (_v, { client }) => client.getSupply() },
        {
          name: "getFeeEstimate",
          signature: "GET /tachi_feeEstimate",
          description: "Recommended / average / minimum fee in sats over recent blocks. For a per-type or EVM-gas quote use the tachi_feeEstimate preset in Raw daemon request.",
          run: (_v, { client }) => client.getFeeEstimate(),
        },
        {
          name: "search",
          signature: "GET /tachi_search?q=",
          description: "Resolve a free-form query. Narrow on `type` (block, tx, address, vtxo) before using `result`.",
          fields: [{ name: "q", required: true, defaultValue: heightDefault, placeholder: "height, block/tx hash, address or VTXO id" }],
          run: (v, { client }) => client.search(reqStr(v, "q")),
        },
      ],
    },
    {
      title: "Validators",
      specs: [
        { name: "getValidators", signature: "GET /tachi_validators", description: "Bootstrap registry merged with KDHT-discovered validators.", run: (_v, { client }) => client.getValidators() },
        { name: "getValidatorCount", signature: "GET /tachi_validators/count", description: "Registry-only count: lower than the live network. Use getValidators().count for the merged view.", run: (_v, { client }) => client.getValidatorCount() },
        { name: "getLiveValidators", signature: "GET /tachi_validators/live", description: "Validators whose peers are connected over the overlay network right now.", run: (_v, { client }) => client.getLiveValidators() },
        {
          name: "waitForValidatorsReady",
          signature: "GET /tachi_validators/ready?expected=",
          description: "Long-polls until `expected` validators registered (daemon gives up at 60 s). The client's own timeout is 30 s, so a long wait surfaces as a client timeout.",
          fields: [{ name: "expected", type: "number", defaultValue: "1", help: "SDK default is 2" }],
          run: (v, { client }) => client.waitForValidatorsReady(num(v, "expected")),
        },
        { name: "getValidatorsPower", signature: "GET /tachi_validatorsPower", description: "Voting power distribution (CometBFT validators).", run: (_v, { client }) => client.getValidatorsPower() },
      ],
    },
    {
      title: "Blocks & epochs",
      description: s ? `Prefilled with the latest height (${s.height}) and epoch (${s.epoch}). Signet closes one epoch per block.` : undefined,
      specs: [
        {
          name: "getBlockByHeight",
          signature: "GET /tachi_block?height=",
          description: "Block at a height, with its transactions.",
          fields: [{ name: "height", type: "number", required: true, defaultValue: heightDefault, placeholder: heightPlaceholder }],
          run: (v, { client }) => client.getBlockByHeight(reqNum(v, "height")),
          links: (r, _v, ctx) => link(`epoch ${(r as { epoch: number }).epoch}`, explorerEpochUrl(net(ctx), (r as { epoch: number }).epoch)),
        },
        {
          name: "getBlock",
          signature: "GET /tachi_getBlock?height=|hash=",
          description: "Block by height or hash. The daemon takes exactly one: a hash, when given, is sent instead of the height.",
          fields: [
            { name: "height", type: "number", defaultValue: heightDefault, placeholder: heightPlaceholder },
            { name: "hash", placeholder: "block hash (overrides height)" },
          ],
          run: (v, { client }) => client.getBlock(blockSelector(v)),
          links: (r, _v, ctx) => link(`epoch ${(r as { epoch: number }).epoch}`, explorerEpochUrl(net(ctx), (r as { epoch: number }).epoch)),
        },
        {
          name: "getBlockHash",
          signature: "GET /tachi_getBlockHash?height=",
          fields: [{ name: "height", type: "number", required: true, defaultValue: heightDefault, placeholder: heightPlaceholder }],
          run: (v, { client }) => client.getBlockHash(reqNum(v, "height")),
        },
        {
          name: "getBlockHeader",
          signature: "GET /tachi_getBlockHeader?height=|hash=",
          description: "Header only (no transaction bodies), by height or hash. A hash, when given, is sent instead of the height.",
          fields: [
            { name: "height", type: "number", defaultValue: heightDefault, placeholder: heightPlaceholder },
            { name: "hash", placeholder: "block hash (overrides height)" },
          ],
          run: (v, { client }) => client.getBlockHeader(blockSelector(v)),
        },
        {
          name: "listBlocks",
          signature: "GET /tachi_listBlocks?page=&page_size=",
          description: "Newest first.",
          fields: pageFields(),
          run: (v, { client }) => client.listBlocks({ page: num(v, "page"), page_size: num(v, "page_size") }),
        },
        {
          name: "getEpoch",
          signature: "GET /tachi_epoch?id=|hash=",
          description: "By id or hash (the daemon takes exactly one: a hash, when given, is sent instead of the id). Shows status, tx hashes, HAT count and L1 anchoring (bitcoin_block_height, l1_settlement_txid).",
          fields: [
            { name: "id", type: "number", defaultValue: s ? String(s.epoch) : undefined, placeholder: s ? `current: ${s.epoch}` : "epoch id" },
            { name: "hash", placeholder: "epoch hash (overrides id)" },
          ],
          run: (v, { client }) => client.getEpoch(epochSelector(v)),
          // The daemon reports the epoch id as `height`.
          links: (r, _v, ctx) => link(`epoch ${(r as { height: number }).height}`, explorerEpochUrl(net(ctx), (r as { height: number }).height)),
        },
        {
          name: "listEpochs",
          signature: "GET /tachi_listEpochs?page=&page_size=",
          description: "Newest first.",
          fields: pageFields(),
          run: (v, { client }) => client.listEpochs({ page: num(v, "page"), page_size: num(v, "page_size") }),
        },
      ],
    },
    {
      title: "Transactions & mempool",
      description: "listTransactions and getAddressTransactions are full-chain scans: always pass a page size and page backwards with next_before_height.",
      specs: [
        {
          name: "getTransaction",
          signature: "GET /tachi_tx?hash=&hat=&rip=&vtxo_id=&origin_epoch=&final_epoch=",
          description: "Transaction by hash. hat adds the Hash-Anchored Timestamp of a spent input; rip adds the Verkle inclusion proof (needs both epochs; verify it with the tachi_proofVerify preset below).",
          fields: [
            txHashField(s?.tx?.hash),
            { name: "hat", type: "bool", label: "hat (HAT proof)" },
            { name: "rip", type: "bool", label: "rip (inclusion proof)" },
            { name: "vtxoId", label: "vtxoId", placeholder: s?.tx?.firstVtxoIn ?? "input VTXO id (default: first input)" },
            { name: "originEpoch", type: "number", placeholder: s?.tx ? `sample tx epoch: ${s.tx.epoch}` : "the tx's epoch", help: "Required with rip: the epoch the tx is in." },
            { name: "finalEpoch", type: "number", placeholder: s?.tx ? `e.g. ${Math.min(s.tx.epoch + 5, s.epoch)}` : "≥ originEpoch", help: "Required with rip: last epoch of the root chain (≥ originEpoch)." },
          ],
          run: (v, { client }) =>
            client.getTransaction(reqStr(v, "hash"), {
              hat: v.hat as boolean,
              rip: v.rip as boolean,
              vtxoId: str(v, "vtxoId"),
              originEpoch: num(v, "originEpoch"),
              finalEpoch: num(v, "finalEpoch"),
            }),
          links: (_r, v, ctx) => link("explorer", explorerTxUrl(net(ctx), reqStr(v, "hash"))),
        },
        {
          name: "getRawTransaction",
          signature: "GET /tachi_txRaw?hash=",
          fields: [txHashField(s?.tx?.hash)],
          run: (v, { client }) => client.getRawTransaction(reqStr(v, "hash")),
          links: (_r, v, ctx) => link("explorer", explorerTxUrl(net(ctx), reqStr(v, "hash"))),
        },
        {
          name: "listTransactions",
          signature: "GET /tachi_listTransactions?page_size=&before_height=",
          description: "Recent transactions chain-wide, newest first (slow: full scan).",
          fields: [
            { name: "pageSize", type: "number", defaultValue: "5" },
            { name: "beforeHeight", type: "number", placeholder: "cursor: next_before_height" },
          ],
          run: (v, { client }) => client.listTransactions({ pageSize: num(v, "pageSize"), beforeHeight: num(v, "beforeHeight") }),
        },
        {
          name: "getAddressTransactions",
          signature: "GET /tachi_addressTransactions?address=&page_size=&before_height=",
          description: "An address's transactions, newest first (slow: full scan, no address index).",
          fields: [
            accountField(s),
            { name: "pageSize", type: "number", defaultValue: "5" },
            { name: "beforeHeight", type: "number", placeholder: "cursor: next_before_height" },
          ],
          run: (v, { client }) =>
            client.getAddressTransactions(reqStr(v, "address"), { pageSize: num(v, "pageSize"), beforeHeight: num(v, "beforeHeight") }),
        },
        { name: "getMempool", signature: "GET /tachi_mempool", description: "Transactions waiting for a block (often empty on signet).", run: (_v, { client }) => client.getMempool() },
        {
          name: "getMempoolByAddress",
          signature: "GET /tachi_mempoolByAddress?address=",
          fields: [accountField(s)],
          run: (v, { client }) => client.getMempoolByAddress(reqStr(v, "address")),
        },
        {
          name: "decodeTransaction",
          signature: "POST /tachi_txDecode { hex }",
          description: "Decode raw tx hex without broadcasting. Prefilled with the newest tx's raw hex.",
          fields: [txHexField(s, true)],
          run: (v, { client }) => client.decodeTransaction(strip0x(reqStr(v, "tx"))),
          links: (r, _v, ctx) => link("explorer", explorerTxUrl(net(ctx), (r as { tx_hash: string }).tx_hash)),
        },
        {
          name: "validateTransaction",
          signature: "POST /tachi_txValidate { hex }",
          description: "Run CheckTx without broadcasting. A resolved call is not a valid tx: read `valid`. The prefilled (already applied) tx reports its inputs as spent.",
          fields: [txHexField(s, true)],
          run: (v, { client }) => client.validateTransaction(strip0x(reqStr(v, "tx"))),
          renderResult: (r) => {
            const res = r as TxValidateResponse;
            return res.valid ? verdict("green", "valid") : verdict("red", `invalid (code ${res.code})`, res.log);
          },
        },
      ],
    },
    {
      title: "Accounts & VTXOs",
      description: "Addresses are taproot (tb1p…) or 32/33-byte pubkey hex. Prefilled with an account that transacted recently.",
      specs: [
        {
          name: "getAddress",
          signature: "GET /tachi_address?address=",
          description: "Balance (sats), nonce and VTXO count.",
          fields: [accountField(s)],
          run: (v, { client }) => client.getAddress(reqStr(v, "address")),
          links: (_r, v, ctx) => link("explorer", explorerAddressUrl(net(ctx), reqStr(v, "address"))),
        },
        {
          name: "getBalance",
          signature: "GET /tachi_balance?address=",
          description: "Spendable balance in sats (the daemon also splits available / locked / pending).",
          fields: [accountField(s)],
          run: (v, { client }) => client.getBalance(reqStr(v, "address")),
          links: (_r, v, ctx) => link("explorer", explorerAddressUrl(net(ctx), reqStr(v, "address"))),
        },
        {
          name: "getNonce",
          signature: "GET /tachi_nonce?address=",
          description: "Raw nonce record. Sign with `nonce`, not `next_nonce`.",
          fields: [accountField(s)],
          run: (v, { client }) => client.getNonce(reqStr(v, "address")),
        },
        {
          name: "getEvmNonce",
          signature: "GET /tachi_nonce → nonce (bigint)",
          description: "The nonce the next EVM tx of this key must be signed with.",
          fields: [{ ...accountField(s, "pubKey", "pubKey"), prefill: "pubkey", placeholder: "32-byte x-only pubkey hex", help: undefined }],
          run: (v, { client }) => client.getEvmNonce(reqStr(v, "pubKey")),
        },
        {
          name: "getVtxo",
          signature: "GET /tachi_vtxo?id=",
          fields: [{ name: "id", required: true, defaultValue: s?.vtxo?.id, placeholder: "64-char VTXO id" }],
          run: (v, { client }) => client.getVtxo(reqStr(v, "id")),
          links: (_r, v, ctx) => link("explorer", explorerVtxoUrl(net(ctx), reqStr(v, "id"))),
        },
        {
          name: "listVtxos",
          signature: "GET /tachi_listVtxos?page=&page_size=",
          description: "All VTXOs (spent and unspent), newest first.",
          fields: pageFields(),
          run: (v, { client }) => client.listVtxos({ page: num(v, "page"), page_size: num(v, "page_size") }),
        },
        {
          name: "getAddressVtxos",
          signature: "GET /tachi_addressVtxos?address=&include_spent=",
          description: "VTXOs owned by an address, with vault lock details. Unspent only unless includeSpent.",
          fields: [{ ...accountField(s), defaultValue: s?.vtxo?.owner ?? s?.account }, { name: "includeSpent", type: "bool" }],
          run: (v, { client }) => client.getAddressVtxos(reqStr(v, "address"), v.includeSpent as boolean),
        },
        {
          name: "getLockedVtxos",
          signature: "GET /tachi_vtxoLocked?vault=",
          description: "VTXOs locked to a vault. Get a vault address from listVaults or the Taurus Vault section.",
          fields: [{ name: "vault", required: true, placeholder: "vault address (tb1p…) or hex" }],
          run: (v, { client }) => client.getLockedVtxos(reqStr(v, "vault")),
        },
        {
          name: "listVaults",
          signature: "GET /tachi_listVaults?user=&page=&page_size=  [X-Api-Key]",
          description:
            "Vaults owned by a user. csv_delay / threshold / quorum_keyset / user_key are redacted unless a recognised API key is sent. Signet's CORS policy does not allow the X-Api-Key header, so with the box ticked the browser blocks the request; keyed calls only work server-side.",
          fields: [
            accountField(s, "user", "user"),
            ...pageFields(),
            { name: "sendApiKey", type: "bool", label: "send API key (X-Api-Key from settings)" },
          ],
          run: (v, { client, apiKey }) => {
            if (v.sendApiKey && !apiKey) throw new Error("No daemon API key set in the playground settings");
            return client.listVaults(reqStr(v, "user"), {
              page: num(v, "page"),
              page_size: num(v, "page_size"),
              apiKey: v.sendApiKey ? apiKey : undefined,
            });
          },
        },
      ],
    },
    {
      title: "Broadcast",
      description:
        "Writes: these submit a transaction to the network. A resolved call is not acceptance: CheckTx failures come back as HTTP 200 with a non-zero result.code and result.log (summarised above each result). Build and sign txs in the Ledger Payments or SatVM / EVM sections.",
      specs: [
        {
          name: "broadcastTxSync",
          signature: "POST /tachi_txBroadcastSync { tx }",
          description: "Broadcast and wait for CheckTx.",
          writes: true,
          actionLabel: "Broadcast",
          fields: [txHexField(s, false)],
          run: (v, { client }) => client.broadcastTxSync(strip0x(reqStr(v, "tx"))),
          renderResult: (r) => cometOutcome(r, "sync"),
        },
        {
          name: "broadcastTxAsync",
          signature: "POST /tachi_txBroadcastAsync { tx }",
          description: "Broadcast and return before CheckTx runs: code 0 here only means queued.",
          writes: true,
          actionLabel: "Broadcast",
          fields: [txHexField(s, false)],
          run: (v, { client }) => client.broadcastTxAsync(strip0x(reqStr(v, "tx"))),
          renderResult: (r) => cometOutcome(r, "async"),
        },
        {
          name: "sendEvmTx",
          signature: "POST /tachi_txBroadcastSync (evmTxHex(tx))",
          description:
            "Broadcast a signed EVM TxDeploy (type 8) / TxCall (type 9). Paste the signed EVMTx JSON the SatVM / EVM section shows (hex bytes; bigints as numbers, \"123\" or \"123n\"), with the 64-byte signature added. `to` may be left out for a deploy. Then read the outcome with getEvmReceipt.",
          writes: true,
          actionLabel: "Broadcast",
          fields: [
            {
              name: "tx",
              type: "json",
              required: true,
              placeholder:
                '{ "type": 9, "inputs": ["<vtxo id>"], "outputs": [{ "owner": "<pubkey>", "amount": "1000n" }], "pubKey": "<pubkey>", "nonce": "0n", "gasLimit": "60000n", "gasPrice": "1n", "to": "0x<contract>", "data": "0x<calldata>", "signature": "0x<64-byte schnorr sig>" }',
            },
          ],
          run: (v, { client }) => client.sendEvmTx(evmTxFromJson(v.tx)),
          renderResult: (r) => cometOutcome(r, "sync"),
        },
      ],
    },
    {
      title: "Watchtower & vault refunds",
      specs: [
        { name: "getWatchtowerStatus", signature: "GET /tachi_watchtower/status", description: "Mode, last scanned L1 height and receipt count.", run: (_v, { client }) => client.getWatchtowerStatus() },
        {
          name: "getWatchtowerReceipts",
          signature: "GET /tachi_watchtower/receipts?vault=&state=",
          description: "Receipts for observed L1 spends of vault funding outpoints (breach evidence).",
          fields: [
            { name: "vault", placeholder: "vault address or id (optional)" },
            { name: "state", type: "number", placeholder: "receipt state (optional)" },
          ],
          run: (v, { client }) => client.getWatchtowerReceipts({ vault: str(v, "vault"), state: num(v, "state") }),
        },
        {
          name: "signTransaction",
          signature: "POST /tachi_signTransaction (RefundTx)",
          description:
            "Ask the quorum to co-sign a vault refund carrying the user's signature. Needs a real RefundTx for a funded vault (built with taurus-vault-core in the Taurus Vault section); the template only shows the shape and the daemon rejects it.",
          writes: true,
          actionLabel: "Request co-signature",
          fields: [{ name: "refund", type: "json", required: true, defaultValue: JSON.stringify(REFUND_TEMPLATE, null, 2) }],
          run: (v, { client }) => client.signTransaction(v.refund as RefundTx),
        },
      ],
    },
    {
      title: "Low-level",
      specs: [
        {
          name: "query",
          signature: "GET /tachi_query?path=&data=&height=",
          description:
            "Forward an ABCI query. Failures arrive as HTTP 200 with result.response.code ≠ 0. No public ABCI paths are documented; signet answers \"unknown path\" for the SDK README's /store/key example.",
          fields: [
            { name: "path", required: true, defaultValue: "/store/key" },
            { name: "data", placeholder: "hex query data (optional)" },
            { name: "height", type: "number", placeholder: "block height (optional)" },
          ],
          run: (v, { client }) => {
            const height = num(v, "height");
            return client.query({ path: reqStr(v, "path"), data: str(v, "data"), height: height === undefined ? undefined : String(height) });
          },
          renderResult: (r) => {
            const res = (r as CometRPCResponse<{ response?: { code: number; log: string } }>).result?.response;
            if (!res) return null;
            return res.code === 0 ? verdict("green", "code 0") : verdict("red", `code ${res.code}`, res.log);
          },
        },
        {
          name: "bitcoinRPC",
          signature: "POST / (JSON-RPC 1.0 → bitcoind)",
          description:
            "Proxies any bitcoind method to the node's Bitcoin backend. Security: the proxy forwards privileged methods too (sendtoaddress, dumpprivkey, stop), so stick to reads such as getblockchaininfo, getblockcount, getrawtransaction. Errors arrive in `error` with HTTP 200.",
          fields: [
            { name: "method", required: true, defaultValue: "getblockchaininfo" },
            { name: "params", type: "json", defaultValue: "[]", help: "JSON array of positional params" },
          ],
          run: (v, { client }) => client.bitcoinRPC({ method: reqStr(v, "method"), params: v.params }),
          renderResult: (r) => {
            const res = r as BitcoinRPCResponse;
            return res.error ? verdict("red", `error ${res.error.code}`, res.error.message) : verdict("green", "ok");
          },
        },
      ],
    },
    {
      title: "EVM reads",
      description: "SatVM read paths (the SatVM / EVM section builds on these). Gas price is in millisats per gas.",
      specs: [
        {
          name: "evmCall",
          signature: "POST /tachi_evmCall { from, to, data, gas }",
          description:
            "eth_call against committed state; nothing is committed. Omit `to` to simulate deploying `data` as init code (gas sizing). status 0 is a revert, not a rejection. Prefilled with a recently used contract and empty calldata, which reverts.",
          fields: [
            { name: "from", prefill: "evmAddress", placeholder: "0x… msg.sender (zero address if empty)" },
            { name: "to", defaultValue: s?.evm?.contract, placeholder: "0x… contract (empty = simulate deploy)" },
            { name: "data", type: "textarea", required: true, defaultValue: "0x", placeholder: "0x calldata or init code" },
            { name: "gas", type: "number", placeholder: "≤ 1,000,000 (default)" },
          ],
          run: (v, { client }) => client.evmCall({ from: str(v, "from"), to: str(v, "to"), data: reqStr(v, "data").trim(), gas: num(v, "gas") }),
          renderResult: (r) => {
            const res = r as EVMCallResult;
            return res.status === 1
              ? verdict("green", "status 1", `gas_used ${res.gas_used}`)
              : verdict("red", "status 0", res.error ?? "reverted");
          },
        },
        {
          name: "getEvmCode",
          signature: "GET /tachi_evmCode?address=",
          description: 'Runtime bytecode, or "0x" when no contract lives there.',
          fields: [{ name: "address", required: true, defaultValue: s?.evm?.contract, placeholder: "0x… contract address" }],
          run: (v, { client }) => client.getEvmCode(reqStr(v, "address")),
          links: (_r, v, ctx) => link("contract", explorerContractUrl(net(ctx), reqStr(v, "address"))),
        },
        {
          name: "getEvmReceipt",
          signature: "GET /tachi_evmReceipt?hash=",
          description: "Receipt of an applied TxDeploy / TxCall. status 0 still spent the inputs and gas; rejects if the tx is not in a block yet.",
          fields: [txHashField(s?.evm?.txHash)],
          run: (v, { client }) => client.getEvmReceipt(reqStr(v, "hash")),
          renderResult: (r) => {
            const res = r as EVMReceipt;
            return res.status === 1
              ? verdict("green", "status 1", `gas_used ${res.gas_used}`)
              : verdict("red", "status 0", res.error ?? "failed");
          },
          links: (r, v, ctx) => {
            const rec = r as ReceiptWithTo;
            const contract = rec.contract_address ?? rec.to;
            return [...link("tx", explorerTxUrl(net(ctx), reqStr(v, "hash"))), ...link("contract", contract ? explorerContractUrl(net(ctx), contract) : null)];
          },
        },
      ],
    },
  ];
}

// ── raw daemon routes the SDK does not wrap ──────────────────────────────────

export interface RawDraft {
  method: "GET" | "POST";
  path: string;
  /** URL query string without the leading "?". */
  query: string;
  /** JSON body for POST. */
  body: string;
}

export interface RawPreset {
  id: string;
  label: string;
  note: string;
  make: (s: RpcSamples | null, client: TachiClient) => RawDraft | Promise<RawDraft>;
}

const get = (path: string, params: Record<string, string | number | undefined>): RawDraft => ({
  method: "GET",
  path,
  query: new URLSearchParams(Object.entries(params).map(([k, v]) => [k, v === undefined ? "" : String(v)])).toString(),
  body: "",
});

const ERC20_TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/**
 * Daemon routes the Tachi MCP server calls but tachi-sdk-ts does not wrap.
 * Parameter names are the ones the MCP server's source sends.
 */
export const RAW_PRESETS: RawPreset[] = [
  {
    id: "txStatus",
    label: "tachi_txStatus — finality stage",
    note: "Finality of a Tachi tx: not_found, mempool, failed, committed, epoch_closed, l1_anchored (with epoch root and L1 settlement txid).",
    make: (s) => get("/tachi_txStatus", { hash: s?.tx?.hash }),
  },
  {
    id: "withdraw",
    label: "tachi_withdraw — L1 payout of a TxWithdraw",
    note: "Pending until paid on Bitcoin, then settled. 404 \"withdraw record not found\" for any tx that is not a withdraw.",
    make: (s) => get("/tachi_withdraw", { tx_hash: s?.tx?.hash }),
  },
  {
    id: "depositStatus",
    label: "tachi_depositStatus — L1 deposit progress",
    note: "Bitcoin txid (as explorers show it) + vout: l1_not_found, l1_mempool, confirming, claimable, claimed or vault_funding.",
    make: () => get("/tachi_depositStatus", { txid: "", vout: 0 }),
  },
  {
    id: "feeEstimate",
    label: "tachi_feeEstimate?type=&gas= — typed / gas quote",
    note: "type: transfer, deposit, withdraw, lock, unlock, vault_open, vault_state_advance, vault_close, vault_breach, evm_deploy, evm_call. gas (EVM units) adds gas_fee_sat at the minimum gas price.",
    make: () => get("/tachi_feeEstimate", { type: "evm_call", gas: 50000 }),
  },
  {
    id: "vault",
    label: "tachi_vault — one vault",
    note: "State, address, funding outpoint, locked_sat. vault_id is the 64-char hex id from listVaults.",
    make: () => get("/tachi_vault", { vault_id: "" }),
  },
  {
    id: "vaultExits",
    label: "tachi_vaultExits — exit options (API key)",
    note: "Cooperative and unilateral exit paths. Needs X-Api-Key with vault scope: the daemon answers 401 without it, and the browser cannot send that header to signet (CORS).",
    make: () => get("/tachi_vaultExits", { vault_id: "" }),
  },
  {
    id: "proofVerify",
    label: "tachi_proofVerify — verify a RIP proof",
    note: "POST { rip } where rip is the unmodified object from getTransaction(hat, rip). This preset fetches one for the newest sample tx.",
    make: async (s, client) => {
      if (!s?.tx) throw new Error("Live samples are not loaded yet: no transaction to fetch a proof for");
      const tx = await client.getTransaction(s.tx.hash, {
        hat: true,
        rip: true,
        originEpoch: s.tx.epoch,
        finalEpoch: Math.min(s.tx.epoch + 5, s.epoch),
      });
      return { method: "POST", path: "/tachi_proofVerify", query: "", body: JSON.stringify({ rip: tx.rip }, null, 2) };
    },
  },
  {
    id: "evmStorage",
    label: "tachi_evmStorage — contract storage slot",
    note: "One 32-byte storage slot of an EVM contract at the latest committed state.",
    make: (s) => get("/tachi_evmStorage", { address: s?.evm?.contract, slot: "0x0" }),
  },
  {
    id: "evmLogs",
    label: "tachi_evmLogs — event logs by range/topic",
    note: "from_height/to_height span at most 2000 blocks; optional address and topic0..topic3 filters. Resume from scanned_to + 1 when truncated. Preset: ERC-20 Transfer events in the last 2000 blocks.",
    make: (s) =>
      get("/tachi_evmLogs", {
        from_height: s ? Math.max(1, s.height - 1999) : undefined,
        to_height: s?.height,
        topic0: ERC20_TRANSFER_TOPIC,
      }),
  },
  {
    id: "evmAccount",
    label: "tachi_evmAccount — pubkey → EVM account",
    note: "EVM address, nonce, is_contract and code size for a pubkey, taproot address or 0x address.",
    make: (s) => get("/tachi_evmAccount", { address: s?.account }),
  },
  {
    id: "addressTxsFiltered",
    label: "tachi_addressTransactions?type=&after_height=",
    note: "Filters the SDK's getAddressTransactions does not expose: type (as in feeEstimate) and an exclusive after_height lower bound.",
    make: (s) =>
      get("/tachi_addressTransactions", {
        address: s?.account,
        type: "evm_call",
        after_height: s ? Math.max(0, s.height - 50000) : undefined,
        page_size: 5,
      }),
  },
  {
    id: "paymentRequest",
    label: "tachi_paymentRequest — one payment request",
    note: "id is the hash of the tx that opened the request. 404 \"payment request not found\" otherwise.",
    make: () => get("/tachi_paymentRequest", { id: "" }),
  },
  {
    id: "listPaymentRequests",
    label: "tachi_listPaymentRequests — requests for a payee",
    note: "payee is an x-only pubkey; limit / offset paginate.",
    make: (s) => get("/tachi_listPaymentRequests", { payee: s?.account, limit: 10, offset: 0 }),
  },
];

/** Only same-origin daemon paths: one leading slash, no scheme or "//host". */
export function assertDaemonPath(path: string): void {
  if (!/^\/(?!\/)[A-Za-z0-9_\-./]*$/.test(path)) {
    throw new Error('Path must start with a single "/" and contain only letters, digits, _ - . /');
  }
}
