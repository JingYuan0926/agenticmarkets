/**
 * POST /api/vault — Taurus Vault primitives (@tachibtc/taurus-vault-core) and
 * the wallet layer under them (@tachibtc/taurus-wallet-aggregator). Both import
 * Node's crypto/Buffer, so they run here rather than in the browser.
 *
 * Every action is a thin, stateless wrapper over one library function. Vault
 * objects are rebuilt per request from `userPubkey` + quorum (live from the
 * daemon unless `nodePubkeys` is given) + `threshold` + `csvBlocks`; PSBTs
 * travel as base64. Mnemonics and secret keys are only ever read from params,
 * never logged or returned (generateMnemonic is the one action whose output is
 * a mnemonic).
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import * as V from "@tachibtc/taurus-vault-core";
import * as W from "@tachibtc/taurus-wallet-aggregator";
import { address as btcAddress, Psbt, type Signer } from "bitcoinjs-lib";
import {
  type ActionTable,
  arrayParam,
  bigintParam,
  boolParam,
  dispatch,
  hexParam,
  InputError,
  numberParam,
  objectParam,
  param,
  type Params,
  rpcUrlParam,
  stringParam,
  toBigInt,
  toBytes,
} from "../_shared/json";

export async function POST(request: Request): Promise<Response> {
  return dispatch(request, actions);
}

// ── param helpers ────────────────────────────────────────────────────────────

const VAULT_NETWORKS = ["mainnet", "testnet", "signet", "regtest"] as const;

/** Address-encoding network for vault scripts (default signet). */
function vaultNetwork(params: Params): V.VaultNetworkName {
  const n = stringParam(params, "network", { optional: true }) ?? "signet";
  if (!(VAULT_NETWORKS as readonly string[]).includes(n)) {
    throw new InputError(`params.network must be one of ${VAULT_NETWORKS.join(", ")}`);
  }
  return n as V.VaultNetworkName;
}

/** Wallet chain for the aggregator / import flows (default signet). */
function walletChain(params: Params): W.WalletChainName {
  const c = stringParam(params, "walletChain", { optional: true }) ?? "signet";
  if (c !== "signet" && c !== "regtest") throw new InputError("params.walletChain must be signet or regtest");
  return c;
}

/** Bitcoin Core JSON-RPC client for the chain's hosted node (from the library's own registry, never user input). */
function hostedRpc(params: Params): W.RpcClient {
  return new W.BitcoinCoreRpcClient({ url: W.getWalletNetwork(walletChain(params)).rpc.jsonRpc });
}

function daemon(params: Params) {
  const { baseUrl, allowInsecureHttp } = rpcUrlParam(params);
  const apiKey = stringParam(params, "apiKey", { optional: true });
  return { baseUrl, allowInsecureHttp, ...(apiKey ? { apiKey } : {}) };
}

function stringArray(params: Params, name: string): string[] {
  return arrayParam(params, name).map((v, i) => {
    if (typeof v !== "string") throw new InputError(`params.${name}[${i}] must be a hex string`);
    return v;
  });
}

function objectArray(params: Params, name: string): Params[] {
  return arrayParam(params, name).map((v, i) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new InputError(`params.${name}[${i}] must be an object`);
    return v as Params;
  });
}

function mnemonicParam(params: Params): string {
  return stringParam(params, "mnemonic");
}

/**
 * An optional count with an upper bound. Key searches and vsize estimation run
 * synchronously in this process, so an unbounded count would stall the server.
 */
function boundedParam(params: Params, name: string, max: number): number | undefined {
  const n = numberParam(params, name, { optional: true });
  if (n !== undefined && n > max) throw new InputError(`params.${name} must be at most ${max}`);
  return n;
}

const MAX_KEY_SEARCH = 1000;
const MAX_GAP_LIMIT = 100;
const MAX_TX_IO = 10_000;

/** The node quorum: explicit `nodePubkeys` (+ optional `threshold`), else the live consensus quorum. */
async function quorum(params: Params): Promise<{ nodePubkeys: string[]; threshold: number }> {
  if (param(params, "nodePubkeys") !== undefined) {
    const nodePubkeys = stringArray(params, "nodePubkeys");
    return { nodePubkeys, threshold: numberParam(params, "threshold", { optional: true }) ?? V.DEFAULT_THRESHOLD };
  }
  const { baseUrl, allowInsecureHttp } = daemon(params);
  const live = await V.fetchConsensusQuorum({ baseUrl, allowInsecureHttp });
  return {
    nodePubkeys: [...live.nodePubkeys],
    threshold: numberParam(params, "threshold", { optional: true }) ?? live.threshold,
  };
}

/** Rebuild a Vault from `userPubkey` + quorum + `csvBlocks` (createVault re-verifies it). */
async function vaultFrom(params: Params): Promise<V.Vault> {
  const q = await quorum(params);
  return V.createVault({
    network: vaultNetwork(params),
    userPubkey: stringParam(params, "userPubkey"),
    nodePubkeys: q.nodePubkeys,
    threshold: q.threshold,
    csvBlocks: numberParam(params, "csvBlocks", { optional: true }),
  });
}

/** The to_local commitment bound to a vault: same quorum/threshold, user's key, vault CSV. */
function toLocalFor(vault: V.Vault): V.ToLocalP2trOutput {
  return V.buildToLocalP2trOutput({
    network: vault.p2tr.network,
    nodePubkeys: vault.p2tr.cooperativeLeaf.nodeKeysCompressed,
    threshold: vault.p2tr.cooperativeLeaf.threshold,
    userDelayedPubkey: vault.userKey.xOnly,
    toSelfDelay: vault.p2tr.exitLeaf.csvBlocks,
  });
}

function psbtParam(params: Params): Psbt {
  const raw = stringParam(params, "psbt").trim();
  try {
    return /^(0x)?[0-9a-f]+$/i.test(raw) ? Psbt.fromHex(raw.replace(/^0x/i, "")) : Psbt.fromBase64(raw);
  } catch (e) {
    throw new InputError(`params.psbt is not a valid PSBT (base64 or hex): ${e instanceof Error ? e.message : e}`);
  }
}

function psbtOut(psbt: Psbt) {
  return { psbtBase64: psbt.toBase64(), inputs: psbt.inputCount };
}

/** A BIP-340 signer over the playground secret key. Only Schnorr is supported. */
function signerParam(params: Params): Signer {
  const sk = hexParam(params, "secretKey", 32);
  return {
    publicKey: Buffer.from(schnorr.getPublicKey(sk)),
    sign() {
      throw new Error("ECDSA signing is not supported by the playground key (taproot only)");
    },
    signSchnorr: (hash) => Buffer.from(schnorr.sign(hash, sk)),
  };
}

/** A funding UTXO: `{ txid (display), vout, valueSats, scriptPubKey? }`; scriptPubKey defaults to `defaultScript`. */
function fundingParam(params: Params, name: string, defaultScript: Buffer) {
  const f = objectParam(params, name);
  return utxoFrom(f, `params.${name}`, defaultScript);
}

function utxoFrom(f: Params, label: string, defaultScript: Buffer) {
  if (typeof f.txid !== "string") throw new InputError(`${label}.txid must be a hex string`);
  const vout = Number(f.vout ?? 0);
  if (!Number.isInteger(vout) || vout < 0 || vout > 0xffffffff) throw new InputError(`${label}.vout must be a u32`);
  return {
    txid: f.txid,
    vout,
    valueSats: toBigInt(f.valueSats, `${label}.valueSats`),
    scriptPubKey: typeof f.scriptPubKey === "string" && f.scriptPubKey ? f.scriptPubKey : defaultScript.toString("hex"),
  };
}

function outputsParam(params: Params, name: string) {
  return objectArray(params, name).map((o, i) => {
    if (typeof o.address !== "string") throw new InputError(`params.${name}[${i}].address must be a string`);
    return { address: o.address, valueSats: toBigInt(o.valueSats, `params.${name}[${i}].valueSats`) };
  });
}

/** Either `scriptPubKey` hex or an `address` decoded on `network`. */
function scriptParam(params: Params): Buffer {
  const hex = stringParam(params, "scriptPubKey", { optional: true });
  if (hex) return toBytes(hex, "params.scriptPubKey");
  const addr = stringParam(params, "address");
  return Buffer.from(btcAddress.toOutputScript(addr, V.resolveBitcoinNetwork(vaultNetwork(params))));
}

/** Rebuild a VaultP2tr from its wire JSON (hex strings) for verifyVaultP2tr. */
function vaultP2trFromWire(o: Params): V.VaultP2tr {
  const hex = (v: unknown, label: string) => toBytes(v, `p2tr.${label}`);
  const hexList = (v: unknown, label: string) => {
    if (!Array.isArray(v)) throw new InputError(`p2tr.${label} must be an array`);
    return v.map((x, i) => hex(x, `${label}[${i}]`));
  };
  const coop = (o.cooperativeLeaf ?? {}) as Params;
  const exit = (o.exitLeaf ?? {}) as Params;
  return {
    address: String(o.address),
    output: hex(o.output, "output"),
    taprootOutputKey: hex(o.taprootOutputKey, "taprootOutputKey"),
    internalKey: hex(o.internalKey, "internalKey"),
    cooperativeLeaf: {
      script: hex(coop.script, "cooperativeLeaf.script"),
      userKey: hex(coop.userKey, "cooperativeLeaf.userKey"),
      nodeKeys: hexList(coop.nodeKeys, "cooperativeLeaf.nodeKeys"),
      nodeKeysCompressed: hexList(coop.nodeKeysCompressed, "cooperativeLeaf.nodeKeysCompressed"),
      threshold: Number(coop.threshold),
      totalNodes: Number(coop.totalNodes),
    },
    exitLeaf: {
      script: hex(exit.script, "exitLeaf.script"),
      userKey: hex(exit.userKey, "exitLeaf.userKey"),
      csvBlocks: Number(exit.csvBlocks),
    },
    cooperativeLeafHash: hex(o.cooperativeLeafHash, "cooperativeLeafHash"),
    exitLeafHash: hex(o.exitLeafHash, "exitLeafHash"),
    cooperativeControlBlock: hex(o.cooperativeControlBlock, "cooperativeControlBlock"),
    exitControlBlock: hex(o.exitControlBlock, "exitControlBlock"),
    network: String(o.network) as V.VaultNetworkName,
    leafVersion: Number(o.leafVersion),
  };
}

/** Open the mnemonic's p2wpkh wallet against the chain's hosted node, without scanning. */
async function walletFromMnemonic(params: Params) {
  return V.importUserWallet({
    mnemonic: mnemonicParam(params),
    network: walletChain(params),
    rpcConfig: { url: W.getWalletNetwork(walletChain(params)).rpc.jsonRpc },
    passphrase: stringParam(params, "passphrase", { optional: true }),
    account: numberParam(params, "account", { optional: true }),
    autoSync: false,
  });
}

function searchOptions(params: Params): W.ResolveUserKeyOptions {
  return {
    account: numberParam(params, "account", { optional: true }),
    passphrase: stringParam(params, "passphrase", { optional: true }),
    count: boundedParam(params, "count", MAX_KEY_SEARCH),
    includeChange: param(params, "includeChange") === undefined ? undefined : boolParam(params, "includeChange"),
    includeLegacy: param(params, "includeLegacy") === undefined ? undefined : boolParam(params, "includeLegacy"),
  };
}

function maxFee(params: Params) {
  return {
    maxFeeSats: bigintParam(params, "maxFeeSats"),
    maxFeeRateSatVb: numberParam(params, "maxFeeRateSatVb", { optional: true }),
  };
}

// ── actions ──────────────────────────────────────────────────────────────────

const actions: ActionTable = {
  // Daemon identity & quorum
  fetchNodeInfo: (p) => V.fetchNodeInfo(daemon(p)),
  assertDaemonChainId: (p) => V.assertDaemonChainId(stringParam(p, "expectedChainId"), daemon(p)),
  chainIdForWalletChain: (p) => V.chainIdForWalletChain(walletChain(p)),
  fetchValidatorNodeKeys: (p) => {
    const { baseUrl, allowInsecureHttp } = daemon(p);
    return V.fetchValidatorNodeKeys({
      endpoint: `${baseUrl}/tachi_validators`,
      allowInsecureHttp,
      expectedChainId: stringParam(p, "expectedChainId", { optional: true }),
      expectedCount: numberParam(p, "expectedCount", { optional: true }),
    });
  },
  fetchConsensusQuorum: (p) => {
    const { baseUrl, allowInsecureHttp } = daemon(p);
    return V.fetchConsensusQuorum({
      baseUrl,
      allowInsecureHttp,
      cosignThreshold: numberParam(p, "cosignThreshold", { optional: true }),
      expectedChainId: stringParam(p, "expectedChainId", { optional: true }),
    });
  },
  parseValidatorSet: (p) => V.parseValidatorSet(objectParam(p, "raw") as V.ValidatorsRpcResponse),
  parseConsensusQuorum: (p) => V.parseConsensusQuorum(objectParam(p, "raw") as V.ValidatorsRpcResponse),
  sortQuorumCompressed: async (p) => V.sortQuorumCompressed((await quorum(p)).nodePubkeys),
  quorumAggregateKey: async (p) => V.quorumAggregateKey((await quorum(p)).nodePubkeys),

  // Read-only daemon queries
  getVtxo: (p) => V.getVtxo(stringParam(p, "id"), daemon(p)),
  getLockedVtxos: (p) => V.getLockedVtxos(stringParam(p, "vault"), daemon(p)),
  getAddressVtxos: (p) =>
    V.getAddressVtxos(stringParam(p, "address"), { ...daemon(p), includeSpent: boolParam(p, "includeSpent") }),
  getBalance: (p) => V.getBalance(stringParam(p, "address"), daemon(p)),
  listVtxos: (p) =>
    V.listVtxos({
      ...daemon(p),
      page: numberParam(p, "page", { optional: true }),
      pageSize: numberParam(p, "pageSize", { optional: true }),
    }),
  listVaults: (p) =>
    V.listVaults(stringParam(p, "user"), {
      ...daemon(p),
      page: numberParam(p, "page", { optional: true }),
      pageSize: numberParam(p, "pageSize", { optional: true }),
    }),
  getFeeEstimate: (p) => V.getFeeEstimate(daemon(p)),

  // Constants
  constants: () => ({
    NUMS_INTERNAL_KEY: V.NUMS_INTERNAL_KEY,
    LEAF_VERSION_TAPSCRIPT: V.LEAF_VERSION_TAPSCRIPT,
    DEFAULT_THRESHOLD: V.DEFAULT_THRESHOLD,
    DEFAULT_TOTAL_NODES: V.DEFAULT_TOTAL_NODES,
    DEFAULT_CSV_BLOCKS: V.DEFAULT_CSV_BLOCKS,
    DEFAULT_MAX_FEE_RATE_SAT_VB: V.DEFAULT_MAX_FEE_RATE_SAT_VB,
    DUST_RELAY_FEE_SATS_PER_KVB: V.DUST_RELAY_FEE_SATS_PER_KVB,
    DAEMON_MIN_TO_LOCAL_SATS: V.DAEMON_MIN_TO_LOCAL_SATS,
    DAEMON_MAX_IMPLIED_FEE_SATS: V.DAEMON_MAX_IMPLIED_FEE_SATS,
    VAULT_OPEN_PAYLOAD_LEN: V.VAULT_OPEN_PAYLOAD_LEN,
    MAX_VAULT_NAME_LEN: V.MAX_VAULT_NAME_LEN,
    VAULT_CLOSE_PAYLOAD_LEN: V.VAULT_CLOSE_PAYLOAD_LEN,
    VAULT_ID_LEN: V.VAULT_ID_LEN,
    MAX_STATE_NUM: V.MAX_STATE_NUM,
    OBFUSCATOR_LEN: V.OBFUSCATOR_LEN,
    SEQUENCE_LOCKTIME_DISABLED: V.SEQUENCE_LOCKTIME_DISABLED,
    TIMELOCK_SHIFT: V.TIMELOCK_SHIFT,
    COSIGN_TOPIC: V.COSIGN_TOPIC,
    VAULT_PROTOCOL_TOPIC: V.VAULT_PROTOCOL_TOPIC,
    SUPPORTED_WALLET_CHAINS: V.SUPPORTED_WALLET_CHAINS,
    DEFAULT_WALLET_CHAIN: V.DEFAULT_WALLET_CHAIN,
    SATS_PER_BTC: W.SATS_PER_BTC,
    DUST_THRESHOLD_SATS: W.DUST_THRESHOLD_SATS,
    SAFE_DUST_THRESHOLD_SATS: W.SAFE_DUST_THRESHOLD_SATS,
  }),

  // Scripts & addresses
  buildCooperativeScript: async (p) => {
    const q = await quorum(p);
    return V.buildCooperativeScript({ userPubkey: stringParam(p, "userPubkey"), ...q });
  },
  buildExitScript: (p) =>
    V.buildExitScript({
      userPubkey: stringParam(p, "userPubkey"),
      csvBlocks: numberParam(p, "csvBlocks", { optional: true }),
    }),
  describeTapscript: (p) => V.describeTapscript(hexParam(p, "script")),
  buildVaultP2tr: async (p) => {
    const q = await quorum(p);
    return V.buildVaultP2tr({
      network: vaultNetwork(p),
      userPubkey: stringParam(p, "userPubkey"),
      ...q,
      csvBlocks: numberParam(p, "csvBlocks", { optional: true }),
    });
  },
  verifyVaultP2tr: (p) => {
    V.verifyVaultP2tr(vaultP2trFromWire(objectParam(p, "p2tr")));
    return { valid: true };
  },
  createVault: async (p) => {
    if (param(p, "mnemonic") === undefined) return vaultFrom(p);
    const q = await quorum(p);
    return V.createVault({
      network: vaultNetwork(p),
      userKeyDescriptor: W.deriveUserKey(mnemonicParam(p), W.getWalletNetwork(walletChain(p)), {
        index: numberParam(p, "userKeyIndex", { optional: true }),
        passphrase: stringParam(p, "passphrase", { optional: true }),
      }),
      nodePubkeys: q.nodePubkeys,
      threshold: q.threshold,
      csvBlocks: numberParam(p, "csvBlocks", { optional: true }),
    });
  },
  vaultOpenPayloadFromVault: async (p) => {
    const vault = await vaultFrom(p);
    const payload = V.vaultOpenPayloadFromVault(
      vault,
      { fundingTxid: V.spendTxidFromDisplay(stringParam(p, "fundingTxid")), fundingVout: numberParam(p, "fundingVout") },
      { name: stringParam(p, "name", { optional: true }) },
    );
    return { payload, encoded: V.encodeVaultOpenPayload(payload) };
  },
  encodeVaultOpenPayload: (p) =>
    V.encodeVaultOpenPayload({
      fundingTxid: hexParam(p, "fundingTxid", 32),
      fundingVout: numberParam(p, "fundingVout"),
      userKey: hexParam(p, "userKey", 33),
      csvDelay: numberParam(p, "csvDelay"),
      name: stringParam(p, "name", { optional: true }),
    }),
  decodeVaultOpenPayload: (p) => V.decodeVaultOpenPayload(hexParam(p, "data")),
  validateVaultName: (p) => {
    V.validateVaultName(stringParam(p, "name"));
    return { valid: true };
  },
  deriveVaultId: (p) => V.deriveVaultId(hexParam(p, "fundingTxid", 32), numberParam(p, "fundingVout")),
  encodeVaultClosePayload: (p) =>
    V.encodeVaultClosePayload({ vaultId: hexParam(p, "vaultId", 32), spendTxid: hexParam(p, "spendTxid", 32) }),
  decodeVaultClosePayload: (p) => V.decodeVaultClosePayload(hexParam(p, "data")),
  spendTxidFromDisplay: (p) => V.spendTxidFromDisplay(stringParam(p, "displayHex")),
  encodeLockConsentPayload: (p) =>
    V.encodeLockConsentPayload({
      vaultId: hexParam(p, "vaultId", 32),
      ownerSig: hexParam(p, "ownerSig", 64, { optional: true }),
    }),
  decodeLockConsentPayload: (p) => V.decodeLockConsentPayload(hexParam(p, "data")),
  toSelfDelayForBalance: (p) => V.toSelfDelayForBalance(bigintParam(p, "balanceSats")),
  buildToLocalScript: async (p) => {
    const q = await quorum(p);
    return V.buildToLocalScript({
      ...q,
      userDelayedPubkey: stringParam(p, "userDelayedPubkey"),
      toSelfDelay: numberParam(p, "toSelfDelay"),
    });
  },
  buildToLocalP2trOutput: async (p) => {
    const q = await quorum(p);
    return V.buildToLocalP2trOutput({
      network: vaultNetwork(p),
      ...q,
      userDelayedPubkey: stringParam(p, "userDelayedPubkey"),
      toSelfDelay: numberParam(p, "toSelfDelay"),
    });
  },
  dustThresholdSats: (p) => {
    const script = scriptParam(p);
    if (!V.isWitnessProgramScript(script)) throw new InputError("dustThresholdSats only applies to witness-program scripts");
    return V.dustThresholdSats(script, bigintParam(p, "dustRelayFeeSatsPerKvB", { optional: true }));
  },
  isWitnessProgramScript: (p) => V.isWitnessProgramScript(scriptParam(p)),

  // Pubkey helpers
  parsePubkeyHex: (p) => V.parsePubkeyHex(stringParam(p, "hex")),
  hexToXOnly: (p) => V.hexToXOnly(stringParam(p, "hex")),
  normalizeCompressed: (p) => V.normalizeCompressed(stringParam(p, "hex")),
  resolveBitcoinNetwork: (p) => V.resolveBitcoinNetwork(vaultNetwork(p)),
  resolveWalletNetwork: (p) => V.resolveWalletNetwork(walletChain(p)),

  // State hints
  deriveStateObfuscator: async (p) => {
    const agg = hexParam(p, "quorumAggKey", undefined, { optional: true }) ?? V.quorumAggregateKey((await quorum(p)).nodePubkeys);
    return V.deriveStateObfuscator(hexParam(p, "userKey", 33), agg);
  },
  encodeStateHint: (p) => V.encodeStateHint(bigintParam(p, "stateNum"), hexParam(p, "obfuscator", V.OBFUSCATOR_LEN)),
  decodeStateHint: (p) =>
    V.decodeStateHint(numberParam(p, "sequence"), numberParam(p, "locktime"), hexParam(p, "obfuscator", V.OBFUSCATOR_LEN)),
  readStateHintFromPsbt: (p) => V.readStateHintFromPsbt(psbtParam(p), hexParam(p, "obfuscator", V.OBFUSCATOR_LEN)),

  // Cosign gossip messages
  encodeVaultCosignAnnouncement: (p) =>
    V.encodeVaultCosignAnnouncement({
      vaultId: hexParam(p, "vaultId", 32),
      stateNum: bigintParam(p, "stateNum"),
      sighash: hexParam(p, "sighash", 32),
      signerPub: hexParam(p, "signerPub", 32),
      signature: hexParam(p, "signature", 64),
    }),
  decodeVaultCosignAnnouncement: (p) => {
    const input = param(p, "input");
    if (typeof input !== "string" && (typeof input !== "object" || input === null)) {
      throw new InputError("params.input must be the announcement JSON (string or object)");
    }
    return V.decodeVaultCosignAnnouncement(input);
  },

  // Cooperative VTXO transfer PSBTs
  buildVtxoPsbt: async (p) => {
    const vault = await vaultFrom(p);
    const built = V.buildVtxoPsbt({
      vault,
      inputs: objectArray(p, "inputs").map((f, i) => utxoFrom(f, `params.inputs[${i}]`, vault.p2tr.output)),
      outputs: outputsParam(p, "outputs"),
      feeSats: bigintParam(p, "feeSats"),
      sequence: numberParam(p, "sequence", { optional: true }),
    });
    return { ...psbtOut(built.psbt), controlBlock: built.controlBlock };
  },
  verifyVtxoPsbt: async (p) => {
    V.verifyVtxoPsbt(psbtParam(p), await vaultFrom(p), maxFee(p));
    return { valid: true };
  },
  signVtxoPsbtAsUser: async (p) => {
    const psbt = psbtParam(p);
    await V.signVtxoPsbtAsUser(psbt, signerParam(p), await vaultFrom(p), maxFee(p));
    return psbtOut(psbt);
  },
  finalizeVtxoPsbt: async (p) => ({ txHex: V.finalizeVtxoPsbt(psbtParam(p), await vaultFrom(p), maxFee(p)) }),
  transferTxToWire: async (p) => V.transferTxToWire(psbtParam(p), await vaultFrom(p)),
  cosignTransfer: async (p) => {
    const psbt = psbtParam(p);
    const { baseUrl, allowInsecureHttp, apiKey } = daemon(p);
    const result = await V.cosignTransfer(psbt, await vaultFrom(p), {
      url: `${baseUrl}/tachi_signTransfer`,
      allowInsecureHttp,
      apiKey,
    });
    return { ...result, ...psbtOut(psbt) };
  },

  // Cooperative refund into the to_local commitment
  buildRefundPsbt: async (p) => {
    const vault = await vaultFrom(p);
    const toLocal = toLocalFor(vault);
    const built = V.buildRefundPsbt({
      vault,
      funding: fundingParam(p, "funding", vault.p2tr.output),
      toLocal,
      userValueSats: bigintParam(p, "userValueSats"),
      extraOutputs: param(p, "extraOutputs") === undefined ? undefined : outputsParam(p, "extraOutputs"),
      feeSats: bigintParam(p, "feeSats"),
    });
    return { ...psbtOut(built.psbt), controlBlock: built.controlBlock, toLocalAddress: toLocal.address };
  },
  verifyRefundPsbt: async (p) => {
    const vault = await vaultFrom(p);
    V.verifyRefundPsbt(psbtParam(p), vault, refundOptions(p, vault));
    return { valid: true };
  },
  signRefundPsbtAsUser: async (p) => {
    const vault = await vaultFrom(p);
    const psbt = psbtParam(p);
    await V.signRefundPsbtAsUser(psbt, signerParam(p), vault, refundOptions(p, vault));
    return psbtOut(psbt);
  },
  refundTxToWire: async (p) => V.refundTxToWire(psbtParam(p), await vaultFrom(p)),
  cosignRefund: async (p) => {
    const psbt = psbtParam(p);
    const { baseUrl, allowInsecureHttp, apiKey } = daemon(p);
    const result = await V.cosignRefund(psbt, await vaultFrom(p), {
      url: `${baseUrl}/tachi_signTransaction`,
      allowInsecureHttp,
      apiKey,
    });
    return { ...result, ...psbtOut(psbt) };
  },
  finalizeRefundPsbt: async (p) => {
    const vault = await vaultFrom(p);
    return { txHex: V.finalizeRefundPsbt(psbtParam(p), vault, refundOptions(p, vault)) };
  },

  // Unilateral exit (exit leaf, CSV-gated, user only)
  buildUnilateralExitPsbt: async (p) => {
    const vault = await vaultFrom(p);
    const built = V.buildUnilateralExitPsbt({
      vault,
      funding: fundingParam(p, "funding", vault.p2tr.output),
      outputs: outputsParam(p, "outputs"),
      feeSats: bigintParam(p, "feeSats"),
      sequence: numberParam(p, "sequence", { optional: true }),
    });
    return { ...psbtOut(built.psbt), controlBlock: built.controlBlock, sequence: built.sequence };
  },
  verifyUnilateralExitPsbt: async (p) => {
    const vault = await vaultFrom(p);
    V.verifyUnilateralExitPsbt(psbtParam(p), vault, { ...exitOptions(p, vault), expectedUserKey: vault.userKey.xOnly });
    return { valid: true };
  },
  signUnilateralExitPsbtAsUser: async (p) => {
    const vault = await vaultFrom(p);
    const psbt = psbtParam(p);
    await V.signUnilateralExitPsbtAsUser(psbt, signerParam(p), vault, exitOptions(p, vault));
    return psbtOut(psbt);
  },
  finalizeUnilateralExitPsbt: async (p) => {
    const vault = await vaultFrom(p);
    const opts = { ...exitOptions(p, vault), expectedUserKey: vault.userKey.xOnly };
    return { txHex: V.finalizeUnilateralExitPsbt(psbtParam(p), vault, opts) };
  },

  // Claiming a confirmed refund's to_local through its self-exit branch
  buildToLocalSelfExitPsbt: async (p) => {
    const toLocal = toLocalFor(await vaultFrom(p));
    const built = V.buildToLocalSelfExitPsbt({
      toLocal,
      funding: fundingParam(p, "funding", toLocal.output),
      outputs: outputsParam(p, "outputs"),
      feeSats: bigintParam(p, "feeSats"),
      sequence: numberParam(p, "sequence", { optional: true }),
    });
    return { ...psbtOut(built.psbt), controlBlock: built.controlBlock, sequence: built.sequence, toLocalAddress: toLocal.address };
  },
  verifyToLocalSelfExitPsbt: async (p) => {
    const toLocal = toLocalFor(await vaultFrom(p));
    V.verifyToLocalSelfExitPsbt(psbtParam(p), toLocal, { ...toLocalOptions(p, toLocal), expectedDelayedPubkey: toLocal.delayedPubkey });
    return { valid: true };
  },
  signToLocalSelfExitPsbtAsUser: async (p) => {
    const toLocal = toLocalFor(await vaultFrom(p));
    const psbt = psbtParam(p);
    await V.signToLocalSelfExitPsbtAsUser(psbt, signerParam(p), toLocal, toLocalOptions(p, toLocal));
    return psbtOut(psbt);
  },
  finalizeToLocalSelfExitPsbt: async (p) => {
    const toLocal = toLocalFor(await vaultFrom(p));
    const opts = { ...toLocalOptions(p, toLocal), expectedDelayedPubkey: toLocal.delayedPubkey };
    return { txHex: V.finalizeToLocalSelfExitPsbt(psbtParam(p), toLocal, opts) };
  },
  estimateFinalizedVsize: (p) => {
    const lengths = arrayParam(p, "witnessItemLengths").map((row, i) => {
      if (!Array.isArray(row) || !row.every((n) => Number.isSafeInteger(n) && n >= 0)) {
        throw new InputError(`params.witnessItemLengths[${i}] must be an array of byte lengths`);
      }
      return row as number[];
    });
    return V.estimateFinalizedVsize(psbtParam(p), lengths);
  },

  // Wallet, discovery & recovery (mnemonic-based, testnet only)
  importUserWallet: async (p) => {
    const imported = await V.importUserWallet({
      mnemonic: mnemonicParam(p),
      network: walletChain(p),
      rpcConfig: { url: W.getWalletNetwork(walletChain(p)).rpc.jsonRpc },
      passphrase: stringParam(p, "passphrase", { optional: true }),
      account: numberParam(p, "account", { optional: true }),
      autoSync: param(p, "autoSync") === undefined ? true : boolParam(p, "autoSync"),
    });
    try {
      const { receiveAddress, balance, utxos, synced, chain } = imported;
      return { receiveAddress, balance, utxos, synced, chain, info: imported.wallet.info };
    } finally {
      imported.lock();
    }
  },
  syncUserWallet: async (p) => {
    const imported = await walletFromMnemonic(p);
    try {
      return await V.syncUserWallet(imported.wallet);
    } finally {
      imported.lock();
    }
  },
  discoverVaults: async (p) => {
    const failures: { vaultId: string; userKeyIndex: number; error: string }[] = [];
    const onVaultError = (f: V.VaultDiscoveryFailure) =>
      failures.push({
        vaultId: f.summary.vaultId,
        userKeyIndex: f.userKeyIndex,
        error: f.error instanceof Error ? `${f.error.name}: ${f.error.message}` : String(f.error),
      });
    const q = await quorum(p);
    const common = {
      network: vaultNetwork(p),
      nodePubkeys: q.nodePubkeys,
      threshold: q.threshold,
      csvBlocks: numberParam(p, "csvBlocks", { optional: true }),
      query: daemon(p),
      onVaultError,
    };
    if (param(p, "mnemonic") === undefined) {
      const vaults = await V.discoverVaults({ ...common, userPubkey: stringParam(p, "userPubkey") });
      return { vaults, failures };
    }
    const imported = await walletFromMnemonic(p);
    try {
      const vaults = await V.discoverVaults({
        ...common,
        userWallet: imported.wallet,
        gapLimit: boundedParam(p, "gapLimit", MAX_GAP_LIMIT),
        maxIndex: boundedParam(p, "maxIndex", MAX_KEY_SEARCH),
      });
      return { vaults, failures };
    } finally {
      imported.lock();
    }
  },
  recoverVault: async (p) => {
    const q = await quorum(p);
    return V.recoverVault({
      mnemonic: mnemonicParam(p),
      recordedUserKey: stringParam(p, "recordedUserKey"),
      network: vaultNetwork(p),
      walletChain: walletChain(p),
      nodePubkeys: q.nodePubkeys,
      threshold: q.threshold,
      csvBlocks: numberParam(p, "csvBlocks", { optional: true }),
      search: searchOptions(p),
    });
  },
  identifyUserKey: (p) =>
    V.identifyUserKey({
      mnemonic: mnemonicParam(p),
      recordedUserKey: stringParam(p, "recordedUserKey"),
      walletChain: walletChain(p),
      search: searchOptions(p),
    }),
  depositToVault: async (p) => {
    const imported = await walletFromMnemonic(p);
    try {
      // The funding wallet and the vault owner are independent: with `userPubkey`
      // the deposit funds that key's vault (e.g. the playground key, which can then
      // sign registerVault); without it, the mnemonic's own key at userKeyIndex.
      const vault =
        param(p, "userPubkey") !== undefined
          ? await vaultFrom(p)
          : await quorum(p).then((q) =>
              V.createVault({
                network: vaultNetwork(p),
                userWallet: imported.wallet,
                userKeyIndex: numberParam(p, "userKeyIndex", { optional: true }),
                nodePubkeys: q.nodePubkeys,
                threshold: q.threshold,
                csvBlocks: numberParam(p, "csvBlocks", { optional: true }),
              }),
            );
      return await V.depositToVault({
        vault,
        userWallet: imported.wallet,
        rpc: hostedRpc(p),
        amountSats: bigintParam(p, "amountSats"),
        feeRateSatVb: numberParam(p, "feeRateSatVb"),
        maxFeeRateSatVb: numberParam(p, "maxFeeRateSatVb", { optional: true }),
      });
    } finally {
      imported.lock();
    }
  },
  registerVault: async (p) => {
    const vault = await vaultFrom(p);
    const { baseUrl, allowInsecureHttp } = daemon(p);
    const transport = { baseUrl, allowInsecureHttp };
    return V.registerVault({
      vault,
      outpoint: {
        fundingTxid: V.spendTxidFromDisplay(stringParam(p, "fundingTxid")),
        fundingVout: numberParam(p, "fundingVout"),
      },
      userSigner: signerParam(p),
      inputs: objectArray(p, "inputs").map((i, n) => ({ vtxoId: toBytes(i.vtxoId, `params.inputs[${n}].vtxoId`, 32) })),
      outputs: objectArray(p, "outputs").map((o, n) => ({
        owner: toBytes(o.owner, `params.outputs[${n}].owner`, 32),
        amount: toBigInt(o.amount, `params.outputs[${n}].amount`),
      })),
      feeSats: bigintParam(p, "feeSats"),
      name: stringParam(p, "name", { optional: true }),
      broadcast: { url: `${baseUrl}/tachi_txBroadcastSync`, allowInsecureHttp },
      account: transport,
      confirm: transport,
    });
  },

  // taurus-wallet-aggregator
  generateMnemonic: (p) => {
    const strength = numberParam(p, "strength", { optional: true }) ?? 128;
    if (![128, 160, 192, 224, 256].includes(strength)) throw new InputError("params.strength must be 128, 160, 192, 224 or 256");
    return W.generateMnemonic(strength as 128 | 160 | 192 | 224 | 256);
  },
  validateMnemonic: (p) => ({ valid: W.validateMnemonic(mnemonicParam(p)) }),
  normalizeMnemonic: (p) => {
    // Report what normalization did without echoing the secret back.
    const raw = mnemonicParam(p);
    const normalized = W.normalizeMnemonic(raw);
    return { wordCount: normalized.split(" ").length, changed: normalized !== raw, valid: W.validateMnemonic(normalized) };
  },
  deriveUserKey: (p) =>
    W.deriveUserKey(mnemonicParam(p), W.getWalletNetwork(walletChain(p)), {
      account: numberParam(p, "account", { optional: true }),
      index: numberParam(p, "index", { optional: true }),
      change: boolParam(p, "change"),
      passphrase: stringParam(p, "passphrase", { optional: true }),
    }),
  resolveUserKey: (p) =>
    W.resolveUserKey(mnemonicParam(p), W.getWalletNetwork(walletChain(p)), stringParam(p, "publicKey"), searchOptions(p)),
  buildAccountPath: (p) => W.buildAccountPath("p2wpkh", numberParam(p, "coinType"), numberParam(p, "account")),
  buildAddressPath: (p) =>
    W.buildAddressPath("p2wpkh", numberParam(p, "coinType"), numberParam(p, "account"), boolParam(p, "change"), numberParam(p, "index")),
  buildDescriptor: (p) =>
    W.buildDescriptor(
      "p2wpkh",
      stringParam(p, "fingerprint"),
      stringParam(p, "accountPath"),
      stringParam(p, "accountXpub"),
      boolParam(p, "change"),
    ),
  btcToSats: (p) => W.btcToSats(stringParam(p, "btc")),
  satsToBtc: (p) => W.satsToBtc(bigintParam(p, "sats")),
  coerceSats: (p) => {
    const v = param(p, "value");
    if (typeof v !== "string" && typeof v !== "number") throw new InputError("params.value must be a string or number");
    return W.coerceSats(v);
  },
  estimateVsize: (p) => {
    const nOutputs = boundedParam(p, "nOutputs", MAX_TX_IO);
    const nInputs = boundedParam(p, "nInputs", MAX_TX_IO);
    if (nOutputs === undefined || nInputs === undefined) throw new InputError("params.nInputs and params.nOutputs are required");
    return W.estimateVsize("p2wpkh", Array.from({ length: nOutputs }, () => "p2wpkh" as const), nInputs);
  },
  selectCoins: (p) =>
    W.selectCoins({
      utxos: objectArray(p, "utxos").map((u, i) => ({
        txid: String(u.txid),
        vout: Number(u.vout ?? 0),
        valueSats: toBigInt(u.valueSats, `params.utxos[${i}].valueSats`),
        address: String(u.address ?? ""),
        scriptPubKey: String(u.scriptPubKey ?? ""),
        height: Number(u.height ?? 0),
        confirmations: Number(u.confirmations ?? 1),
        coinbase: Boolean(u.coinbase),
        derivationPath: typeof u.derivationPath === "string" ? u.derivationPath : null,
        change: Boolean(u.change),
        addressIndex: Number(u.addressIndex ?? 0),
      })),
      amountSats: bigintParam(p, "amountSats"),
      feeRate: numberParam(p, "feeRate"),
      inputAddressType: "p2wpkh",
      outputAddressType: "p2wpkh",
      sweep: boolParam(p, "sweep"),
    }),
  verifyBip322Signature: (p) => {
    const expected = stringParam(p, "expectedNetwork", { optional: true });
    if (expected !== undefined && !(VAULT_NETWORKS as readonly string[]).includes(expected)) {
      throw new InputError(`params.expectedNetwork must be one of ${VAULT_NETWORKS.join(", ")}`);
    }
    return W.verifyBip322Signature(
      stringParam(p, "address"),
      stringParam(p, "message"),
      stringParam(p, "signature"),
      expected as W.NetworkName | undefined,
    );
  },
  listNetworks: () => W.listNetworks(),
  getWalletNetwork: (p) => W.getWalletNetwork(walletChain(p)),
  isAddressOnNetwork: (p) => W.isAddressOnNetwork(stringParam(p, "address"), stringParam(p, "networkName")),
  validateAddress: (p) => {
    W.validateAddress(stringParam(p, "address"), stringParam(p, "networkName"));
    return { valid: true };
  },
  getUtxos: (p) =>
    W.getUtxos(W.getWalletNetwork(walletChain(p)), stringParam(p, "address"), {
      preferEsplora: param(p, "preferEsplora") === undefined ? undefined : boolParam(p, "preferEsplora"),
    }),
  estimateFeeRate: (p) => W.estimateFeeRate(hostedRpc(p), numberParam(p, "targetBlocks", { optional: true })),
  estimateFeeRateTagged: (p) => W.estimateFeeRateTagged(hostedRpc(p), numberParam(p, "targetBlocks", { optional: true })),
  getBlockchainInfo: (p) => W.getBlockchainInfo(hostedRpc(p)),
  getMempoolInfo: (p) => W.getMempoolInfo(hostedRpc(p)),
};

function refundOptions(p: Params, vault: V.Vault): V.VerifyRefundPsbtOptions {
  return {
    ...maxFee(p),
    toLocal: toLocalFor(vault),
    expectedUserValueSats: bigintParam(p, "userValueSats"),
    expectedDelayedPubkey: vault.userKey.xOnly,
  };
}

function exitOptions(p: Params, vault: V.Vault) {
  return { ...maxFee(p), minCsvBlocks: numberParam(p, "minCsvBlocks", { optional: true }) ?? vault.p2tr.exitLeaf.csvBlocks };
}

function toLocalOptions(p: Params, toLocal: V.ToLocalP2trOutput) {
  return { ...maxFee(p), minToSelfDelay: numberParam(p, "minToSelfDelay", { optional: true }) ?? toLocal.toSelfDelay };
}
