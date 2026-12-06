"use client";

import type { VTXOItem } from "@tachibtc/tachi-sdk-ts";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { MethodList, type FieldSpec, type FieldValues, type MethodSpec } from "../_components/MethodRunner";
import {
  Badge,
  Button,
  Card,
  CopyButton,
  ErrorBox,
  ExternalLink,
  Group,
  JsonView,
  KeyValue,
  Label,
  Notice,
  SectionHeader,
  inputClass,
} from "../_components/ui";
import { errorMessage, formatSats, shortHex, toJsonSafe } from "../_lib/format";
import { explorerAddressUrl, explorerTxUrl, explorerVtxoUrl } from "../_lib/networks";
import { callServer, usePlayground, type PlaygroundContext } from "../_lib/store";

/**
 * Native Tachi ledger transactions (transfers, batch payments, payment
 * requests) built, signed and broadcast through /api/ledger, which wraps
 * @tachibtc/taurus-vault-core server-side.
 */

const ROUTE = "/api/ledger";

/** POST to /api/ledger. bigint field values become "123n" strings, which the route accepts. */
function ledger<T = unknown>(action: string, params: Record<string, unknown>): Promise<T> {
  return callServer<T>(ROUTE, action, toJsonSafe(params));
}

/** What every build/sign action returns (bytes as hex, bigints as decimal strings). */
interface DescribedTx {
  typeName: string;
  signed: boolean;
  txHex: string;
  sigHash: string;
  txHash: string | null;
  summary: {
    payments: { owner: string; amount: string }[];
    changeSats: string;
    outputTotalSats: string;
    feeSats: string;
    burnedSats?: string;
  };
  tx: { pubKey: string; vaultPayload: string; nonce: string };
}

interface BroadcastResult {
  accepted: true;
  tendermintTxHash: string;
  log: string;
}

interface TxStatus {
  hash: string;
  state: string;
  epoch: number;
  committed: boolean;
  found: boolean;
  hex: string;
}

export default function LedgerSection() {
  const { network, key } = usePlayground();
  return (
    <div>
      <SectionHeader
        title="Ledger Payments"
        description={
          <>
            Native (non-EVM) Tachi transactions with <code>@tachibtc/taurus-vault-core</code>: spend your ledger VTXOs to
            pay one or many Tachi accounts, or open, pay and cancel on-chain payment requests. Amounts and fees are in
            sats; ledger fees are a flat per-tx amount, not a sat/vB rate.
          </>
        }
      />
      <Notice tone="warn">
        taurus-vault-core needs Node crypto, so building and signing run in this app&apos;s own <code>/api/ledger</code>{" "}
        route. Signing sends the playground secret key to that route (your local dev server, not Tachi); it is used for
        one signature, never logged or returned, and redacted from the call log. Testnet keys only.
      </Notice>
      <div className="h-6" />
      {/* Remount on key/network change so no tx built for the old account survives. */}
      <SendFlow key={`${network.rpcUrl}|${key?.address ?? ""}`} />
      <Group title="Builders" description="Unsigned envelopes. Inputs are the VTXOs you spend, with their ledger amounts (sats) as tachi_addressVtxos reports them.">
        <MethodList specs={BUILD_SPECS} source="vault" />
      </Group>
      <Group title="Signing" description="BIP-340 signatures over the TachiTx sighash, made with the playground key.">
        <MethodList specs={SIGN_SPECS} source="vault" />
      </Group>
      <Group title="Encoding & inspection" description="Pure functions: no network calls.">
        <MethodList specs={ENCODE_SPECS} source="vault" />
      </Group>
      <Group title="Daemon" description="Calls the current network's Tachi daemon from the server route (official RPC hosts or localhost only).">
        <MethodList specs={DAEMON_SPECS} source="vault" />
      </Group>
    </div>
  );
}

// ── guided flow ──────────────────────────────────────────────────────────────

type Mode = "send" | "batch" | "request" | "pay" | "cancel";

const MODES: { id: Mode; label: string; action: string; blurb: string }[] = [
  { id: "send", label: "Send", action: "buildTachiTxLedgerTransfer", blurb: "Pay one Tachi account." },
  {
    id: "batch",
    label: "Batch",
    action: "buildBatchLedgerTransfer",
    blurb: "Pay several accounts in one tx. The SDK builder takes one recipient, so the route builds the total with it, then splits the payment output per recipient.",
  },
  { id: "request", label: "Request", action: "buildTachiTxPaymentRequest", blurb: "Open a payment request to be paid into your account. Pays only the fee; its tx hash becomes the request id." },
  { id: "pay", label: "Pay request", action: "buildTachiTxPaymentRequestPay", blurb: "Settle someone's request: pays the amount to the payee and references the request id." },
  { id: "cancel", label: "Cancel request", action: "buildTachiTxPaymentRequestCancel", blurb: "Withdraw a request you opened. Pays only the fee." },
];

type StepId = "build" | "sign" | "decode" | "validate" | "broadcast" | "commit";
/** Re-running a step discards the results it feeds; decode and validate are read-only checks and feed nothing. */
const INVALIDATES: Record<StepId, StepId[]> = {
  build: ["sign", "decode", "validate", "broadcast", "commit"],
  sign: ["decode", "validate", "broadcast", "commit"],
  decode: [],
  validate: [],
  broadcast: ["commit"],
  commit: [],
};
type StepState = { status: "busy" } | { status: "ok"; data: unknown } | { status: "error"; error: string };

interface PaymentRow {
  to: string;
  amount: string;
}

function SendFlow() {
  const ctx = usePlayground();
  const { key, client, network, track } = ctx;

  const [vtxos, setVtxos] = useState<VTXOItem[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [feeHint, setFeeHint] = useState<string | null>(null);

  const [mode, setMode] = useState<Mode>("send");
  const [fee, setFee] = useState("1");
  const [nonce, setNonce] = useState("0");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("1000");
  const [rows, setRows] = useState<PaymentRow[]>([
    { to: "", amount: "1000" },
    { to: "", amount: "1000" },
  ]);
  const [memo, setMemo] = useState("");
  const [expiry, setExpiry] = useState("0");
  const [requestId, setRequestId] = useState("");
  const [bindChainId, setBindChainId] = useState(false);
  const [lookup, setLookup] = useState<{ busy: boolean; error?: string; memo?: string }>({ busy: false });

  const [steps, setSteps] = useState<Partial<Record<StepId, StepState>>>({});
  /** Bumped per refresh so a slow response for an old key/network cannot overwrite a newer one. */
  const refreshSeq = useRef(0);

  const refresh = useCallback(async () => {
    if (!key) return;
    const seq = ++refreshSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [res, est] = await Promise.all([
        track("rpc", "getAddressVtxos", { address: key.address }, () => client.getAddressVtxos(key.address)),
        track("rpc", "getFeeEstimate", {}, () => client.getFeeEstimate()),
      ]);
      if (seq !== refreshSeq.current) return;
      setVtxos(res.vtxos);
      setSelected(new Set(res.vtxos.filter((v) => !v.locked && !v.spent).map((v) => v.id)));
      const recommended = Math.max(est.recommended_fee_sat, est.min_fee_sat, 1);
      setFee(String(recommended));
      setFeeHint(`daemon: min ${est.min_fee_sat}, avg ${est.avg_fee_sat}, recommended ${est.recommended_fee_sat} sats`);
    } catch (e) {
      if (seq === refreshSeq.current) setLoadError(errorMessage(e));
    } finally {
      if (seq === refreshSeq.current) setLoading(false);
    }
  }, [key, client, track]);

  useEffect(() => {
    // Load the key's VTXOs and the daemon's fee guidance whenever the key or network changes.
    void refresh();
  }, [refresh]);

  /** Wrap an input setter so editing the form discards results built from the old inputs. */
  const edit =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setSteps({});
    };

  const chosen = (vtxos ?? []).filter((v) => selected.has(v.id));
  const inputTotal = chosen.reduce((sum, v) => sum + v.amount, 0);
  const spendable = (vtxos ?? []).filter((v) => !v.locked && !v.spent).reduce((sum, v) => sum + v.amount, 0);

  function buildParams(): Record<string, unknown> {
    const common = {
      sender: key?.pubKeyHex,
      inputs: chosen.map((v) => ({ vtxoId: v.id, valueSats: String(v.amount) })),
      feeSats: fee,
      nonce,
      network: network.walletChain,
    };
    switch (mode) {
      case "send":
        return { ...common, to, amountSats: amount };
      case "batch":
        return { ...common, payments: rows.map((r) => ({ to: r.to, amountSats: r.amount })) };
      case "request":
        return { ...common, amountSats: amount, expiryHeight: expiry, memo };
      case "pay":
        return { ...common, to, amountSats: amount, requestId };
      case "cancel":
        return { ...common, requestId };
    }
  }

  async function runStep<T>(id: StepId, action: string, params: Record<string, unknown>): Promise<T | undefined> {
    const stale = INVALIDATES[id];
    setSteps((s) => ({ ...Object.fromEntries(Object.entries(s).filter(([k]) => !stale.includes(k as StepId))), [id]: { status: "busy" } }));
    const logged = "secretKeyHex" in params ? { ...params, secretKeyHex: "(redacted)" } : params;
    try {
      const data = await track("vault", action, logged, () => ledger<T>(action, params));
      setSteps((s) => ({ ...s, [id]: { status: "ok", data } }));
      return data;
    } catch (e) {
      setSteps((s) => ({ ...s, [id]: { status: "error", error: errorMessage(e) } }));
      return undefined;
    }
  }

  const built = okData<DescribedTx>(steps.build);
  // The input total the build was sized with (inputs = outputs + fee + burned), not the current selection.
  const builtInputTotal = built ? inputTotalOf(built.summary) : null;
  const signed = okData<DescribedTx>(steps.sign);
  const broadcast = okData<BroadcastResult>(steps.broadcast);
  const commit = okData<TxStatus>(steps.commit);
  const chainId = bindChainId ? network.chainId : undefined;
  const daemon = { rpcUrl: network.rpcUrl };
  const modeInfo = MODES.find((m) => m.id === mode)!;

  async function lookUpRequest() {
    setLookup({ busy: true });
    try {
      const status = await track("vault", "getTachiTx", { hash: requestId, ...daemon }, () =>
        ledger<TxStatus>("getTachiTx", { hash: requestId, ...daemon }),
      );
      if (!status.found || !status.hex) throw new Error("The daemon does not know this request id (not committed yet?)");
      if (!status.committed) throw new Error(`The request tx is ${status.state || "not committed"}, so it cannot be paid yet`);
      const opened = await track("vault", "decodeTachiTx", { hex: status.hex }, () => ledger<DescribedTx>("decodeTachiTx", { hex: status.hex }));
      if (opened.typeName !== "payment_request") throw new Error(`That tx is a ${opened.typeName}, not a payment_request`);
      const payload = await track("vault", "decodePaymentRequestPayload", { hex: opened.tx.vaultPayload }, () =>
        ledger<{ amountSats: string; expiryHeight: string; memo: string }>("decodePaymentRequestPayload", { hex: opened.tx.vaultPayload }),
      );
      setTo(opened.tx.pubKey);
      setAmount(payload.amountSats);
      setSteps({});
      const expiryNote = payload.expiryHeight === "0" ? "never expires" : `expires after height ${payload.expiryHeight}`;
      setLookup({ busy: false, memo: `${payload.memo || "(no memo)"} · ${expiryNote}` });
    } catch (e) {
      setLookup({ busy: false, error: errorMessage(e) });
    }
  }

  if (!key) {
    return (
      <FlowSection>
        <Notice>
          Set or generate a playground key in <b>Account &amp; Faucet</b> first. Ledger payments spend the VTXOs that key
          owns; fund it from the{" "}
          {network.faucetUrl ? <ExternalLink href={network.faucetUrl}>signet faucet</ExternalLink> : "faucet"}.
        </Notice>
      </FlowSection>
    );
  }

  return (
    <FlowSection>
      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-zinc-50">1 · Inputs from {shortHex(key.address, 10, 8)}</div>
            <div className="mt-0.5 text-xs text-zinc-500">
              Unspent VTXOs via <code>client.getAddressVtxos</code>. Locked VTXOs belong to a vault and cannot be spent here.
            </div>
          </div>
          <Button variant="secondary" onClick={refresh} busy={loading}>
            Refresh
          </Button>
        </div>
        {loadError ? <ErrorBox message={loadError} /> : null}
        {vtxos && vtxos.length === 0 ? (
          <Notice>
            This key owns no VTXOs yet. Fund <code>{key.address}</code> from the{" "}
            {network.faucetUrl ? <ExternalLink href={network.faucetUrl}>faucet</ExternalLink> : "faucet"}, then Refresh.
            Building needs at least one input; until then, the Builders cards below accept any 32-byte vtxoId, so you can
            walk build, sign and the daemon checks and see the daemon reject the unknown input.
          </Notice>
        ) : null}
        {vtxos && vtxos.length > 0 ? (
          <div className="overflow-x-auto rounded-md border border-zinc-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-900 text-zinc-500">
                <tr>
                  <th className="w-8 px-2 py-1.5" />
                  <th className="px-2 py-1.5 font-medium">VTXO</th>
                  <th className="px-2 py-1.5 text-right font-medium">amount</th>
                  <th className="px-2 py-1.5 font-medium">height</th>
                  <th className="px-2 py-1.5 font-medium">status</th>
                </tr>
              </thead>
              <tbody>
                {vtxos.map((v) => {
                  const usable = !v.locked && !v.spent;
                  const url = explorerVtxoUrl(network, v.id);
                  return (
                    <tr key={v.id} className="border-t border-zinc-800">
                      <td className="px-2 py-1.5">
                        <input
                          type="checkbox"
                          className="size-3.5 accent-orange-500"
                          disabled={!usable}
                          checked={selected.has(v.id)}
                          onChange={(e) =>
                            edit(setSelected)(
                              new Set(e.target.checked ? [...selected, v.id] : [...selected].filter((id) => id !== v.id)),
                            )
                          }
                        />
                      </td>
                      <td className="px-2 py-1.5 font-mono text-zinc-300">
                        {url ? <ExternalLink href={url}>{shortHex(v.id, 10, 8)}</ExternalLink> : shortHex(v.id, 10, 8)}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono text-zinc-200">{formatSats(v.amount)}</td>
                      <td className="px-2 py-1.5 font-mono text-zinc-500">{v.height}</td>
                      <td className="px-2 py-1.5">
                        {v.locked ? <Badge tone="yellow">locked</Badge> : v.spent ? <Badge>spent</Badge> : <Badge tone="green">unspent</Badge>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Selected input total" hint={`spendable ${formatSats(spendable)}`}>
            <div className="py-1.5 font-mono text-sm text-zinc-100">{formatSats(inputTotal)}</div>
          </Field>
          <Field label="Fee (sats, flat per tx)" hint={feeHint ?? undefined}>
            <input className={inputClass} value={fee} onChange={(e) => edit(setFee)(e.target.value)} inputMode="numeric" />
          </Field>
          <Field
            label="Nonce"
            hint={
              <button
                type="button"
                className="text-orange-400 hover:underline"
                onClick={async () => {
                  const params = { pubKey: key.pubKeyHex, ...daemon };
                  try {
                    const r = await track("vault", "getAccountNonce", params, () => ledger<{ nonce: string }>("getAccountNonce", params));
                    edit(setNonce)(r.nonce);
                  } catch (e) {
                    setLoadError(errorMessage(e));
                  }
                }}
              >
                fetch getAccountNonce
              </button>
            }
          >
            <input className={inputClass} value={nonce} onChange={(e) => edit(setNonce)(e.target.value)} inputMode="numeric" />
            <span className="mt-1 block text-[11px] text-zinc-500">Signed but only checked for EVM txs; VTXO spends are replay-protected.</span>
          </Field>
        </div>
      </Card>

      <Card className="flex flex-col gap-4">
        <div className="text-sm font-semibold text-zinc-50">2 · What to send</div>
        <div className="flex flex-wrap gap-1">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => edit(setMode)(m.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                mode === m.id ? "bg-orange-500 text-zinc-950" : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
        <div className="text-xs leading-5 text-zinc-400">
          {modeInfo.blurb} <span className="font-mono text-zinc-500">{modeInfo.action}</span>
        </div>

        {mode === "pay" || mode === "cancel" ? (
          <Field
            label="Request id (32-byte hex: the signed request tx hash)"
            hint={
              mode === "pay" ? (
                <button type="button" className="text-orange-400 hover:underline disabled:opacity-50" disabled={!requestId || lookup.busy} onClick={lookUpRequest}>
                  {lookup.busy ? "looking up…" : "look up payee & amount"}
                </button>
              ) : undefined
            }
          >
            <input
              className={inputClass}
              value={requestId}
              onChange={(e) => {
                edit(setRequestId)(e.target.value.trim());
                setLookup({ busy: false });
              }}
              placeholder="64 hex chars"
              spellCheck={false}
            />
            {lookup.error ? <span className="mt-1 block text-[11px] text-red-300">{lookup.error}</span> : null}
            {lookup.memo ? <span className="mt-1 block text-[11px] text-zinc-400">memo: {lookup.memo}</span> : null}
          </Field>
        ) : null}

        {mode === "send" || mode === "pay" ? (
          <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
            <Field label={mode === "pay" ? "Payee (taproot address or pubkey hex)" : "Recipient (taproot address or pubkey hex)"}>
              <input className={inputClass} value={to} onChange={(e) => edit(setTo)(e.target.value.trim())} placeholder={`${network.hrp}1p… or 64 hex chars`} spellCheck={false} />
            </Field>
            <Field label="Amount (sats)">
              <input className={inputClass} value={amount} onChange={(e) => edit(setAmount)(e.target.value)} inputMode="numeric" />
            </Field>
          </div>
        ) : null}

        {mode === "batch" ? (
          <div className="flex flex-col gap-2">
            {rows.map((r, i) => (
              <div key={i} className="grid items-end gap-2 sm:grid-cols-[1fr_12rem_auto]">
                <Field label={`Recipient ${i + 1}`}>
                  <input
                    className={inputClass}
                    value={r.to}
                    placeholder={`${network.hrp}1p… or 64 hex chars`}
                    spellCheck={false}
                    onChange={(e) => edit(setRows)(rows.map((x, j) => (j === i ? { ...x, to: e.target.value.trim() } : x)))}
                  />
                </Field>
                <Field label="Amount (sats)">
                  <input
                    className={inputClass}
                    value={r.amount}
                    inputMode="numeric"
                    onChange={(e) => edit(setRows)(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))}
                  />
                </Field>
                <Button variant="ghost" disabled={rows.length <= 1} onClick={() => edit(setRows)(rows.filter((_, j) => j !== i))}>
                  Remove
                </Button>
              </div>
            ))}
            <div>
              <Button variant="secondary" onClick={() => edit(setRows)([...rows, { to: "", amount: "1000" }])}>
                Add recipient
              </Button>
            </div>
          </div>
        ) : null}

        {mode === "request" ? (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Requested amount (sats)">
              <input className={inputClass} value={amount} onChange={(e) => edit(setAmount)(e.target.value)} inputMode="numeric" />
            </Field>
            <Field label="Expiry height (0 = never)">
              <input className={inputClass} value={expiry} onChange={(e) => edit(setExpiry)(e.target.value)} inputMode="numeric" />
            </Field>
            <Field label="Memo" hint={`${new TextEncoder().encode(memo).length}/256 bytes`}>
              <input className={inputClass} value={memo} onChange={(e) => edit(setMemo)(e.target.value)} placeholder="BTC risk signal, 1 call" />
            </Field>
          </div>
        ) : null}

        <label className="flex items-start gap-2 text-xs text-zinc-400">
          <input type="checkbox" className="mt-0.5 size-3.5 accent-orange-500" checked={bindChainId} onChange={(e) => edit(setBindChainId)(e.target.checked)} />
          <span>
            Bind the signature to chain id <code>{network.chainId}</code> (tagged sighash, <code>signTachiTx(tx, signer, chainId)</code>).
            Off by default: the signet daemon currently answers a tagged signature with{" "}
            <code>invalid signature</code>, as the SDK warns, so only enable it to test that rollout.
          </span>
        </label>
      </Card>

      <Card className="flex flex-col gap-1">
        <div className="mb-2 text-sm font-semibold text-zinc-50">3 · Build → sign → check → broadcast → commit</div>

        <StepRow n={1} title="Build" fn={modeInfo.action} state={steps.build} onRun={() => runStep("build", modeInfo.action, buildParams())}>
          {built && builtInputTotal !== null ? <TxReview tx={built} inputTotal={builtInputTotal} /> : null}
        </StepRow>

        <StepRow
          n={2}
          title="Sign"
          fn="signTachiTx"
          state={steps.sign}
          disabled={!built}
          onRun={() =>
            runStep("sign", "signTachiTx", { tx: built!.txHex, secretKeyHex: key.secretKeyHex, chainId, inputTotalSats: builtInputTotal })
          }
        >
          {signed ? (
            <KeyValue
              rows={[
                [mode === "request" ? "request id (tx hash)" : "tx hash", <HexWithCopy key="h" hex={signed.txHash ?? ""} />],
                ["signed sighash", <span key="s">{signed.sigHash}{chainId ? ` (tagged: ${chainId})` : ""}</span>],
                ["signed tx hex", <HexWithCopy key="x" hex={signed.txHex} />],
              ]}
            />
          ) : null}
        </StepRow>

        <StepRow
          n={3}
          title="Decode on daemon"
          fn="decodeTachiTxOnDaemon"
          note="Read-only: confirms the daemon parses the envelope as built."
          state={steps.decode}
          disabled={!signed}
          onRun={() => runStep("decode", "decodeTachiTxOnDaemon", { tx: signed!.txHex, ...daemon })}
        />

        <StepRow
          n={4}
          title="Validate on daemon"
          fn="validateTachiTxOnDaemon"
          note="Diagnostic only: the SDK documents false negatives on current daemons, so it does not gate the broadcast."
          state={steps.validate}
          disabled={!signed}
          onRun={() => runStep("validate", "validateTachiTxOnDaemon", { tx: signed!.txHex, ...daemon })}
        />

        <StepRow
          n={5}
          title="Broadcast"
          fn="broadcastTachiTx"
          writes
          note="code 0 means mempool admission, not commit."
          state={steps.broadcast}
          disabled={!signed}
          onRun={() => runStep("broadcast", "broadcastTachiTx", { tx: signed!.txHex, ...daemon })}
        >
          {broadcast ? <TxLink hash={broadcast.tendermintTxHash} ctx={ctx} /> : null}
        </StepRow>

        <StepRow
          n={6}
          title="Wait for commit"
          fn="waitForTachiTxCommit"
          note="Polls /tachi_tx for up to 60 s; throws as soon as the daemon reports a failure."
          state={steps.commit}
          disabled={!broadcast}
          onRun={async () => {
            const status = await runStep<TxStatus>("commit", "waitForTachiTxCommit", { hash: broadcast!.tendermintTxHash, overallTimeoutMs: 60_000, ...daemon });
            if (status) void refresh();
          }}
        >
          {commit ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <Badge tone="green">{commit.state || "committed"}</Badge>
                <span className="text-zinc-400">epoch {commit.epoch}</span>
                <TxLink hash={commit.hash} ctx={ctx} />
              </div>
              {mode === "request" && signed?.txHash ? (
                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                  Request id <code className="text-zinc-200">{signed.txHash}</code>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setRequestId(signed.txHash!);
                      setLookup({ busy: false });
                      edit(setMode)("cancel");
                    }}
                  >
                    Cancel it
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </StepRow>
      </Card>
    </FlowSection>
  );
}

function okData<T>(s: StepState | undefined): T | null {
  return s?.status === "ok" ? (s.data as T) : null;
}

function inputTotalOf(summary: DescribedTx["summary"]): bigint {
  return BigInt(summary.outputTotalSats) + BigInt(summary.feeSats) + BigInt(summary.burnedSats ?? "0");
}

function FlowSection({ children }: { children: ReactNode }) {
  return (
    <section className="mb-10">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-orange-400">Send sats (guided)</h3>
      <p className="mb-3 max-w-3xl text-sm text-zinc-400">
        Spend the playground key&apos;s VTXOs end to end. Each step calls one library function and shows its real result.
      </p>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <Label hint={hint}>{label}</Label>
      {children}
    </label>
  );
}

function StepRow({
  n,
  title,
  fn,
  note,
  state,
  disabled,
  writes,
  onRun,
  children,
}: {
  n: number;
  title: string;
  fn: string;
  note?: string;
  state: StepState | undefined;
  disabled?: boolean;
  writes?: boolean;
  onRun: () => unknown;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 border-t border-zinc-800 py-3 first-of-type:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-zinc-800 font-mono text-[11px] text-zinc-300">{n}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-zinc-100">
              {title}
              <code className="font-mono text-[11px] font-normal text-zinc-500">{fn}</code>
              {state?.status === "ok" ? <Badge tone="green">ok</Badge> : state?.status === "error" ? <Badge tone="red">failed</Badge> : null}
            </div>
            {note ? <div className="text-[11px] text-zinc-500">{note}</div> : null}
          </div>
        </div>
        <Button variant={writes ? "secondary" : "primary"} onClick={onRun} disabled={disabled} busy={state?.status === "busy"}>
          {title}
        </Button>
      </div>
      {state?.status === "error" ? <ErrorBox message={state.error} /> : null}
      {state?.status === "ok" ? (
        <div className="flex flex-col gap-2 pl-9">
          {children}
          <JsonView value={state.data} maxHeight="16rem" />
        </div>
      ) : null}
    </div>
  );
}

/** The signer's review of a built tx: who gets paid, change, fee, and what would be burned. */
function TxReview({ tx, inputTotal }: { tx: DescribedTx; inputTotal: bigint }) {
  const { network } = usePlayground();
  const burned = tx.summary.burnedSats ?? "0";
  return (
    <KeyValue
      rows={[
        ["type", tx.typeName],
        ["sighash", <HexWithCopy key="s" hex={tx.sigHash} />],
        [
          "payments",
          tx.summary.payments.length === 0 ? (
            <span key="p">none (fee-only)</span>
          ) : (
            <span key="p" className="flex flex-col">
              {tx.summary.payments.map((p, i) => {
                const url = explorerAddressUrl(network, p.owner);
                return (
                  <span key={i}>
                    {formatSats(BigInt(p.amount))} → {url ? <ExternalLink href={url}>{shortHex(p.owner, 10, 8)}</ExternalLink> : shortHex(p.owner, 10, 8)}
                  </span>
                );
              })}
            </span>
          ),
        ],
        ["change to you", formatSats(BigInt(tx.summary.changeSats))],
        ["fee", formatSats(BigInt(tx.summary.feeSats))],
        ["inputs (daemon amounts)", formatSats(inputTotal)],
        ["burned", burned === "0" ? "0 sats" : <span key="b" className="text-red-300">{burned} sats: do not sign</span>],
      ]}
    />
  );
}

function HexWithCopy({ hex }: { hex: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className="break-all">{hex.length > 80 ? shortHex(hex, 40, 16) : hex}</span>
      <CopyButton text={hex} />
    </span>
  );
}

function TxLink({ hash, ctx }: { hash: string; ctx: PlaygroundContext }) {
  const lower = hash.toLowerCase();
  const url = explorerTxUrl(ctx.network, lower);
  return url ? <ExternalLink href={url}>view tx {shortHex(lower, 8, 6)} on explorer</ExternalLink> : <code>{lower}</code>;
}

// ── method cards ─────────────────────────────────────────────────────────────

/** Accepts tx wire hex, a tx JSON object, or a whole build/sign result (uses its txHex). */
function txArg(v: unknown): unknown {
  const s = String(v).trim();
  if (!s.startsWith("{")) return s;
  const parsed = JSON.parse(s) as Record<string, unknown>;
  return typeof parsed.txHex === "string" ? parsed.txHex : parsed;
}

const TX_FIELD: FieldSpec = {
  name: "tx",
  label: "tx",
  type: "textarea",
  required: true,
  placeholder: '0101… (txHex) or {"version":1,"type":1,…}',
  help: "Wire hex, the tx JSON, or a whole build/sign result from this page.",
};

const INPUTS_FIELD: FieldSpec = {
  name: "inputs",
  label: "inputs (VTXOs spent)",
  type: "json",
  required: true,
  placeholder: '[{ "vtxoId": "<64 hex>", "valueSats": "10000" }]',
  help: "valueSats only sizes the change output; the daemon spends each VTXO's real ledger amount.",
};

const SENDER_FIELD: FieldSpec = { name: "sender", label: "sender (pubkey or address)", required: true, prefill: "pubkey" };
const FEE_FIELD: FieldSpec = { name: "feeSats", label: "feeSats", type: "bigint", required: true, defaultValue: "1", help: "Flat ledger fee in sats (daemon minimum 1)." };
const NONCE_FIELD: FieldSpec = { name: "nonce", type: "bigint", defaultValue: "0", help: "Signed; only enforced for EVM txs." };
const REQUEST_ID_FIELD: FieldSpec = { name: "requestId", required: true, placeholder: "64 hex chars", help: "tachiTxHash of the signed PAYMENT_REQUEST tx." };

/** Parse the tx field (hex, JSON, or a build/sign result) into what /api/ledger expects. */
function withTx(v: FieldValues): FieldValues {
  return v.tx === undefined ? v : { ...v, tx: txArg(v.tx) };
}

function buildSpec(name: string, description: ReactNode, fields: FieldSpec[], signature?: string): MethodSpec {
  return { name, signature, description, fields, run: (v, ctx) => ledger(name, { ...v, network: ctx.network.walletChain }) };
}

const BUILD_SPECS: MethodSpec[] = [
  buildSpec(
    "buildTachiTxLedgerTransfer",
    "Move ledger sats to one Tachi account. Outputs: the payment plus change back to the sender, so inputs = amount + fee + change.",
    [SENDER_FIELD, { name: "to", label: "to (address or pubkey)", required: true }, { name: "amountSats", type: "bigint", required: true, defaultValue: "1000" }, FEE_FIELD, NONCE_FIELD, INPUTS_FIELD],
  ),
  buildSpec(
    "buildBatchLedgerTransfer",
    "Several recipients in one TRANSFER: buildTachiTxLedgerTransfer for the total (fee, coverage and change checks), then the payment output split per recipient.",
    [
      SENDER_FIELD,
      { name: "payments", type: "json", required: true, placeholder: '[{ "to": "tb1p…", "amountSats": "1000" }, { "to": "<pubkey hex>", "amountSats": "2000" }]' },
      FEE_FIELD,
      NONCE_FIELD,
      INPUTS_FIELD,
    ],
    "route composition over buildTachiTxLedgerTransfer",
  ),
  buildSpec(
    "buildTachiTxPaymentRequest",
    "Open a request to be paid into the sender's account. Pays only the fee; the signed tx hash is the request id.",
    [
      SENDER_FIELD,
      { name: "amountSats", type: "bigint", required: true, defaultValue: "1000" },
      { name: "expiryHeight", type: "bigint", defaultValue: "0", help: "Last payable block height; 0 = never." },
      { name: "memo", help: "≤ 256 UTF-8 bytes. Untrusted when read back from chain." },
      FEE_FIELD,
      NONCE_FIELD,
      INPUTS_FIELD,
    ],
  ),
  buildSpec(
    "buildTachiTxPaymentRequestPay",
    "Pay amountSats to the payee, settling requestId.",
    [SENDER_FIELD, { name: "to", label: "to (payee)", required: true }, { name: "amountSats", type: "bigint", required: true }, REQUEST_ID_FIELD, FEE_FIELD, NONCE_FIELD, INPUTS_FIELD],
  ),
  buildSpec("buildTachiTxPaymentRequestCancel", "The payee withdraws requestId. Pays only the fee.", [SENDER_FIELD, REQUEST_ID_FIELD, FEE_FIELD, NONCE_FIELD, INPUTS_FIELD]),
  {
    name: "buildTachiTxTransfer",
    signature: "buildTachiTxTransfer({ vault, inputs, outputs, feeSats, nonce, psbt })",
    description: (
      <>
        Wrap an L1 vault spend for the ledger: the PSBT from <code>buildVtxoPsbt</code> (Vault section), with the same
        inputs and outputs. The vault is rebuilt server-side from userPubkey and the daemon&apos;s live quorum (or the
        nodePubkeys you give). Needs a funded vault UTXO for the daemon to accept it.
      </>
    ),
    fields: [
      { name: "userPubkey", label: "userPubkey (vault user key, 32 or 33 B hex)", required: true, prefill: "pubkey" },
      { name: "psbt", type: "textarea", required: true, placeholder: "cHNidP8B… (base64) or hex" },
      {
        name: "inputs",
        type: "json",
        required: true,
        placeholder: '[{ "txid": "<64 hex, display order>", "vout": 0, "valueSats": "10000", "vtxoId": "<optional 64 hex>" }]',
        help: "Vault UTXOs the PSBT spends. scriptPubKey defaults to the vault output; vtxoId defaults to computeVtxoId(txid, vout).",
      },
      { name: "outputs", type: "json", required: true, placeholder: '[{ "address": "tb1p…", "valueSats": "9000" }]', help: "Taproot addresses on this network." },
      { name: "feeSats", type: "bigint", required: true, defaultValue: "1000", help: "The PSBT's implicit L1 fee in sats: sum(inputs) - sum(outputs)." },
      NONCE_FIELD,
      { name: "nodePubkeys", type: "json", placeholder: '["02…", "03…"]', help: "Optional; empty = the daemon's live consensus quorum." },
      { name: "threshold", type: "number", help: "Optional; defaults to the live quorum's threshold." },
      { name: "csvBlocks", type: "number", help: "Exit-leaf CSV of the vault (default 1008)." },
    ],
    run: (v, ctx) => ledger("buildTachiTxTransfer", { ...v, network: ctx.network.walletChain, rpcUrl: ctx.network.rpcUrl }),
  },
  buildSpec(
    "buildTachiTxDeposit",
    "DEPOSIT envelope registering a new VTXO owned by user. No inputs or PSBT; the daemon assigns the vtxoId (see vtxoIdFromDeposit).",
    [
      { name: "user", label: "user (pubkey or address)", required: true, prefill: "pubkey" },
      { name: "amountSats", type: "bigint", required: true, defaultValue: "1000" },
      { name: "feeSats", type: "bigint", help: "Defaults to 0." },
      NONCE_FIELD,
    ],
  ),
  buildSpec(
    "buildTachiTxLockForVault",
    "Lock VTXOs to a vault. Owner locking their own: just sign. Anyone else: owner signs lockConsentSigHash, apply withLockConsent, then sign.",
    [
      SENDER_FIELD,
      { name: "vaultId", required: true, placeholder: "64 hex chars (tachi_vault)" },
      { name: "vaultAddress", required: true, placeholder: "tb1p… vault P2TR address" },
      FEE_FIELD,
      NONCE_FIELD,
      { ...INPUTS_FIELD, placeholder: '[{ "vtxoId": "<64 hex>", "valueSats": "10000", "txid": "<optional L1 txid>", "vout": 0 }]' },
    ],
  ),
  buildSpec(
    "buildTachiTxVaultOpen",
    "Register a funded vault on-ledger (fee spend + VaultOpenPayload). Needs a real funding outpoint and the vault's 33-byte compressed user key.",
    [
      { name: "user", label: "user (pubkey)", required: true, prefill: "pubkey" },
      {
        name: "vaultOpen",
        type: "json",
        required: true,
        placeholder: '{ "fundingTxid": "<32B internal order>", "fundingVout": 0, "userKey": "<33B compressed>", "csvDelay": 144, "name": "optional" }',
      },
      { ...INPUTS_FIELD, placeholder: '[{ "vtxoId": "<64 hex>" }]', help: "Ledger VTXOs paying the open fee." },
      { name: "outputs", type: "json", required: true, placeholder: '[{ "owner": "<pubkey or address>", "amount": "9999" }]', help: "Change; sum(inputs) - sum(outputs) must equal feeSats." },
      FEE_FIELD,
      NONCE_FIELD,
    ],
  ),
  buildSpec(
    "buildTachiTxVaultClose",
    "Mark a vault closed after its L1 funding output was spent.",
    [
      { name: "user", label: "user (vault owner pubkey)", required: true, prefill: "pubkey" },
      { name: "vaultClose", type: "json", required: true, placeholder: '{ "vaultId": "<64 hex>", "spendTxid": "<32B internal order>" }' },
      { ...INPUTS_FIELD, placeholder: '[{ "vtxoId": "<64 hex>" }]', help: "Ledger VTXOs paying the fee." },
      { name: "outputs", type: "json", required: true, placeholder: '[{ "owner": "<pubkey or address>", "amount": "9999" }]' },
      FEE_FIELD,
      NONCE_FIELD,
    ],
  ),
];

function requireKey(ctx: PlaygroundContext) {
  if (!ctx.key) throw new Error("No playground key: set one in Account & Faucet first.");
  return ctx.key;
}

const CHAIN_ID_FIELD: FieldSpec = {
  name: "chainId",
  placeholder: "empty = daemon-parity sighash",
  help: "Optional, e.g. tachi-signet-1. The signet daemon currently rejects tagged signatures (invalid signature).",
};

const SIGN_SPECS: MethodSpec[] = [
  {
    name: "tachiTxSigHash",
    description: "The 32-byte hash a TachiTx signature covers (signature, PSBT and input txid/vout/value blanked).",
    fields: [TX_FIELD, CHAIN_ID_FIELD],
    run: (v) => ledger("tachiTxSigHash", withTx(v)),
  },
  {
    name: "signTachiTx",
    signature: "signTachiTx(tx, signer, chainId?) with the playground key",
    description: "Attach a BIP-340 signature. The tx pubKey must be the playground key. The secret key goes only to /api/ledger and is not logged.",
    writes: true,
    actionLabel: "Sign",
    fields: [TX_FIELD, CHAIN_ID_FIELD, { name: "inputTotalSats", type: "bigint", help: "Optional: input total from the daemon, to report burnedSats." }],
    run: (v, ctx) => ledger("signTachiTx", { ...withTx(v), secretKeyHex: requireKey(ctx).secretKeyHex }),
  },
  {
    name: "lockConsentSigHash",
    description: "What a vault owner signs to consent to someone else's LOCK_FOR_VAULT.",
    fields: [TX_FIELD],
    run: (v) => ledger("lockConsentSigHash", withTx(v)),
  },
  {
    name: "signLockConsent",
    signature: "BIP-340 over lockConsentSigHash, as the vault owner (playground key)",
    description: "Produce the owner's consent signature to feed withLockConsent.",
    writes: true,
    actionLabel: "Sign",
    fields: [TX_FIELD],
    run: (v, ctx) => ledger("signLockConsent", { ...withTx(v), secretKeyHex: requireKey(ctx).secretKeyHex }),
  },
  {
    name: "withLockConsent",
    description: "Attach the owner's consent signature before the sender signs. Pass ownerPubKey to verify it here.",
    fields: [TX_FIELD, { name: "ownerSig", required: true, placeholder: "128 hex chars" }, { name: "ownerPubKey", prefill: "pubkey" }],
    run: (v, ctx) => ledger("withLockConsent", { ...withTx(v), network: ctx.network.walletChain }),
  },
];

const ENCODE_SPECS: MethodSpec[] = [
  {
    name: "TACHI_TX_* constants",
    description: "Wire version, type codes, sighash tag prefix and PAYMENT_REQUEST_MAX_MEMO_BYTES.",
    run: () => ledger("constants", {}),
  },
  { name: "encodeTachiTx", description: "Wire-serialize a TachiTx (hex).", fields: [TX_FIELD], run: (v) => ledger("encodeTachiTx", withTx(v)) },
  { name: "encodeTachiTxBase64", description: "Encode then base64 (the form some RPCs take).", fields: [TX_FIELD], run: (v) => ledger("encodeTachiTxBase64", withTx(v)) },
  {
    name: "decodeTachiTx",
    description: "Parse wire bytes back into a TachiTx (exact inverse of encodeTachiTx), with its sighash, hash and value summary.",
    fields: [{ name: "hex", type: "textarea", required: true }, { name: "inputTotalSats", type: "bigint" }],
    run: (v) => ledger("decodeTachiTx", v),
  },
  { name: "tachiTxHash", description: "sha256 of the signed encoding: the daemon's tx hash, and the request id for a payment request. Refuses unsigned txs.", fields: [TX_FIELD], run: (v) => ledger("tachiTxHash", withTx(v)) },
  {
    name: "summarizeTachiTxValue",
    description: "Payments vs change vs fee. Pass inputTotalSats (fetched independently) to see what would be burned.",
    fields: [TX_FIELD, { name: "inputTotalSats", type: "bigint" }],
    run: (v) => ledger("summarizeTachiTxValue", withTx(v)),
  },
  {
    name: "computeVtxoId",
    description: "sha256(txid_bytes || be_uint32(vout)).",
    fields: [{ name: "txid", required: true, placeholder: "64 hex chars" }, { name: "vout", type: "number", defaultValue: "0" }],
    run: (v) => ledger("computeVtxoId", v),
    links: (r, _v, ctx) => linkIf(explorerVtxoUrl(ctx.network, (r as { vtxoId: string }).vtxoId), "VTXO on explorer"),
  },
  {
    name: "vtxoIdFromDeposit",
    description: "The vtxoId the daemon assigns to an output of a signed DEPOSIT.",
    fields: [TX_FIELD, { name: "outputIndex", type: "number", defaultValue: "0" }],
    run: (v) => ledger("vtxoIdFromDeposit", withTx(v)),
  },
  {
    name: "xOnlyFromAddress",
    description: "Decode a P2TR address on the current network into its 32-byte x-only key.",
    fields: [{ name: "address", required: true, prefill: "address" }],
    run: (v, ctx) => ledger("xOnlyFromAddress", { ...v, network: ctx.network.walletChain }),
  },
  {
    name: "encodePaymentRequestPayload",
    description: "amount i64 BE ‖ expiry i64 BE ‖ memo length u16 BE ‖ memo.",
    fields: [{ name: "amountSats", type: "bigint", required: true, defaultValue: "1000" }, { name: "expiryHeight", type: "bigint", defaultValue: "0" }, { name: "memo" }],
    run: (v) => ledger("encodePaymentRequestPayload", v),
  },
  {
    name: "decodePaymentRequestPayload",
    description: "Inverse of encodePaymentRequestPayload, with the daemon's checks. A request tx carries it in vaultPayload.",
    fields: [{ name: "hex", required: true }],
    run: (v) => ledger("decodePaymentRequestPayload", v),
  },
];

function linkIf(href: string | null, label: string) {
  return href ? [{ label, href }] : [];
}

function daemonSpec(spec: Omit<MethodSpec, "run"> & { prepare?: (v: FieldValues) => FieldValues }): MethodSpec {
  const { prepare = withTx, ...rest } = spec;
  return { ...rest, run: (v, ctx) => ledger(spec.name, { ...prepare(v), rpcUrl: ctx.network.rpcUrl, network: ctx.network.walletChain }) };
}

const txHashLink: MethodSpec["links"] = (r, _v, ctx) => {
  const res = r as { tendermintTxHash?: string; hash?: string; found?: boolean };
  const hash = res.tendermintTxHash ?? (res.found === false ? undefined : res.hash);
  return hash ? linkIf(explorerTxUrl(ctx.network, hash.toLowerCase()), "tx on explorer") : [];
};

const DAEMON_SPECS: MethodSpec[] = [
  daemonSpec({
    name: "getAccountNonce",
    signature: "GET /tachi_nonce",
    description: "Next expected EVM nonce for a key (0 for a fresh account). Ledger txs sign a nonce the daemon never checks.",
    fields: [{ name: "pubKey", label: "pubKey (or address)", required: true, prefill: "pubkey" }],
  }),
  daemonSpec({
    name: "decodeTachiTxOnDaemon",
    signature: "POST /tachi_txDecode",
    description: "Ask the daemon to decode a tx before broadcast. The recommended pre-broadcast check.",
    fields: [TX_FIELD],
  }),
  daemonSpec({
    name: "validateTachiTxOnDaemon",
    signature: "POST /tachi_txValidate",
    description: "The daemon's verdict without broadcasting. Diagnostic only: the SDK documents false negatives, so never gate a broadcast on it.",
    fields: [TX_FIELD],
  }),
  daemonSpec({
    name: "broadcastTachiTx",
    signature: "POST /tachi_txBroadcastSync",
    description: "Encode a signed TachiTx and submit it. code 0 = mempool admission; confirm with waitForTachiTxCommit.",
    writes: true,
    actionLabel: "Broadcast",
    fields: [TX_FIELD, { name: "treatDuplicateAsAccepted", type: "bool", help: "Only for a byte-identical retry." }],
    links: txHashLink,
  }),
  daemonSpec({
    name: "broadcastVtxoToTachiMempool",
    signature: "POST /tachi_txBroadcastSync",
    description: "Submit raw signed tx bytes as-is.",
    writes: true,
    actionLabel: "Broadcast",
    fields: [{ name: "txHex", type: "textarea", required: true }, { name: "treatDuplicateAsAccepted", type: "bool" }],
    links: txHashLink,
  }),
  daemonSpec({
    name: "getTachiTx",
    signature: "GET /tachi_tx",
    description: "Status and decoded body of a submitted tx. An unknown hash returns found: false.",
    fields: [{ name: "hash", required: true, placeholder: "64 hex chars" }],
    links: txHashLink,
  }),
  daemonSpec({
    name: "waitForTachiTxCommit",
    signature: "polls GET /tachi_tx",
    description: "Poll until the tx commits; throws on a terminal failure or timeout (capped at 120 s).",
    fields: [{ name: "hash", required: true, placeholder: "64 hex chars" }, { name: "overallTimeoutMs", type: "number", defaultValue: "60000" }],
    links: txHashLink,
  }),
  daemonSpec({
    name: "waitForVtxoCommit",
    signature: "polls GET /tachi_query?path=vtxo",
    description: "Poll until a VTXO id is committed (e.g. after a deposit). Capped at 120 s.",
    fields: [{ name: "vtxoId", required: true, placeholder: "64 hex chars" }, { name: "overallTimeoutMs", type: "number", defaultValue: "30000" }],
    links: (r, _v, ctx) => linkIf(explorerVtxoUrl(ctx.network, (r as { vtxoId: string }).vtxoId), "VTXO on explorer"),
  }),
];
