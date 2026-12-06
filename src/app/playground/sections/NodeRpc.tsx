"use client";

import type { TachiEvent, WatchFilters } from "@tachibtc/tachi-sdk-ts";
import { useEffect, useRef, useState } from "react";
import { MethodList, MethodRunner, type MethodSpec } from "../_components/MethodRunner";
import {
  Badge,
  Button,
  Card,
  CopyButton,
  ErrorBox,
  ExternalLink,
  Group,
  Label,
  Notice,
  SectionHeader,
  Spinner,
  inputClass,
} from "../_components/ui";
import { errorMessage, safeStringify, shortHex } from "../_lib/format";
import { explorerAddressUrl, explorerContractUrl, explorerTxUrl, explorerVtxoUrl } from "../_lib/networks";
import {
  RAW_PRESETS,
  assertDaemonPath,
  loadRpcSamples,
  rpcGroups,
  type RawDraft,
  type RpcSamples,
} from "../_lib/rpc-specs";
import { usePlayground } from "../_lib/store";

export default function NodeRpcSection() {
  const { network } = usePlayground();
  const { samples, error, loading, refresh } = useRpcSamples();
  // Cards read their defaults once at mount: remount them when the first samples for this network arrive.
  const cardsKey = `${network.rpcUrl}:${samples ? "samples" : "none"}`;

  return (
    <div>
      <SectionHeader
        title="Node RPC"
        description={
          <>
            Every <code className="font-mono text-zinc-300">TachiClient</code> method from{" "}
            <code className="font-mono text-zinc-300">@tachibtc/tachi-sdk-ts</code>, called straight from the browser against{" "}
            <code className="font-mono text-zinc-300">{network.rpcUrl}</code>, plus the live event stream and raw access to daemon routes the SDK
            does not wrap. Inputs are prefilled from live chain data.
          </>
        }
      />
      <SamplesPanel samples={samples} error={error} loading={loading} onRefresh={refresh} />
      <div key={cardsKey}>
        {rpcGroups(samples).map((g) => (
          <Group key={g.title} title={g.title} description={g.description}>
            <MethodList specs={g.specs} />
          </Group>
        ))}
      </div>
      {/* Not under cardsKey: arriving samples must not cut a running stream or reset a chosen preset. */}
      <div key={network.rpcUrl}>
        <Group
          title="Live events"
          description="client.watch(filters) opens a WebSocket to /tachi_ws. Transaction alerts arrive twice: state pending at CheckTx, then committed. Only start/stop/errors go to the call log; events stay in the feed."
        >
          <WatchCard />
        </Group>
        <Group
          title="Raw daemon request"
          description="GET or POST any path on the daemon, for routes tachi-sdk-ts does not wrap. The presets are the routes the Tachi MCP server calls, with the parameter names it sends."
        >
          <RawRequestCard samples={samples} />
        </Group>
      </div>
    </div>
  );
}

// ── live samples ─────────────────────────────────────────────────────────────

function useRpcSamples() {
  const { client, network } = usePlayground();
  const [state, setState] = useState<{ rpcUrl: string; samples?: RpcSamples; error?: string } | null>(null);
  const [reloads, setReloads] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const rpcUrl = network.rpcUrl;

  useEffect(() => {
    let cancelled = false;
    loadRpcSamples(client, rpcUrl).then(
      (samples) => {
        if (cancelled) return;
        setState({ rpcUrl, samples });
        setRefreshing(false);
      },
      (e: unknown) => {
        if (cancelled) return;
        setState((prev) => ({ rpcUrl, samples: prev?.rpcUrl === rpcUrl ? prev.samples : undefined, error: errorMessage(e) }));
        setRefreshing(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, rpcUrl, reloads]);

  const current = state?.rpcUrl === rpcUrl ? state : null;
  return {
    samples: current?.samples ?? null,
    error: current?.error ?? null,
    loading: current === null || refreshing,
    refresh: () => {
      setRefreshing(true);
      setReloads((n) => n + 1);
    },
  };
}

function SamplesPanel({
  samples,
  error,
  loading,
  onRefresh,
}: {
  samples: RpcSamples | null;
  error: string | null;
  loading: boolean;
  onRefresh: () => void;
}) {
  const { network } = usePlayground();
  return (
    <Card className="mb-8 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-orange-400">Live samples</h3>
        <span className="text-[11px] text-zinc-500">getStats · listTransactions(pageSize 5) · listVtxos · getRawTransaction · getEvmReceipt</span>
        <Button variant="secondary" className="ml-auto !py-1 text-xs" onClick={onRefresh} busy={loading}>
          Refresh
        </Button>
      </div>
      {error ? <ErrorBox message={`Could not load samples: ${error}`} /> : null}
      {!samples ? (
        loading ? (
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <Spinner /> Loading the latest height, recent transactions and a VTXO…
          </div>
        ) : null
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <Badge tone="blue">height {samples.height.toLocaleString("en-US")}</Badge>
            <Badge tone="blue">epoch {samples.epoch.toLocaleString("en-US")}</Badge>
          </div>
          <div>
            <Label hint="copy one into any hash field">Recent transactions</Label>
            <ul className="flex flex-col divide-y divide-zinc-800 rounded-md border border-zinc-800 bg-zinc-950">
              {samples.recentTxs.length === 0 ? <li className="px-3 py-2 text-xs text-zinc-500">No transactions returned.</li> : null}
              {samples.recentTxs.map((t) => {
                const href = explorerTxUrl(network, t.tx_hash);
                return (
                  <li key={t.tx_hash} className="flex flex-wrap items-center gap-2 px-3 py-1.5 font-mono text-xs">
                    <span className="text-zinc-200" title={t.tx_hash}>
                      {shortHex(t.tx_hash, 12, 8)}
                    </span>
                    <Badge tone={t.type.startsWith("evm_") ? "orange" : "zinc"}>{t.type}</Badge>
                    <span className="text-zinc-500">h {t.height}</span>
                    <span className="text-zinc-500">{t.state}</span>
                    <span className="ml-auto flex items-center gap-2">
                      <CopyButton text={t.tx_hash} label="Copy hash" />
                      {href ? <ExternalLink href={href}>explorer</ExternalLink> : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
          <SampleRow label="Active account (pubkey)" value={samples.account} href={samples.account ? explorerAddressUrl(network, samples.account) : null} />
          <SampleRow label="VTXO" value={samples.vtxo?.id} href={samples.vtxo ? explorerVtxoUrl(network, samples.vtxo.id) : null} />
          <SampleRow
            label="EVM contract (recently called)"
            value={samples.evm?.contract}
            href={samples.evm?.contract ? explorerContractUrl(network, samples.evm.contract) : null}
          />
        </>
      )}
    </Card>
  );
}

function SampleRow({ label, value, href }: { label: string; value?: string; href: string | null }) {
  if (!value) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="w-52 shrink-0 text-zinc-500">{label}</span>
      <code className="min-w-0 break-all font-mono text-zinc-200">{value}</code>
      <CopyButton text={value} />
      {href ? <ExternalLink href={href}>explorer</ExternalLink> : null}
    </div>
  );
}

// ── live events ──────────────────────────────────────────────────────────────

const MAX_EVENTS = 200;

interface FeedItem {
  id: number;
  at: number;
  ev: TachiEvent;
}

const EVENT_TONE: Record<string, "blue" | "green" | "orange"> = { block: "blue", tx: "green", validator: "orange" };

function eventSummary(ev: TachiEvent): string {
  const block = ev.block as { height?: number; tx_count?: number; block_hash?: string } | undefined;
  if (ev.event === "block" && block) return `#${block.height} · ${block.tx_count ?? 0} tx · ${shortHex(block.block_hash ?? "", 10, 6)}`;
  const payload = Object.fromEntries(Object.entries(ev).filter(([k]) => k !== "event"));
  return safeStringify(payload, 0).slice(0, 160);
}

function WatchCard() {
  const { client, key, track } = usePlayground();
  const [address, setAddress] = useState("");
  const [vault, setVault] = useState("");
  const [vaultId, setVaultId] = useState("");
  const [blocks, setBlocks] = useState(true);
  const [validators, setValidators] = useState(false);
  const [running, setRunning] = useState(false);
  const [events, setEvents] = useState<FeedItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const nextId = useRef(1);

  // Stop the stream when the network (client) changes or the section unmounts.
  useEffect(() => () => abortRef.current?.abort(), [client]);

  async function start() {
    const filters: WatchFilters = {
      address: address.trim() || undefined,
      vault: vault.trim() || undefined,
      vaultId: vaultId.trim() || undefined,
      blocks: blocks || undefined,
      validators: validators || undefined,
    };
    const ac = new AbortController();
    abortRef.current = ac;
    setError(null);
    setRunning(true);
    let count = 0;
    try {
      const stream = client.watch(filters, { signal: ac.signal });
      void track("ws", "watch (start)", filters, async () => "subscribing to /tachi_ws");
      for await (const ev of stream) {
        count++;
        const item = { id: nextId.current++, at: Date.now(), ev };
        setEvents((prev) => [item, ...prev].slice(0, MAX_EVENTS));
      }
      const reason = ac.signal.aborted ? "stopped" : "socket closed by the daemon";
      void track("ws", "watch (end)", filters, async () => ({ reason, events: count }));
    } catch (e) {
      setError(errorMessage(e));
      track("ws", "watch (error)", filters, () => Promise.reject(e)).catch(() => {});
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setRunning(false);
    }
  }

  return (
    <Card className="flex min-w-0 flex-col gap-3 xl:col-span-2">
      <div className="flex items-start justify-between gap-3">
        <div>
          <code className="font-mono text-sm font-semibold text-zinc-50">watch</code>
          <div className="mt-0.5 font-mono text-[11px] text-zinc-500">WS /tachi_ws?address=&vault=&vaultId=&blocks=&validators=</div>
        </div>
        <div className="flex gap-2">
          {running ? (
            <Button variant="danger" onClick={() => abortRef.current?.abort()}>
              Stop
            </Button>
          ) : (
            <Button onClick={start}>Start</Button>
          )}
          <Button variant="ghost" onClick={() => setEvents([])} disabled={events.length === 0}>
            Clear
          </Button>
        </div>
      </div>
      <div className="text-xs leading-5 text-zinc-400">At least one filter is required (the daemon rejects a filterless connection). Signet produces a block about every 5 s.</div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block min-w-0">
          <Label
            hint={
              key ? (
                <button type="button" className="text-orange-400 hover:underline" onClick={() => setAddress(key.address)}>
                  use my address
                </button>
              ) : undefined
            }
          >
            address
          </Label>
          <input className={inputClass} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="tb1p… or pubkey: txs crediting it" spellCheck={false} disabled={running} />
        </label>
        <label className="block min-w-0">
          <Label>vault</Label>
          <input className={inputClass} value={vault} onChange={(e) => setVault(e.target.value)} placeholder="vault address: funds locked into it" spellCheck={false} disabled={running} />
        </label>
        <label className="block min-w-0">
          <Label>vaultId</Label>
          <input className={inputClass} value={vaultId} onChange={(e) => setVaultId(e.target.value)} placeholder="vault id: watchtower L1 spend alerts" spellCheck={false} disabled={running} />
        </label>
      </div>
      <div className="flex flex-wrap gap-5 text-xs text-zinc-300">
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-4 accent-orange-500" checked={blocks} onChange={(e) => setBlocks(e.target.checked)} disabled={running} />
          blocks (every committed block)
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-4 accent-orange-500" checked={validators} onChange={(e) => setValidators(e.target.checked)} disabled={running} />
          validators (new registrations)
        </label>
        <span className="ml-auto flex items-center gap-2 text-zinc-500">
          {running ? (
            <>
              <Spinner /> streaming
            </>
          ) : (
            "idle"
          )}{" "}
          · {events.length}/{MAX_EVENTS} events kept
        </span>
      </div>
      {error ? <ErrorBox message={error} /> : null}
      <ul className="max-h-96 overflow-auto rounded-md border border-zinc-800 bg-zinc-950">
        {events.length === 0 ? <li className="p-3 text-xs text-zinc-500">{running ? "Waiting for the first event…" : "Events show up here, newest first."}</li> : null}
        {events.map(({ id, at, ev }) => (
          <li key={id} className="border-b border-zinc-900 last:border-b-0">
            <details>
              <summary className="flex cursor-pointer items-center gap-2 px-3 py-1.5 font-mono text-xs hover:bg-zinc-900">
                <span className="text-zinc-600">{new Date(at).toLocaleTimeString()}</span>
                <Badge tone={EVENT_TONE[ev.event] ?? "yellow"}>{ev.event}</Badge>
                <span className="truncate text-zinc-300">{eventSummary(ev)}</span>
              </summary>
              <pre className="overflow-auto px-3 pb-2 font-mono text-[11px] leading-4 text-zinc-400">{safeStringify(ev)}</pre>
            </details>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ── raw daemon request ───────────────────────────────────────────────────────

/** Larger bodies freeze the pretty-printed JSON view. */
const MAX_RAW_RESPONSE_CHARS = 5_000_000;

const BLANK_DRAFT: RawDraft = { method: "GET", path: "/tachi_txStatus", query: "hash=", body: "" };

function rawRequestSpec(draft: RawDraft, note: string | undefined): MethodSpec {
  return {
    name: "fetch(rpcUrl + path)",
    signature: "any daemon route · query string or JSON body",
    description: note,
    fields: [
      {
        name: "method",
        type: "select",
        defaultValue: draft.method,
        options: [{ value: "GET" }, { value: "POST", label: "POST (JSON body)" }],
      },
      { name: "path", required: true, defaultValue: draft.path, placeholder: "/tachi_txStatus" },
      { name: "query", label: "query string", defaultValue: draft.query, placeholder: "hash=…&vout=0", help: "Without the leading ?. Empty values are sent as-is." },
      { name: "body", type: "json", label: "JSON body (POST only)", defaultValue: draft.body, placeholder: '{ "rip": { … } }' },
    ],
    run: async (v, { network }) => {
      const method = v.method as RawDraft["method"];
      const path = (v.path as string).trim();
      assertDaemonPath(path);
      const url = new URL(path, network.rpcUrl);
      url.search = new URLSearchParams(((v.query as string | undefined) ?? "").replace(/^\?/, "")).toString();
      const hasBody = method === "POST" && v.body !== undefined;
      const res = await fetch(url, {
        method,
        headers: hasBody ? { "content-type": "application/json" } : undefined,
        body: hasBody ? JSON.stringify(v.body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (text.length > MAX_RAW_RESPONSE_CHARS) {
        throw new Error(`${method} ${url.pathname} → HTTP ${res.status}: response is ${text.length.toLocaleString("en-US")} chars, over the ${MAX_RAW_RESPONSE_CHARS.toLocaleString("en-US")} the card renders. Narrow the query (page_size, height range).`);
      }
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // Daemon errors are plain text; keep them as a string.
      }
      if (!res.ok) throw new Error(`${method} ${url.pathname} → HTTP ${res.status}: ${text.trim().slice(0, 1000)}`);
      return { status: res.status, x_tachi_height: res.headers.get("x-tachi-height"), url: url.toString(), body };
    },
  };
}

function RawRequestCard({ samples }: { samples: RpcSamples | null }) {
  const { client } = usePlayground();
  const [presetId, setPresetId] = useState("");
  const [draft, setDraft] = useState<{ n: number; value: RawDraft; note?: string }>({ n: 0, value: BLANK_DRAFT });
  const [loading, setLoading] = useState(false);
  const [presetError, setPresetError] = useState<string | null>(null);

  async function choose(id: string) {
    setPresetId(id);
    setPresetError(null);
    const preset = RAW_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setLoading(true);
    try {
      const value = await preset.make(samples, client);
      setDraft((d) => ({ n: d.n + 1, value, note: preset.note }));
    } catch (e) {
      setPresetError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 xl:col-span-2">
      <Card className="flex flex-col gap-2">
        <Label hint={loading ? <Spinner /> : "fills the form below with live sample values"}>Preset</Label>
        <select className={inputClass} value={presetId} onChange={(e) => choose(e.target.value)} disabled={loading}>
          <option value="">Choose a daemon route…</option>
          {RAW_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        {presetError ? <ErrorBox message={presetError} /> : null}
        <Notice>
          Requests go from your browser straight to the daemon (CORS allows Content-Type and Authorization headers only), so routes that need
          X-Api-Key cannot be reached from here.
        </Notice>
      </Card>
      <MethodRunner key={draft.n} spec={rawRequestSpec(draft.value, draft.note)} />
    </div>
  );
}
