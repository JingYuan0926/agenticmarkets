import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import {
  DEFAULT_THRESHOLD,
  PAYMENT_REQUEST_MAX_MEMO_BYTES,
  TACHI_TX_SIGHASH_TAG_PREFIX,
  TACHI_TX_TYPE_DEPOSIT,
  TACHI_TX_TYPE_LOCK_FOR_VAULT,
  TACHI_TX_TYPE_PAYMENT_REQUEST,
  TACHI_TX_TYPE_PAYMENT_REQUEST_CANCEL,
  TACHI_TX_TYPE_PAYMENT_REQUEST_PAY,
  TACHI_TX_TYPE_TRANSFER,
  TACHI_TX_TYPE_VAULT_BREACH,
  TACHI_TX_TYPE_VAULT_CLOSE,
  TACHI_TX_TYPE_VAULT_OPEN,
  TACHI_TX_TYPE_VAULT_STATE_ADVANCE,
  TACHI_TX_TYPE_WITHDRAW,
  TACHI_TX_VERSION,
  broadcastTachiTx,
  broadcastVtxoToTachiMempool,
  buildTachiTxDeposit,
  buildTachiTxLedgerTransfer,
  buildTachiTxLockForVault,
  buildTachiTxPaymentRequest,
  buildTachiTxPaymentRequestCancel,
  buildTachiTxPaymentRequestPay,
  buildTachiTxVaultClose,
  buildTachiTxVaultOpen,
  buildTachiTxTransfer,
  computeVtxoId,
  createVault,
  decodePaymentRequestPayload,
  decodeTachiTx,
  decodeTachiTxOnDaemon,
  encodePaymentRequestPayload,
  encodeTachiTx,
  encodeTachiTxBase64,
  fetchConsensusQuorum,
  getAccountNonce,
  getTachiTx,
  lockConsentSigHash,
  resolveBitcoinNetwork,
  signTachiTx,
  summarizeTachiTxValue,
  tachiTxHash,
  tachiTxSigHash,
  toXOnly,
  validateTachiTxOnDaemon,
  vtxoIdFromDeposit,
  waitForTachiTxCommit,
  waitForVtxoCommit,
  withLockConsent,
  xOnlyFromAddress,
  type TachiTx,
  type TachiTxType,
  type TaprootSigner,
  type Vault,
  type VaultNetworkName,
} from "@tachibtc/taurus-vault-core";
import { Psbt } from "bitcoinjs-lib";
import {
  InputError,
  arrayParam,
  bigintParam,
  boolParam,
  dispatch,
  hexParam,
  numberParam,
  objectParam,
  param,
  rpcUrlParam,
  stringParam,
  toBigInt,
  toBytes,
  type ActionTable,
  type Params,
} from "../_shared/json";

/**
 * Native (non-EVM) Tachi ledger transactions via @tachibtc/taurus-vault-core,
 * which needs Node crypto/Buffer and so runs here rather than in the browser.
 *
 * Transactions travel between browser and server as their wire hex
 * (`encodeTachiTx`), or as the JSON form this route returns (bytes as hex,
 * bigints as decimal strings). `params.secretKeyHex` is used only to build a
 * signer for one call; it is never logged or returned.
 */

const TYPE_NAMES: Record<number, string> = {
  [TACHI_TX_TYPE_TRANSFER]: "transfer",
  [TACHI_TX_TYPE_DEPOSIT]: "deposit",
  [TACHI_TX_TYPE_WITHDRAW]: "withdraw",
  [TACHI_TX_TYPE_LOCK_FOR_VAULT]: "lock_for_vault",
  [TACHI_TX_TYPE_VAULT_OPEN]: "vault_open",
  [TACHI_TX_TYPE_VAULT_STATE_ADVANCE]: "vault_state_advance",
  [TACHI_TX_TYPE_VAULT_CLOSE]: "vault_close",
  [TACHI_TX_TYPE_VAULT_BREACH]: "vault_breach",
  [TACHI_TX_TYPE_PAYMENT_REQUEST]: "payment_request",
  [TACHI_TX_TYPE_PAYMENT_REQUEST_PAY]: "payment_request_pay",
  [TACHI_TX_TYPE_PAYMENT_REQUEST_CANCEL]: "payment_request_cancel",
};

// tsconfig targets ES2017, which has no bigint literals.
const ZERO = BigInt(0);
const MAX_WAIT_MS = 120_000;

// ── param parsing ────────────────────────────────────────────────────────────

function networkParam(params: Params): VaultNetworkName {
  const name = stringParam(params, "network", { optional: true }) ?? "signet";
  if (!["mainnet", "testnet", "signet", "regtest"].includes(name)) {
    throw new InputError('params.network must be "signet", "regtest", "testnet" or "mainnet"');
  }
  return name as VaultNetworkName;
}

/** A taproot address (tb1p…/bcrt1p…) or a 32/33-byte pubkey hex, reduced to x-only. */
function toXOnlyKey(v: unknown, label: string, network: VaultNetworkName): Buffer {
  if (typeof v !== "string") throw new InputError(`${label} must be a taproot address or pubkey hex`);
  const s = v.trim();
  if (/^(bc|tb|bcrt)1p/i.test(s)) return xOnlyFromAddress(s, resolveBitcoinNetwork(network), label);
  return Buffer.from(toXOnly(toBytes(s, label, [32, 33])));
}

function keyParam(params: Params, name: string): Buffer {
  const v = param(params, name);
  if (v === undefined) throw new InputError(`params.${name} is required`);
  return toXOnlyKey(v, `params.${name}`, networkParam(params));
}

function objectAt(v: unknown, label: string): Params {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new InputError(`${label} must be an object`);
  return v as Params;
}

function u32At(v: unknown, label: string): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 0xffff_ffff) {
    throw new InputError(`${label} must be a u32 integer`);
  }
  return n;
}

/** `[{ vtxoId, valueSats }]` — VTXOs spent by a ledger transfer. */
function ledgerInputsParam(params: Params) {
  return arrayParam(params, "inputs").map((raw, i) => {
    const o = objectAt(raw, `inputs[${i}]`);
    return {
      vtxoId: toBytes(o.vtxoId, `inputs[${i}].vtxoId`, 32),
      valueSats: toBigInt(o.valueSats, `inputs[${i}].valueSats`),
    };
  });
}

/** Sender, inputs, fee and nonce shared by every ledger-spend builder. */
function ledgerSpendParams(params: Params) {
  return {
    senderXOnly: keyParam(params, "sender"),
    inputs: ledgerInputsParam(params),
    feeSats: bigintParam(params, "feeSats"),
    nonce: bigintParam(params, "nonce", { optional: true }) ?? ZERO,
  };
}

function inputTotal(inputs: readonly { valueSats: bigint }[]): bigint {
  return inputs.reduce((sum, i) => sum + i.valueSats, ZERO);
}

/** A TachiTx as returned by this route (`tx` JSON) — the inverse of toWire. */
function txFromJson(o: Params): TachiTx {
  const bytes = (v: unknown, label: string, len?: number) => toBytes(v ?? "", label, len);
  const list = (v: unknown, label: string) => {
    if (!Array.isArray(v)) throw new InputError(`${label} must be an array`);
    return v.map((x, i) => objectAt(x, `${label}[${i}]`));
  };
  return {
    version: u32At(o.version ?? TACHI_TX_VERSION, "tx.version"),
    type: u32At(o.type, "tx.type") as TachiTxType,
    inputs: list(o.inputs, "tx.inputs").map((inp, i) => ({
      vtxoId: bytes(inp.vtxoId, `tx.inputs[${i}].vtxoId`, 32),
      txid: bytes(inp.txid, `tx.inputs[${i}].txid`, 32),
      vout: u32At(inp.vout ?? 0, `tx.inputs[${i}].vout`),
      valueSats: toBigInt(inp.valueSats ?? 0, `tx.inputs[${i}].valueSats`),
      sigScript: bytes(inp.sigScript, `tx.inputs[${i}].sigScript`),
    })),
    outputs: list(o.outputs, "tx.outputs").map((out, i) => ({
      owner: bytes(out.owner, `tx.outputs[${i}].owner`, 32),
      amount: toBigInt(out.amount, `tx.outputs[${i}].amount`),
      script: bytes(out.script, `tx.outputs[${i}].script`),
    })),
    fee: toBigInt(o.fee, "tx.fee"),
    nonce: toBigInt(o.nonce ?? 0, "tx.nonce"),
    pubKey: bytes(o.pubKey, "tx.pubKey", 32),
    signature: bytes(o.signature, "tx.signature"),
    psbtPayload: bytes(o.psbtPayload, "tx.psbtPayload"),
    vaultPayload: bytes(o.vaultPayload, "tx.vaultPayload"),
  };
}

/** `params[name]`: wire hex (as encodeTachiTx produces) or the JSON tx object. */
function txParam(params: Params, name = "tx"): TachiTx {
  const v = param(params, name);
  if (v === undefined) throw new InputError(`params.${name} is required (tx hex or tx JSON)`);
  if (typeof v === "string") return decodeTachiTx(toBytes(v, `params.${name}`));
  return txFromJson(objectAt(v, `params.${name}`));
}

/** For daemon calls: raw bytes pass through untouched so the daemon sees exactly what was sent. */
function txOrBytesParam(params: Params): TachiTx | Buffer {
  const v = param(params, "tx");
  return typeof v === "string" ? toBytes(v, "params.tx") : txParam(params);
}

function chainIdParam(params: Params): string | undefined {
  return stringParam(params, "chainId", { optional: true })?.trim() || undefined;
}

/** BIP-340 signer for one request, from a 32-byte secret key the browser sends. */
function signerParam(params: Params) {
  const sk = hexParam(params, "secretKeyHex", 32);
  if (!secp256k1.utils.isValidSecretKey(sk)) throw new InputError("params.secretKeyHex is not a valid secp256k1 secret key");
  return {
    publicKey: Buffer.from(schnorr.getPublicKey(sk)),
    sign: (hash: Uint8Array) => secp256k1.sign(hash, sk, { prehash: false }),
    signSchnorr: (hash: Uint8Array) => schnorr.sign(hash, sk),
  } satisfies TaprootSigner;
}

/**
 * The vault a PSBT-backed transfer spends from, rebuilt from `userPubkey`, the
 * node quorum (`nodePubkeys` + `threshold`, else the daemon's live consensus
 * quorum) and `csvBlocks`. createVault re-verifies the resulting P2TR.
 */
async function vaultParam(params: Params): Promise<Vault> {
  const explicitNodes = param(params, "nodePubkeys");
  const threshold = numberParam(params, "threshold", { optional: true });
  let nodePubkeys: string[];
  let liveThreshold: number | undefined;
  if (explicitNodes === undefined) {
    const { baseUrl, allowInsecureHttp } = rpcUrlParam(params);
    const live = await fetchConsensusQuorum({ baseUrl, allowInsecureHttp });
    nodePubkeys = [...live.nodePubkeys];
    liveThreshold = live.threshold;
  } else {
    nodePubkeys = arrayParam(params, "nodePubkeys").map((v, i) => {
      if (typeof v !== "string") throw new InputError(`params.nodePubkeys[${i}] must be a hex string`);
      return v;
    });
  }
  return createVault({
    network: networkParam(params),
    userPubkey: hexParam(params, "userPubkey", [32, 33]),
    nodePubkeys,
    threshold: threshold ?? liveThreshold ?? DEFAULT_THRESHOLD,
    csvBlocks: numberParam(params, "csvBlocks", { optional: true }),
  });
}

function psbtParam(params: Params): Psbt {
  const raw = stringParam(params, "psbt").trim();
  try {
    return /^(0x)?[0-9a-f]+$/i.test(raw) ? Psbt.fromHex(raw.replace(/^0x/i, "")) : Psbt.fromBase64(raw);
  } catch (e) {
    throw new InputError(`params.psbt is not a valid PSBT (base64 or hex): ${e instanceof Error ? e.message : String(e)}`);
  }
}

function waitParams(params: Params) {
  const overallTimeoutMs = Math.min(numberParam(params, "overallTimeoutMs", { optional: true }) ?? 60_000, MAX_WAIT_MS);
  const pollIntervalMs = Math.max(numberParam(params, "pollIntervalMs", { optional: true }) ?? 1_000, 250);
  return { overallTimeoutMs, pollIntervalMs };
}

// ── results ──────────────────────────────────────────────────────────────────

/**
 * Everything a signer needs to review a tx: its wire form, the sighash it
 * signs, its hash once signed (= the payment request id for a request), and
 * the value summary (pass `inputTotalSats` to get `burnedSats`).
 */
function describe(tx: TachiTx, inputTotalSats?: bigint) {
  const signed = tx.signature.length > 0;
  return {
    typeName: TYPE_NAMES[tx.type] ?? `unknown(0x${tx.type.toString(16)})`,
    signed,
    txHex: encodeTachiTx(tx),
    sigHash: tachiTxSigHash(tx),
    txHash: signed ? tachiTxHash(tx) : null,
    summary: summarizeTachiTxValue(tx, inputTotalSats),
    tx,
  };
}

function optionalInputTotal(params: Params) {
  return bigintParam(params, "inputTotalSats", { optional: true });
}

// ── actions ──────────────────────────────────────────────────────────────────

const actions: ActionTable = {
  constants: () => ({
    TACHI_TX_VERSION,
    TACHI_TX_SIGHASH_TAG_PREFIX,
    PAYMENT_REQUEST_MAX_MEMO_BYTES,
    TACHI_TX_TYPE_TRANSFER,
    TACHI_TX_TYPE_DEPOSIT,
    TACHI_TX_TYPE_WITHDRAW,
    TACHI_TX_TYPE_LOCK_FOR_VAULT,
    TACHI_TX_TYPE_VAULT_OPEN,
    TACHI_TX_TYPE_VAULT_STATE_ADVANCE,
    TACHI_TX_TYPE_VAULT_CLOSE,
    TACHI_TX_TYPE_VAULT_BREACH,
    TACHI_TX_TYPE_PAYMENT_REQUEST,
    TACHI_TX_TYPE_PAYMENT_REQUEST_PAY,
    TACHI_TX_TYPE_PAYMENT_REQUEST_CANCEL,
  }),

  // builders (all return describe(unsignedTx))
  buildTachiTxLedgerTransfer: (p) => {
    const spend = ledgerSpendParams(p);
    const tx = buildTachiTxLedgerTransfer({ ...spend, to: keyParam(p, "to"), amountSats: bigintParam(p, "amountSats") });
    return describe(tx, inputTotal(spend.inputs));
  },

  /**
   * The SDK's ledger-transfer builder takes one recipient. A batch reuses it
   * for the total (so it checks fee, nonce, coverage and change exactly as for
   * a single payment), then splits that one payment output into one output per
   * recipient. Value is unchanged: sum(inputs) = sum(outputs) + fee.
   */
  buildBatchLedgerTransfer: (p) => {
    const spend = ledgerSpendParams(p);
    const network = networkParam(p);
    const payments = arrayParam(p, "payments").map((raw, i) => {
      const o = objectAt(raw, `payments[${i}]`);
      const owner = toXOnlyKey(o.to, `payments[${i}].to`, network);
      const amount = toBigInt(o.amountSats, `payments[${i}].amountSats`);
      if (amount <= ZERO) throw new InputError(`payments[${i}].amountSats must be > 0`);
      if (owner.equals(spend.senderXOnly)) throw new InputError(`payments[${i}].to is the sender`);
      return { owner, amount, script: Buffer.alloc(0) };
    });
    if (payments.length === 0) throw new InputError("params.payments needs at least one recipient");
    const total = payments.reduce((sum, x) => sum + x.amount, ZERO);
    const single = buildTachiTxLedgerTransfer({ ...spend, to: payments[0].owner, amountSats: total });
    const change = single.outputs.slice(1);
    return describe({ ...single, outputs: [...payments, ...change] }, inputTotal(spend.inputs));
  },

  buildTachiTxPaymentRequest: (p) => {
    const spend = ledgerSpendParams(p);
    const tx = buildTachiTxPaymentRequest({
      ...spend,
      amountSats: bigintParam(p, "amountSats"),
      expiryHeight: bigintParam(p, "expiryHeight", { optional: true }) ?? ZERO,
      memo: stringParam(p, "memo", { optional: true }) ?? "",
    });
    return describe(tx, inputTotal(spend.inputs));
  },

  buildTachiTxPaymentRequestPay: (p) => {
    const spend = ledgerSpendParams(p);
    const tx = buildTachiTxPaymentRequestPay({
      ...spend,
      to: keyParam(p, "to"),
      amountSats: bigintParam(p, "amountSats"),
      requestId: hexParam(p, "requestId", 32),
    });
    return describe(tx, inputTotal(spend.inputs));
  },

  buildTachiTxPaymentRequestCancel: (p) => {
    const spend = ledgerSpendParams(p);
    const tx = buildTachiTxPaymentRequestCancel({ ...spend, requestId: hexParam(p, "requestId", 32) });
    return describe(tx, inputTotal(spend.inputs));
  },

  /** The L1 vault-spend envelope: wraps a buildVtxoPsbt PSBT (see the Vault section) for the ledger. */
  buildTachiTxTransfer: async (p) => {
    const vault = await vaultParam(p);
    const inputs = arrayParam(p, "inputs").map((raw, i) => {
      const o = objectAt(raw, `inputs[${i}]`);
      if (typeof o.txid !== "string") throw new InputError(`inputs[${i}].txid must be a 64-hex display txid`);
      return {
        txid: o.txid.trim(),
        vout: u32At(o.vout ?? 0, `inputs[${i}].vout`),
        valueSats: toBigInt(o.valueSats, `inputs[${i}].valueSats`),
        scriptPubKey:
          typeof o.scriptPubKey === "string" && o.scriptPubKey !== "" ? o.scriptPubKey : vault.p2tr.output.toString("hex"),
        vtxoId: o.vtxoId === undefined || o.vtxoId === "" ? undefined : toBytes(o.vtxoId, `inputs[${i}].vtxoId`, 32),
      };
    });
    const outputs = arrayParam(p, "outputs").map((raw, i) => {
      const o = objectAt(raw, `outputs[${i}]`);
      if (typeof o.address !== "string") throw new InputError(`outputs[${i}].address must be a string`);
      return { address: o.address.trim(), valueSats: toBigInt(o.valueSats, `outputs[${i}].valueSats`) };
    });
    const tx = buildTachiTxTransfer({
      vault,
      inputs,
      outputs,
      feeSats: bigintParam(p, "feeSats"),
      nonce: bigintParam(p, "nonce", { optional: true }) ?? ZERO,
      psbt: psbtParam(p),
    });
    return { ...describe(tx, inputTotal(inputs)), vaultAddress: vault.p2tr.address };
  },

  buildTachiTxDeposit: (p) =>
    describe(
      buildTachiTxDeposit({
        userXOnly: keyParam(p, "user"),
        amountSats: bigintParam(p, "amountSats"),
        nonce: bigintParam(p, "nonce", { optional: true }) ?? ZERO,
        feeSats: bigintParam(p, "feeSats", { optional: true }),
      }),
    ),

  buildTachiTxLockForVault: (p) =>
    describe(
      buildTachiTxLockForVault({
        senderXOnly: keyParam(p, "sender"),
        vaultId: hexParam(p, "vaultId", 32),
        vaultAddress: stringParam(p, "vaultAddress"),
        network: networkParam(p),
        inputs: arrayParam(p, "inputs").map((raw, i) => {
          const o = objectAt(raw, `inputs[${i}]`);
          return {
            vtxoId: toBytes(o.vtxoId, `inputs[${i}].vtxoId`, 32),
            txid: typeof o.txid === "string" && o.txid !== "" ? o.txid : undefined,
            vout: o.vout === undefined ? undefined : u32At(o.vout, `inputs[${i}].vout`),
            valueSats: toBigInt(o.valueSats, `inputs[${i}].valueSats`),
          };
        }),
        feeSats: bigintParam(p, "feeSats"),
        nonce: bigintParam(p, "nonce", { optional: true }) ?? ZERO,
      }),
    ),

  buildTachiTxVaultOpen: (p) => {
    const vo = objectParam(p, "vaultOpen");
    return describe(
      buildTachiTxVaultOpen({
        userXOnly: keyParam(p, "user"),
        vaultOpen: {
          fundingTxid: toBytes(vo.fundingTxid, "vaultOpen.fundingTxid", 32),
          fundingVout: u32At(vo.fundingVout, "vaultOpen.fundingVout"),
          userKey: toBytes(vo.userKey, "vaultOpen.userKey", 33),
          csvDelay: u32At(vo.csvDelay, "vaultOpen.csvDelay"),
          name: typeof vo.name === "string" && vo.name !== "" ? vo.name : undefined,
        },
        ...vaultFeeSpendParams(p),
      }),
    );
  },

  buildTachiTxVaultClose: (p) => {
    const vc = objectParam(p, "vaultClose");
    return describe(
      buildTachiTxVaultClose({
        userXOnly: keyParam(p, "user"),
        vaultClose: {
          vaultId: toBytes(vc.vaultId, "vaultClose.vaultId", 32),
          spendTxid: toBytes(vc.spendTxid, "vaultClose.spendTxid", 32),
        },
        ...vaultFeeSpendParams(p),
      }),
    );
  },

  // signing
  tachiTxSigHash: (p) => ({ sigHash: tachiTxSigHash(txParam(p), chainIdParam(p)), chainId: chainIdParam(p) ?? null }),

  signTachiTx: async (p) => {
    const signed = await signTachiTx(txParam(p), signerParam(p), chainIdParam(p));
    return describe(signed, optionalInputTotal(p));
  },

  lockConsentSigHash: (p) => ({ lockConsentSigHash: lockConsentSigHash(txParam(p)) }),

  /** The vault owner's half of a third-party lock: BIP-340 over lockConsentSigHash. */
  signLockConsent: (p) => {
    const signer = signerParam(p);
    const hash = lockConsentSigHash(txParam(p));
    return { lockConsentSigHash: hash, ownerSig: signer.signSchnorr(hash), ownerPubKey: signer.publicKey };
  },

  withLockConsent: (p) =>
    describe(
      withLockConsent(
        txParam(p),
        hexParam(p, "ownerSig", 64),
        param(p, "ownerPubKey") === undefined ? undefined : keyParam(p, "ownerPubKey"),
      ),
    ),

  // encoding & inspection (pure)
  encodeTachiTx: (p) => ({ hex: encodeTachiTx(txParam(p)) }),
  encodeTachiTxBase64: (p) => ({ base64: encodeTachiTxBase64(txParam(p)) }),
  decodeTachiTx: (p) => describe(decodeTachiTx(hexParam(p, "hex")), optionalInputTotal(p)),
  tachiTxHash: (p) => ({ txHash: tachiTxHash(txParam(p)) }),
  summarizeTachiTxValue: (p) => summarizeTachiTxValue(txParam(p), optionalInputTotal(p)),
  computeVtxoId: (p) => {
    const txid = stringParam(p, "txid").trim().replace(/^0x/i, "");
    return { vtxoId: computeVtxoId(txid, numberParam(p, "vout", { optional: true }) ?? 0) };
  },
  vtxoIdFromDeposit: (p) => ({ vtxoId: vtxoIdFromDeposit(txParam(p), numberParam(p, "outputIndex", { optional: true }) ?? 0) }),
  xOnlyFromAddress: (p) => ({ xOnly: xOnlyFromAddress(stringParam(p, "address").trim(), resolveBitcoinNetwork(networkParam(p))) }),
  encodePaymentRequestPayload: (p) => ({
    hex: encodePaymentRequestPayload({
      amountSats: bigintParam(p, "amountSats"),
      expiryHeight: bigintParam(p, "expiryHeight", { optional: true }) ?? ZERO,
      memo: stringParam(p, "memo", { optional: true }) ?? "",
    }),
  }),
  decodePaymentRequestPayload: (p) => decodePaymentRequestPayload(hexParam(p, "hex")),

  // daemon
  broadcastTachiTx: (p) => {
    const { baseUrl, allowInsecureHttp } = rpcUrlParam(p);
    return broadcastTachiTx(txParam(p), {
      url: `${baseUrl}/tachi_txBroadcastSync`,
      allowInsecureHttp,
      treatDuplicateAsAccepted: boolParam(p, "treatDuplicateAsAccepted"),
    });
  },
  broadcastVtxoToTachiMempool: (p) => {
    const { baseUrl, allowInsecureHttp } = rpcUrlParam(p);
    return broadcastVtxoToTachiMempool(hexParam(p, "txHex"), {
      url: `${baseUrl}/tachi_txBroadcastSync`,
      allowInsecureHttp,
      treatDuplicateAsAccepted: boolParam(p, "treatDuplicateAsAccepted"),
    });
  },
  getTachiTx: (p) => getTachiTx(hexParam(p, "hash", 32).toString("hex"), rpcUrlParam(p)),
  waitForTachiTxCommit: (p) =>
    waitForTachiTxCommit(hexParam(p, "hash", 32).toString("hex"), { ...rpcUrlParam(p), ...waitParams(p) }),
  decodeTachiTxOnDaemon: (p) => decodeTachiTxOnDaemon(txOrBytesParam(p), rpcUrlParam(p)),
  validateTachiTxOnDaemon: (p) => validateTachiTxOnDaemon(txOrBytesParam(p), rpcUrlParam(p)),
  getAccountNonce: async (p) => ({ nonce: await getAccountNonce(keyParam(p, "pubKey"), rpcUrlParam(p)) }),
  waitForVtxoCommit: async (p) => {
    const vtxoId = hexParam(p, "vtxoId", 32);
    await waitForVtxoCommit(vtxoId, { ...rpcUrlParam(p), ...waitParams(p) });
    return { vtxoId, committed: true };
  },
};

/** Fee-spend inputs/outputs of VAULT_OPEN / VAULT_CLOSE. */
function vaultFeeSpendParams(p: Params) {
  const network = networkParam(p);
  return {
    inputs: arrayParam(p, "inputs").map((raw, i) => {
      const o = objectAt(raw, `inputs[${i}]`);
      return {
        vtxoId: toBytes(o.vtxoId, `inputs[${i}].vtxoId`, 32),
        txid: typeof o.txid === "string" && o.txid !== "" ? o.txid : undefined,
        vout: o.vout === undefined ? undefined : u32At(o.vout, `inputs[${i}].vout`),
        valueSats: o.valueSats === undefined ? undefined : toBigInt(o.valueSats, `inputs[${i}].valueSats`),
      };
    }),
    outputs: arrayParam(p, "outputs").map((raw, i) => {
      const o = objectAt(raw, `outputs[${i}]`);
      return { owner: toXOnlyKey(o.owner, `outputs[${i}].owner`, network), amount: toBigInt(o.amount, `outputs[${i}].amount`) };
    }),
    feeSats: bigintParam(p, "feeSats"),
    nonce: bigintParam(p, "nonce", { optional: true }) ?? ZERO,
  };
}

export function POST(request: Request): Promise<Response> {
  return dispatch(request, actions);
}
