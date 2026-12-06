"use client";

import { sha256 } from "@noble/hashes/sha2.js";
import { useEffect, useState, useSyncExternalStore } from "react";
import { MethodList, type MethodSpec } from "../_components/MethodRunner";
import {
  Badge,
  Button,
  Card,
  CopyButton,
  ErrorBox,
  ExternalLink,
  Group,
  JsonView,
  Label,
  Notice,
  SectionHeader,
  inputClass,
} from "../_components/ui";
import {
  EXTENSION_METHODS,
  EXTENSION_STORE_URL,
  TAURUS_VAULT_URL,
  extensionMembers,
  getTachiExtension,
  requireExtensionMethod,
  type LedgerPayment,
  type SignPaymentRequestParams,
  type VaultExitMethod,
} from "../_lib/extension";
import { bytesToHex, errorMessage, hexToBytes, shortHex, strip0x } from "../_lib/format";
import { explorerAddressUrl, explorerTxUrl } from "../_lib/networks";
import { callServer, usePlayground } from "../_lib/store";

// ── detection ────────────────────────────────────────────────────────────────

// Extensions inject after page scripts may already have run, so poll.
const detectionListeners = new Set<() => void>();

function subscribeDetection(cb: () => void) {
  detectionListeners.add(cb);
  const timer = setInterval(cb, 1500);
  return () => {
    detectionListeners.delete(cb);
    clearInterval(timer);
  };
}

/** Comma-joined member names, null when absent. A string so the snapshot is stable. */
function detectionSnapshot(): string | null {
  const ext = getTachiExtension();
  return ext ? extensionMembers(ext).join(",") : null;
}

function useExtensionMembers(): string[] | null | undefined {
  const snap = useSyncExternalStore<string | null | undefined>(subscribeDetection, detectionSnapshot, () => undefined);
  if (snap === undefined || snap === null) return snap;
  return snap === "" ? [] : snap.split(",");
}

// ── input helpers ────────────────────────────────────────────────────────────

/** The extension takes amounts, gas and heights as decimal strings. */
function wholeNumber(value: unknown, label: string): string {
  const s = typeof value === "number" || typeof value === "bigint" ? value.toString() : typeof value === "string" ? value.trim() : "";
  if (!/^\d+$/.test(s)) throw new Error(`${label} must be a non-negative whole number`);
  return s;
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || value === "") throw new Error(`${label} is required for this operation`);
  return value;
}

function requireHex(value: unknown, label: string, bytes?: number): string {
  const hex = strip0x(requireText(value, label));
  const ok = bytes === undefined ? /^([0-9a-fA-F]{2})*$/.test(hex) : new RegExp(`^[0-9a-fA-F]{${bytes * 2}}$`).test(hex);
  if (!ok) throw new Error(`${label} must be ${bytes === undefined ? "even-length hex" : `${bytes}-byte hex`}`);
  return hex;
}

function parsePayments(value: unknown): LedgerPayment[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error("payments must be a non-empty JSON array of {to, amountSats}");
  return value.map((p: unknown, i) => {
    const entry = (p ?? {}) as { to?: unknown; amountSats?: unknown };
    return { to: requireText(entry.to, `payments[${i}].to`), amountSats: wholeNumber(entry.amountSats, `payments[${i}].amountSats`) };
  });
}

function stringField(result: unknown, name: string): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const v = (result as Record<string, unknown>)[name];
  return typeof v === "string" && v !== "" ? v : undefined;
}

/**
 * Hash of a signed Tachi tx: sha256 of its bytes. This is both the CometBFT
 * hash broadcast returns and the tx_hash the explorer's /tx/ route uses.
 */
function signedTxHash(hex: string): string | null {
  try {
    const bytes = hexToBytes(hex);
    return bytes.length > 0 ? bytesToHex(sha256(bytes)) : null;
  } catch {
    return null;
  }
}

// ── follow-up: decode / validate / broadcast a signed tx ─────────────────────

type FollowUp = "decodeTransaction" | "validateTransaction" | "broadcastTxSync" | "serverBroadcast";

/** CometBFT broadcast reply: CheckTx in `result`, or a JSON-RPC `error` envelope. */
interface BroadcastReply {
  result?: { code?: number; log?: string; hash?: string };
  error?: { code?: number; message?: string; data?: string };
}

const SERVER_BROADCAST_METHOD = "broadcastVtxoToTachiMempool (/api/ledger)";

/**
 * Sends signed hex back to the daemon. broadcastTxSync resolves even when
 * CheckTx rejects the tx (HTTP 200, non-zero code), so the code is shown.
 *
 * Signet's /tachi_txBroadcast* endpoints only send CORS headers for the
 * explorer's origin, so a browser broadcast from this app is blocked before it
 * is sent. "broadcast via server" posts the same bytes to the same endpoint
 * from this app's server (taurus-vault-core's broadcastVtxoToTachiMempool,
 * which posts raw tx bytes and throws unless CheckTx code is 0).
 */
function SignedTxActions({ hex }: { hex: string }) {
  const { client, network, track } = usePlayground();
  const [busy, setBusy] = useState<FollowUp | null>(null);
  const [out, setOut] = useState<{ method: FollowUp; ok: true; result: unknown } | { method: FollowUp; ok: false; error: string } | null>(null);
  const tx = strip0x(hex);
  const txHash = signedTxHash(tx);
  const txUrl = txHash ? explorerTxUrl(network, txHash) : null;

  async function run(method: FollowUp) {
    setBusy(method);
    try {
      const result =
        method === "serverBroadcast"
          ? await track("rpc", SERVER_BROADCAST_METHOD, { txHex: tx, rpcUrl: network.rpcUrl }, () =>
              callServer("/api/ledger", "broadcastVtxoToTachiMempool", { txHex: tx, rpcUrl: network.rpcUrl }),
            )
          : await track("rpc", method, { tx }, (): Promise<unknown> =>
              method === "decodeTransaction"
                ? client.decodeTransaction(tx)
                : method === "validateTransaction"
                  ? client.validateTransaction(tx)
                  : client.broadcastTxSync(tx),
            );
      setOut({ method, ok: true, result });
    } catch (e) {
      setOut({ method, ok: false, error: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  const reply = out?.ok && out.method === "broadcastTxSync" ? (out.result as BroadcastReply) : null;
  const validation = out?.ok && out.method === "validateTransaction" ? (out.result as { valid?: boolean; code?: number; log?: string }) : null;
  const browserBlocked = out && !out.ok && out.method === "broadcastTxSync" && /request failed/i.test(out.error);

  return (
    <div className="flex flex-col gap-2 rounded-md border border-zinc-800 p-3">
      {txHash ? (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
          <span>tx hash (sha256 of the bytes)</span>
          <span className="font-mono text-zinc-300">{shortHex(txHash, 12, 8)}</span>
          <CopyButton text={txHash} />
          {txUrl ? <ExternalLink href={txUrl}>explorer (after broadcast)</ExternalLink> : null}
        </div>
      ) : null}
      <div className="text-[11px] text-zinc-500">Send the signed hex to the daemon:</div>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" busy={busy === "decodeTransaction"} onClick={() => run("decodeTransaction")}>
          decodeTransaction
        </Button>
        <Button variant="secondary" busy={busy === "validateTransaction"} onClick={() => run("validateTransaction")}>
          validateTransaction
        </Button>
        <Button variant="danger" busy={busy === "broadcastTxSync"} onClick={() => run("broadcastTxSync")}>
          broadcastTxSync
        </Button>
        <Button variant="danger" busy={busy === "serverBroadcast"} onClick={() => run("serverBroadcast")}>
          broadcast via server
        </Button>
      </div>
      {out ? (
        out.ok ? (
          <>
            {reply?.result ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge tone={reply.result.code === 0 ? "green" : "red"}>CheckTx code {String(reply.result.code)}</Badge>
                <span className="font-mono text-zinc-400">{reply.result.code === 0 ? "accepted into the mempool" : reply.result.log}</span>
              </div>
            ) : reply?.error ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge tone="red">JSON-RPC error {String(reply.error.code)}</Badge>
                <span className="font-mono text-zinc-400">{reply.error.data || reply.error.message}</span>
              </div>
            ) : null}
            {out.method === "serverBroadcast" ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge tone="green">accepted into the mempool</Badge>
              </div>
            ) : null}
            {validation ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge tone={validation.valid ? "green" : "red"}>{validation.valid ? "valid" : `invalid (code ${validation.code})`}</Badge>
                {validation.log ? <span className="font-mono text-zinc-400">{validation.log}</span> : null}
              </div>
            ) : null}
            <JsonView value={out.result} maxHeight="18rem" />
          </>
        ) : (
          <>
            <ErrorBox message={`${out.method === "serverBroadcast" ? SERVER_BROADCAST_METHOD : out.method}: ${out.error}`} />
            {browserBlocked ? (
              <Notice tone="warn">
                On signet this is the RPC&apos;s CORS policy: it only allows cross-origin broadcasts from the explorer, so the
                browser stops the request before sending it. Use <b>broadcast via server</b> to send the same bytes from this
                app&apos;s server.
              </Notice>
            ) : null}
          </>
        )
      ) : null}
    </div>
  );
}

/** renderResult for signLedgerTransfer / signPaymentRequest. */
function renderSignedTachiTx(result: unknown) {
  const hex = stringField(result, "signedTachiTxHex");
  return hex ? <SignedTxActions key={hex} hex={hex} /> : null;
}

/** renderResult for signEvmTx. */
function renderSignedEvmTx(result: unknown) {
  const hex = stringField(result, "signedTxHex");
  return hex ? <SignedTxActions key={hex} hex={hex} /> : null;
}

// ── method specs ─────────────────────────────────────────────────────────────

const FEE_HELP = "Tachi tx fee in sats (signet minimum is 1; see getFeeEstimate).";

const SPECS: MethodSpec[] = [
  {
    name: "connect",
    signature: "window.tachi.connect({ appName })",
    description: "Ask the extension to connect this site. Run this first: the extension shows an approval popup.",
    fields: [{ name: "appName", label: "appName", defaultValue: "Tachi Playground", required: true }],
    run: (v) => requireExtensionMethod("connect")({ appName: v.appName as string }),
  },
  {
    name: "signLedgerTransfer",
    signature: "window.tachi.signLedgerTransfer({ to, amountSats, feeSats, memo? } | { payments, feeSats, memo? })",
    description: (
      <>
        Sign a Tachi ledger payment from the extension&apos;s account. It picks the VTXOs, shows the payment in its popup and
        returns the signed tx without broadcasting. Fill <code>payments</code> to sign a batch instead of a single payment.
      </>
    ),
    writes: true,
    actionLabel: "Sign",
    fields: [
      { name: "to", label: "to", placeholder: "tb1p… or x-only pubkey", prefill: "address" },
      { name: "amountSats", label: "amountSats", placeholder: "1000", help: "Sats to send." },
      { name: "feeSats", label: "feeSats", defaultValue: "1", required: true, help: FEE_HELP },
      { name: "memo", label: "memo" },
      {
        name: "payments",
        label: "payments (batch, optional)",
        type: "json",
        placeholder: '[{"to":"tb1p…","amountSats":"1000"},{"to":"tb1p…","amountSats":"2500"}]',
        help: "When set, to/amountSats are ignored.",
      },
    ],
    run: (v) => {
      const fee = wholeNumber(v.feeSats, "feeSats");
      const memo = v.memo ? { memo: v.memo as string } : {};
      const params =
        v.payments !== undefined
          ? { payments: parsePayments(v.payments), feeSats: fee, ...memo }
          : { to: requireText(v.to, "to"), amountSats: wholeNumber(v.amountSats, "amountSats"), feeSats: fee, ...memo };
      return requireExtensionMethod("signLedgerTransfer")(params);
    },
    renderResult: renderSignedTachiTx,
  },
  {
    name: "signEvmTx",
    signature: "window.tachi.signEvmTx({ network, type, to?, data, gasLimit, gasPrice, broadcast })",
    description:
      "Sign a SatVM contract call or deploy with the extension's key. Gas is paid in sats: gasLimit × gasPrice millisats. With broadcast off the signed hex is returned for you to send below.",
    writes: true,
    actionLabel: "Sign",
    fields: [
      { name: "network", type: "select", defaultValue: "signet", options: [{ value: "signet" }, { value: "regtest" }] },
      {
        name: "type",
        type: "select",
        defaultValue: "call",
        options: [
          { value: "call", label: "call (needs to)" },
          { value: "deploy", label: "deploy (no to)" },
        ],
      },
      { name: "to", label: "to (contract)", placeholder: "0x…", help: "Contract address for a call; leave empty to deploy." },
      { name: "gasLimit", label: "gasLimit", defaultValue: "100000", required: true, help: "Gas units, 21,000 to 1,000,000 per tx." },
      { name: "data", label: "data", type: "textarea", placeholder: "0x… calldata, or init code for a deploy", required: true },
      { name: "gasPrice", label: "gasPrice", defaultValue: "1", required: true, help: "Millisats per gas (signet minimum 1)." },
      { name: "broadcast", label: "broadcast from the extension", type: "bool", defaultValue: "false" },
    ],
    run: (v) => {
      const type = v.type as "call" | "deploy";
      const to = v.to as string | undefined;
      if (type === "call" && !to) throw new Error("to is required for a call");
      if (type === "deploy" && to) throw new Error("leave to empty for a deploy");
      if (to && !/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error("to must be a 0x-prefixed 20-byte address");
      const data = requireHex(v.data, "data");
      if (type === "deploy" && data === "") throw new Error("data (init code) must not be empty for a deploy");
      return requireExtensionMethod("signEvmTx")({
        network: v.network as "signet" | "regtest",
        type,
        ...(to ? { to } : {}),
        data: `0x${data}`,
        gasLimit: wholeNumber(v.gasLimit, "gasLimit"),
        gasPrice: wholeNumber(v.gasPrice, "gasPrice"),
        broadcast: v.broadcast as boolean,
      });
    },
    links: (result, _v, ctx) => {
      const signed = stringField(result, "signedTxHex");
      const hash = signed ? signedTxHash(strip0x(signed)) : null;
      const url = hash ? explorerTxUrl(ctx.network, hash) : null;
      return url ? [{ label: "explorer (once broadcast)", href: url }] : [];
    },
    renderResult: renderSignedEvmTx,
  },
  {
    name: "signPaymentRequest",
    signature: "window.tachi.signPaymentRequest({ op: create | pay | cancel, … })",
    description: (
      <>
        Sign a native Tachi payment request (an on-ledger invoice). <b>create</b> needs amountSats + expiryHeight (a Tachi
        block height); <b>pay</b> needs requestId, to (the request creator) and the full amountSats; <b>cancel</b> needs
        requestId and only works for a request this account opened.
      </>
    ),
    writes: true,
    actionLabel: "Sign",
    fields: [
      {
        name: "op",
        type: "select",
        defaultValue: "create",
        options: [{ value: "create" }, { value: "pay" }, { value: "cancel" }],
      },
      { name: "feeSats", label: "feeSats", defaultValue: "1", required: true, help: FEE_HELP },
      { name: "amountSats", label: "amountSats", placeholder: "1000", help: "create / pay (the chain only marks it paid for the full amount)" },
      { name: "expiryHeight", label: "expiryHeight", placeholder: "Tachi block height", help: "create: current height (see above) plus a margin." },
      {
        name: "requestId",
        label: "requestId",
        placeholder: "64 hex chars",
        help: "pay / cancel: the tx hash of the create transaction.",
      },
      { name: "to", label: "to", placeholder: "tb1p… of the request creator", prefill: "address", help: "pay: the payee that opened the request." },
      { name: "memo", label: "memo", help: "create" },
    ],
    run: (v) => {
      const feeSats = wholeNumber(v.feeSats, "feeSats");
      let params: SignPaymentRequestParams;
      if (v.op === "create") {
        params = {
          op: "create",
          amountSats: wholeNumber(v.amountSats, "amountSats"),
          expiryHeight: wholeNumber(v.expiryHeight, "expiryHeight"),
          ...(v.memo ? { memo: v.memo as string } : {}),
          feeSats,
        };
      } else if (v.op === "pay") {
        params = {
          op: "pay",
          requestId: requireHex(v.requestId, "requestId", 32),
          to: requireText(v.to, "to"),
          amountSats: wholeNumber(v.amountSats, "amountSats"),
          feeSats,
        };
      } else {
        params = { op: "cancel", requestId: requireHex(v.requestId, "requestId", 32), feeSats };
      }
      return requireExtensionMethod("signPaymentRequest")(params);
    },
    renderResult: renderSignedTachiTx,
  },
  {
    name: "requestVaultDeposit",
    signature: "window.tachi.requestVaultDeposit({ amountSats })",
    description:
      "Fund a new TAURUS vault from the extension's Bitcoin (L1 signet) wallet. The extension builds, signs and broadcasts the L1 funding tx and returns its outpoint.",
    writes: true,
    actionLabel: "Request",
    fields: [{ name: "amountSats", label: "amountSats", placeholder: "100000", required: true, help: "L1 sats to lock in the vault." }],
    run: (v) => requireExtensionMethod("requestVaultDeposit")({ amountSats: wholeNumber(v.amountSats, "amountSats") }),
    links: (result, _v, ctx) => {
      const vault = stringField(result, "vaultAddress");
      const url = vault ? explorerAddressUrl(ctx.network, vault) : null;
      return url ? [{ label: "vault on explorer", href: url }] : [];
    },
  },
  {
    name: "requestVaultWithdrawal",
    signature: "window.tachi.requestVaultWithdrawal({ fundingTxid, fundingVout, vaultAddress, method, destination, amountSats? })",
    description: (
      <>
        Exit a vault back to L1. Take funding_txid / funding_vout / address from <code>listVaults</code> (
        <a className="text-orange-400 hover:underline" href="#vault">
          Taurus Vault
        </a>
        ). <b>cooperative</b> needs the quorum to co-sign (no VTXOs may be locked to the vault); <b>unilateral</b> works
        once the vault&apos;s CSV delay has passed.
      </>
    ),
    writes: true,
    actionLabel: "Request",
    fields: [
      { name: "fundingTxid", label: "fundingTxid", placeholder: "L1 txid hex", required: true },
      { name: "fundingVout", label: "fundingVout", type: "number", defaultValue: "0", required: true },
      { name: "vaultAddress", label: "vaultAddress", placeholder: "tb1p… vault address", required: true },
      {
        name: "method",
        type: "select",
        defaultValue: "cooperative",
        options: [{ value: "cooperative" }, { value: "unilateral" }],
      },
      { name: "destination", label: "destination", placeholder: "tb1… L1 address", prefill: "address", required: true },
      { name: "amountSats", label: "amountSats", placeholder: "whole vault", help: "Optional; omit to withdraw everything." },
    ],
    run: (v) => {
      const fundingVout = v.fundingVout as number;
      if (!Number.isInteger(fundingVout) || fundingVout < 0) throw new Error("fundingVout must be a non-negative integer");
      return requireExtensionMethod("requestVaultWithdrawal")({
        fundingTxid: requireHex(v.fundingTxid, "fundingTxid", 32),
        fundingVout,
        vaultAddress: v.vaultAddress as string,
        method: v.method as VaultExitMethod,
        destination: v.destination as string,
        ...(v.amountSats !== undefined ? { amountSats: wholeNumber(v.amountSats, "amountSats") } : {}),
      });
    },
  },
];

// ── section ──────────────────────────────────────────────────────────────────

export default function ExtensionSection() {
  return (
    <div>
      <SectionHeader
        title="Taurus Extension"
        description={
          <>
            The Taurus Vault browser extension injects <code className="text-zinc-200">window.tachi</code>, letting a page ask
            the user&apos;s own wallet to sign ledger payments, payment requests, EVM transactions and vault deposits/exits.
            This is how the Tachi MCP server gets human approval for agent actions: the agent prepares, the owner signs here.
          </>
        }
      />
      <div className="mb-10 grid gap-4 xl:grid-cols-2">
        <DetectionCard />
        <ChainInfoCard />
      </div>
      <Notice tone="warn">
        The extension signs with <b>its own</b> account, not the playground key. Each call opens the extension popup for
        confirmation. Keep the extension on the same network as the playground. Signing never broadcasts here unless you press
        a broadcast button (or tick broadcast on signEvmTx); vault deposits and withdrawals are broadcast by the extension itself.
      </Notice>
      <div className="mt-6">
        <Group title="window.tachi methods" description="Each card calls the injected provider directly. Without the extension every call fails with an explanation.">
          <MethodList specs={SPECS} source="extension" />
        </Group>
        <Group
          title="Inspect a signed transaction"
          description="Paste hex signed elsewhere (another wallet, an agent, the Ledger section) to decode, validate or broadcast it."
        >
          <PasteSignedTx />
        </Group>
      </div>
    </div>
  );
}

function DetectionCard() {
  const members = useExtensionMembers();
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  function recheck() {
    detectionListeners.forEach((l) => l());
    setCheckedAt(new Date().toLocaleTimeString());
  }

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-zinc-50">Detection</span>
          {members === undefined ? (
            <Badge>checking…</Badge>
          ) : members === null ? (
            <Badge tone="red">not installed</Badge>
          ) : (
            <Badge tone="green">window.tachi found</Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          {checkedAt ? <span className="text-[11px] text-zinc-500">checked {checkedAt}</span> : null}
          <Button variant="secondary" onClick={recheck}>
            Re-check
          </Button>
        </div>
      </div>
      {members ? (
        <div className="flex flex-col gap-2">
          <Label>Expected methods</Label>
          <div className="flex flex-wrap gap-1.5">
            {EXTENSION_METHODS.map((m) => (
              <Badge key={m} tone={members.includes(m) ? "green" : "red"}>
                {m}
              </Badge>
            ))}
          </div>
          <Label>Everything window.tachi exposes</Label>
          <div className="flex flex-wrap gap-1.5">
            {members.length === 0 ? <span className="text-xs text-zinc-500">(no enumerable members)</span> : null}
            {members.map((m) => (
              <Badge key={m}>{m}</Badge>
            ))}
          </div>
        </div>
      ) : members === null ? (
        <p className="text-xs leading-5 text-zinc-400">
          No <code>window.tachi</code> on this page. Install Taurus Vault, create or import a wallet, switch it to Signet, then
          reload. Detection re-runs every couple of seconds.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-4 text-xs">
        <ExternalLink href={EXTENSION_STORE_URL}>Taurus Vault on the Chrome Web Store</ExternalLink>
        <ExternalLink href={TAURUS_VAULT_URL}>vault.tachibtc.com</ExternalLink>
      </div>
    </Card>
  );
}

/** Live height and fee estimate: the inputs payment requests and fees need. */
function ChainInfoCard() {
  const { client, network } = usePlayground();
  const [info, setInfo] = useState<{ rpc: string; height?: number; fee?: number; minGasPrice?: number; error?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([client.getNodeInfo(), client.getFeeEstimate()]).then(
      ([node, fee]) => {
        const extra = fee as unknown as { min_gas_price?: number };
        if (!cancelled)
          setInfo({ rpc: network.rpcUrl, height: node.latest_block_height, fee: fee.recommended_fee_sat, minGasPrice: extra.min_gas_price });
      },
      (e: unknown) => !cancelled && setInfo({ rpc: network.rpcUrl, error: errorMessage(e) }),
    );
    return () => {
      cancelled = true;
    };
  }, [client, network.rpcUrl]);

  const live = info?.rpc === network.rpcUrl ? info : null;

  return (
    <Card className="flex flex-col gap-2 text-sm">
      <span className="text-sm font-semibold text-zinc-50">Chain inputs ({network.label})</span>
      {live === null ? (
        <span className="text-xs text-zinc-500">loading…</span>
      ) : live.error ? (
        <ErrorBox message={live.error} />
      ) : (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
          <dt className="text-zinc-500">Tachi height</dt>
          <dd className="font-mono text-zinc-200">
            {live.height?.toLocaleString("en-US")} <span className="text-zinc-500">(base for expiryHeight)</span>
          </dd>
          <dt className="text-zinc-500">Recommended fee</dt>
          <dd className="font-mono text-zinc-200">{live.fee} sats</dd>
          {live.minGasPrice !== undefined ? (
            <>
              <dt className="text-zinc-500">Min gas price</dt>
              <dd className="font-mono text-zinc-200">{live.minGasPrice} millisats / gas</dd>
            </>
          ) : null}
        </dl>
      )}
      <p className="text-[11px] leading-4 text-zinc-500">Read from getNodeInfo and getFeeEstimate when this tab loads.</p>
    </Card>
  );
}

function PasteSignedTx() {
  const [hex, setHex] = useState("");
  const tx = strip0x(hex);
  return (
    <Card className="flex flex-col gap-3">
      <label className="block">
        <Label>Signed transaction hex</Label>
        <textarea
          className={`${inputClass} min-h-20`}
          spellCheck={false}
          placeholder="signedTachiTxHex / signedTxHex"
          value={hex}
          onChange={(e) => setHex(e.target.value)}
        />
      </label>
      {tx ? <SignedTxActions key={tx} hex={tx} /> : <span className="text-xs text-zinc-500">Paste hex to enable the actions.</span>}
    </Card>
  );
}
