"use client";

import {
  EVM_CHAIN_ID,
  GAS_PRICE_UNIT,
  MAX_EVM_INIT_CODE_SIZE,
  MAX_GAS_PER_EVM_CALL,
  MIN_GAS_PRICE,
  TX_CALL,
  TX_DEPLOY,
  TX_VERSION,
  buildCallTx,
  buildDeployTx,
  bytesToHex,
  contractAddress,
  encodeEVMTx,
  evmAddressFromPubKey,
  evmSigHash,
  evmTxHash,
  evmTxHex,
  gasFeeSats,
  keccak256,
  maxGasFeeSats,
  refundVtxoId,
  signEVMTx,
  toBytes,
  vtxoId,
  type CometRPCResponse,
  type EVMCallResult,
  type EVMReceipt,
  type EVMTx,
} from "@tachibtc/tachi-sdk-ts";
import { evmTxFromJson, parseIdList, parseOutputs } from "../../_lib/evm";
import { safeStringify } from "../../_lib/format";
import { signerFor } from "../../_lib/keys";
import { explorerTxUrl } from "../../_lib/networks";
import type { FieldSpec, FieldValues, MethodSpec } from "../MethodRunner";
import { Badge, ErrorBox } from "../ui";
import { ExecutionResult } from "./AbiView";

// A self-contained example so the tx cards work before anything is pasted:
// the init code deploys a contract whose runtime returns 42, spending a
// made-up VTXO, from the secp256k1 generator's x-only key.
const EXAMPLE_PUBKEY = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const EXAMPLE_VTXO = "11".repeat(32);
const EXAMPLE_INIT_CODE = "0x600a600c600039600a6000f3602a60005260206000f3";
const EXAMPLE_TX_JSON = safeStringify(
  buildDeployTx({
    inputs: [EXAMPLE_VTXO],
    outputs: [{ owner: EXAMPLE_PUBKEY, amount: BigInt(9_000) }],
    pubKey: EXAMPLE_PUBKEY,
    nonce: BigInt(0),
    gasLimit: BigInt(100_000),
    gasPrice: MIN_GAS_PRICE,
    initCode: EXAMPLE_INIT_CODE,
  }),
);

const TX_HELP = (
  <>
    An EVMTx as JSON: bytes as 0x hex, bigints as numbers, &quot;123&quot; or &quot;123n&quot;. Paste the output of buildDeployTx /
    buildCallTx (unsigned) or signEVMTx (signed).
  </>
);

const txField = (help = TX_HELP): FieldSpec => ({ name: "tx", type: "json", required: true, defaultValue: EXAMPLE_TX_JSON, help });
const SIGNED_HELP = <>Needs a signed tx: paste the output of signEVMTx (the example below is unsigned and fails with the library&apos;s error).</>;

const tx = (v: FieldValues): EVMTx => evmTxFromJson(v.tx);
const big = (v: FieldValues, name: string) => v[name] as bigint;
const hexResult = (bytes: Uint8Array) => ({ hex: `0x${bytesToHex(bytes)}`, length: bytes.length });

const commonTxFields: FieldSpec[] = [
  {
    name: "inputs",
    type: "textarea",
    required: true,
    defaultValue: EXAMPLE_VTXO,
    help: "VTXO ids to spend (comma/space separated or JSON array). They must cover outputs + maxGasFeeSats.",
  },
  {
    name: "outputs",
    type: "json",
    defaultValue: `[{ "owner": "${EXAMPLE_PUBKEY}", "amount": "9000" }]`,
    help: "Change VTXOs: [{ owner: x-only pubkey hex, amount: sats }]. The refund VTXO is added after these by the daemon.",
  },
  { name: "pubKey", label: "pubKey (sender, x-only)", required: true, defaultValue: EXAMPLE_PUBKEY, prefill: "pubkey" },
  { name: "nonce", type: "bigint", required: true, defaultValue: "0", help: "From getEvmNonce" },
  { name: "gasLimit", type: "bigint", required: true, defaultValue: "100000", help: `≤ ${MAX_GAS_PER_EVM_CALL}` },
  { name: "gasPrice", type: "bigint", defaultValue: MIN_GAS_PRICE.toString(), help: "millisats per gas (optional, default MIN_GAS_PRICE)" },
];

function commonTxParams(v: FieldValues) {
  return {
    inputs: parseIdList(String(v.inputs)),
    outputs: parseOutputs(v.outputs),
    pubKey: String(v.pubKey),
    nonce: big(v, "nonce"),
    gasLimit: big(v, "gasLimit"),
    gasPrice: v.gasPrice as bigint | undefined,
  };
}

/** One MethodRunner card per tachi-sdk-ts EVM helper and constant. */
export const EVM_HELPER_SPECS: MethodSpec[] = [
  {
    name: "constants",
    signature: "TX_VERSION, TX_DEPLOY, TX_CALL, GAS_PRICE_UNIT, MIN_GAS_PRICE, MAX_GAS_PER_EVM_CALL, MAX_EVM_INIT_CODE_SIZE, EVM_CHAIN_ID",
    description: "The EVM constants the SDK exports.",
    actionLabel: "Show",
    run: async () => ({
      TX_VERSION,
      TX_DEPLOY,
      TX_CALL,
      GAS_PRICE_UNIT,
      MIN_GAS_PRICE,
      MAX_GAS_PER_EVM_CALL,
      MAX_EVM_INIT_CODE_SIZE,
      EVM_CHAIN_ID,
      EVM_CHAIN_ID_hex: `0x${EVM_CHAIN_ID.toString(16)}`,
    }),
  },
  {
    name: "evmAddressFromPubKey",
    signature: "evmAddressFromPubKey(pubKey: BytesLike): string",
    description: "msg.sender of a Tachi key: keccak of the full secp256k1 point. Takes x-only (32), compressed (33) or uncompressed (65) keys.",
    fields: [{ name: "pubKey", required: true, defaultValue: EXAMPLE_PUBKEY, prefill: "pubkey" }],
    run: async (v) => evmAddressFromPubKey(String(v.pubKey)),
  },
  {
    name: "contractAddress",
    signature: "contractAddress(deployer: BytesLike, nonce: bigint): string",
    description: "CREATE address of a deploy by `deployer` at `nonce` (matches the receipt's contract_address).",
    fields: [
      { name: "deployer", label: "deployer (EVM address)", required: true, prefill: "evmAddress", placeholder: "0x…" },
      { name: "nonce", type: "bigint", required: true, defaultValue: "0" },
    ],
    run: async (v) => contractAddress(String(v.deployer), big(v, "nonce")),
  },
  {
    name: "keccak256",
    signature: "keccak256(data: Uint8Array): Uint8Array",
    description: "Ethereum Keccak-256 (not SHA3-256). Try transfer(address,uint256) → first 4 bytes are the selector a9059cbb.",
    fields: [
      { name: "data", required: true, defaultValue: "transfer(address,uint256)" },
      { name: "encoding", type: "select", defaultValue: "utf8", options: [{ value: "utf8", label: "UTF-8 text" }, { value: "hex", label: "hex bytes" }] },
    ],
    run: async (v) => {
      const input = v.encoding === "hex" ? toBytes(String(v.data), "data") : new TextEncoder().encode(String(v.data));
      const hash = keccak256(input);
      return { hash: `0x${bytesToHex(hash)}`, selector: `0x${bytesToHex(hash.subarray(0, 4))}` };
    },
  },
  {
    name: "toBytes",
    signature: "toBytes(v: BytesLike, field?: string): Uint8Array",
    description: "Decode hex (0x optional) into bytes; errors name `field`.",
    fields: [
      { name: "v", required: true, defaultValue: "0xdeadbeef" },
      { name: "field", defaultValue: "value" },
    ],
    run: async (v) => hexResult(toBytes(String(v.v), v.field as string | undefined)),
  },
  {
    name: "bytesToHex",
    signature: "bytesToHex(b: Uint8Array): string",
    description: "Lowercase hex without 0x. Input here is UTF-8 text, encoded to bytes first.",
    fields: [{ name: "text", required: true, defaultValue: "tachi" }],
    run: async (v) => bytesToHex(new TextEncoder().encode(String(v.text))),
  },
  {
    name: "gasFeeSats",
    signature: "gasFeeSats(gas: bigint, gasPrice: bigint): bigint",
    description: "Sats that `gas` units cost at `gasPrice` millisats per gas, rounded up (gas × price ÷ 1000).",
    fields: [
      { name: "gas", type: "bigint", required: true, defaultValue: "165632" },
      { name: "gasPrice", type: "bigint", required: true, defaultValue: "1", help: "millisats per gas" },
    ],
    run: async (v) => gasFeeSats(big(v, "gas"), big(v, "gasPrice")),
  },
  {
    name: "maxGasFeeSats",
    signature: "maxGasFeeSats(tx: { gasLimit, gasPrice }): bigint",
    description: "Sats a tx sets aside for gas; inputs must cover this plus outputs.",
    fields: [
      { name: "gasLimit", type: "bigint", required: true, defaultValue: "200000" },
      { name: "gasPrice", type: "bigint", required: true, defaultValue: "1", help: "millisats per gas" },
    ],
    run: async (v) => maxGasFeeSats({ gasLimit: big(v, "gasLimit"), gasPrice: big(v, "gasPrice") }),
  },
  {
    name: "buildDeployTx",
    signature: "buildDeployTx(params: DeployTxParams): EVMTx",
    description: "Unsigned TxDeploy (type 8). Throws if the daemon would reject its format. Copy the result into signEVMTx.",
    fields: [
      ...commonTxFields,
      { name: "initCode", type: "textarea", required: true, defaultValue: EXAMPLE_INIT_CODE, help: `Creation bytecode + constructor args, ≤ ${MAX_EVM_INIT_CODE_SIZE} bytes` },
    ],
    run: async (v) => buildDeployTx({ ...commonTxParams(v), initCode: String(v.initCode).trim() }),
  },
  {
    name: "buildCallTx",
    signature: "buildCallTx(params: CallTxParams): EVMTx",
    description: "Unsigned TxCall (type 9) to a contract with ABI-encoded calldata.",
    fields: [
      ...commonTxFields,
      { name: "to", label: "to (contract)", required: true, placeholder: "0x… 20-byte address" },
      { name: "data", label: "data (calldata)", type: "textarea", defaultValue: "0xd09de08a", help: "0xd09de08a = increment()" },
    ],
    run: async (v) => buildCallTx({ ...commonTxParams(v), to: String(v.to), data: String(v.data ?? "0x").trim() }),
  },
  {
    name: "encodeEVMTx",
    signature: "encodeEVMTx(tx: EVMTx, forSigning?: boolean): Uint8Array",
    description: "Daemon wire format. forSigning = the signing preimage (no signature) that evmSigHash hashes.",
    fields: [txField(), { name: "forSigning", type: "bool" }],
    run: async (v) => hexResult(encodeEVMTx(tx(v), v.forSigning as boolean)),
  },
  {
    name: "evmSigHash",
    signature: "evmSigHash(tx: EVMTx): Promise<Uint8Array>",
    description: "The 32-byte digest the sender signs: sha256(encodeEVMTx(tx, true)).",
    fields: [txField()],
    run: async (v) => `0x${bytesToHex(await evmSigHash(tx(v)))}`,
  },
  {
    name: "signEVMTx",
    signature: "signEVMTx(tx: EVMTx, signer: EVMSigner): Promise<EVMTx>",
    description: "Signs with the playground key (BIP-340 Schnorr). tx.pubKey must be that key's x-only pubkey, or the daemon rejects the signature.",
    writes: true,
    fields: [txField()],
    run: async (v, ctx) => {
      if (!ctx.key) throw new Error("No playground key: create or import one on the Account tab");
      return signEVMTx(tx(v), signerFor(ctx.key));
    },
  },
  {
    name: "evmTxHex",
    signature: "evmTxHex(tx: EVMTx): string",
    description: "Hex of a signed tx, for broadcastTxSync / validateTransaction / decodeTransaction.",
    fields: [txField(SIGNED_HELP)],
    run: async (v) => evmTxHex(tx(v)),
  },
  {
    name: "evmTxHash",
    signature: "evmTxHash(tx: EVMTx): Promise<string>",
    description: "Tx hash that getEvmReceipt and the explorer take.",
    fields: [txField(SIGNED_HELP)],
    run: async (v) => evmTxHash(tx(v)),
    links: (r, _v, ctx) => {
      const url = explorerTxUrl(ctx.network, String(r));
      return url ? [{ label: "explorer", href: url }] : [];
    },
  },
  {
    name: "refundVtxoId",
    signature: "refundVtxoId(tx: EVMTx): Promise<string>",
    description: "VTXO that returns unused gas: the output index right after tx.outputs. Exists only if some gas goes unused.",
    fields: [txField(SIGNED_HELP)],
    run: async (v) => refundVtxoId(tx(v)),
  },
  {
    name: "vtxoId",
    signature: "vtxoId(tx: EVMTx, index: number): Promise<string>",
    description: "ID of the VTXO at `index` among those the tx creates (0 = first output).",
    fields: [txField(SIGNED_HELP), { name: "index", type: "number", required: true, defaultValue: "0" }],
    run: async (v) => vtxoId(tx(v), v.index as number),
  },
];

/** TachiClient's EVM methods. */
export const EVM_CLIENT_SPECS: MethodSpec[] = [
  {
    name: "evmCall",
    signature: "POST /tachi_evmCall",
    description: "Read-only call against committed state (like eth_call). Omit `to` to simulate a deploy of `data`. A revert resolves with status 0.",
    fields: [
      { name: "from", placeholder: "0x… (zero address if empty)", prefill: "evmAddress" },
      { name: "to", placeholder: "0x… (empty = simulate deploy)" },
      { name: "data", type: "textarea", required: true, defaultValue: EXAMPLE_INIT_CODE, help: "Calldata, or init code when `to` is empty" },
      { name: "gas", type: "number", placeholder: "1000000", help: "Defaults to and is capped at 1,000,000" },
    ],
    run: (v, ctx) =>
      ctx.client.evmCall({ from: v.from as string | undefined, to: v.to as string | undefined, data: String(v.data).trim(), gas: v.gas as number | undefined }),
    // A revert resolves too: show the status and the decoded Error(string) / Panic.
    renderResult: (r) => <ExecutionResult result={r as EVMCallResult} abi={[]} hideRaw />,
  },
  {
    name: "getEvmCode",
    signature: "GET /tachi_evmCode",
    description: 'Runtime bytecode at an address ("0x" if none).',
    fields: [{ name: "address", required: true, placeholder: "0x…", prefill: "evmAddress" }],
    run: (v, ctx) => ctx.client.getEvmCode(String(v.address)),
  },
  {
    name: "getEvmReceipt",
    signature: "GET /tachi_evmReceipt",
    description: "Receipt of a TxDeploy / TxCall by hash (evmTxHash). Rejects until the tx is applied.",
    fields: [{ name: "hash", required: true, placeholder: "tx hash hex" }],
    run: (v, ctx) => ctx.client.getEvmReceipt(String(v.hash)),
    renderResult: (r) => <ExecutionResult result={r as EVMReceipt} abi={[]} committed hideRaw />,
    links: (_r, v, ctx) => {
      const url = explorerTxUrl(ctx.network, String(v.hash));
      return url ? [{ label: "explorer", href: url }] : [];
    },
  },
  {
    name: "getEvmNonce",
    signature: "GET /tachi_nonce → nonce",
    description: "The nonce to sign the next EVM tx with (the `nonce` field, not `next_nonce`).",
    fields: [{ name: "pubKey", required: true, prefill: "pubkey", placeholder: "x-only pubkey hex" }],
    run: (v, ctx) => ctx.client.getEvmNonce(String(v.pubKey)),
  },
  {
    name: "sendEvmTx",
    signature: "POST /tachi_txBroadcastSync",
    description: (
      <>
        Broadcasts a signed EVMTx and waits for CheckTx. Resolves even when rejected: check <code>result.code</code> (0 = in the
        mempool) and <code>result.log</code>. Needs real, unspent input VTXOs owned by the signer.
      </>
    ),
    writes: true,
    fields: [txField(SIGNED_HELP)],
    run: async (v, ctx) => {
      const signed = tx(v);
      const txHash = await evmTxHash(signed);
      return { txHash, response: await ctx.client.sendEvmTx(signed) };
    },
    renderResult: (r) => {
      const { code, log } = ((r as { response: CometRPCResponse }).response.result ?? {}) as { code?: number; log?: string };
      return code ? (
        <ErrorBox message={`CheckTx rejected the tx (code ${code}): ${log ?? "no log"}`} />
      ) : (
        <div className="text-xs text-zinc-400">
          <Badge tone="green">code 0</Badge> In the mempool: poll getEvmReceipt with the txHash.
        </div>
      );
    },
    links: (r, _v, ctx) => {
      const url = explorerTxUrl(ctx.network, (r as { txHash: string }).txHash);
      return url ? [{ label: "explorer", href: url }] : [];
    },
  },
];
