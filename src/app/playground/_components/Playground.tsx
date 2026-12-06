"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { safeStringify } from "../_lib/format";
import { PlaygroundProvider, usePlayground, type LogEntry } from "../_lib/store";
import AccountSection from "../sections/Account";
import EvmSection from "../sections/Evm";
import ExtensionSection from "../sections/Extension";
import LedgerSection from "../sections/Ledger";
import McpSection from "../sections/Mcp";
import NodeRpcSection from "../sections/NodeRpc";
import VaultSection from "../sections/Vault";
import { Badge, Button, inputClass } from "./ui";

const SECTIONS = [
  { id: "account", label: "Account & Faucet", blurb: "Keys, balance, VTXOs", Component: AccountSection },
  { id: "rpc", label: "Node RPC", blurb: "Every TachiClient method", Component: NodeRpcSection },
  { id: "evm", label: "SatVM / EVM", blurb: "Deploy, call, read contracts", Component: EvmSection },
  { id: "mcp", label: "MCP Server", blurb: "Agent tools & payments", Component: McpSection },
  { id: "ledger", label: "Ledger Payments", blurb: "Build, sign, send Tachi txs", Component: LedgerSection },
  { id: "vault", label: "Taurus Vault", blurb: "Vault scripts, quorum, wallet", Component: VaultSection },
  { id: "extension", label: "Taurus Extension", blurb: "window.tachi signing", Component: ExtensionSection },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

function subscribeHash(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

function useActiveSection(): [SectionId, (id: SectionId) => void] {
  const hash = useSyncExternalStore(
    subscribeHash,
    () => window.location.hash.slice(1),
    () => "",
  );
  const active = (SECTIONS.find((s) => s.id === hash)?.id ?? "account") as SectionId;
  return [active, (id) => (window.location.hash = id)];
}

export default function Playground() {
  return (
    <PlaygroundProvider>
      <Shell />
    </PlaygroundProvider>
  );
}

function Shell() {
  const [active, setActive] = useActiveSection();
  const [consoleOpen, setConsoleOpen] = useState(true);

  return (
    <div className="flex min-h-screen flex-col bg-zinc-950 font-sans text-zinc-100">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <nav className="hidden w-60 shrink-0 border-r border-zinc-800 p-3 md:block">
          <ul className="sticky top-3 flex flex-col gap-1">
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => setActive(s.id)}
                  className={`w-full rounded-md px-3 py-2 text-left transition-colors ${
                    active === s.id ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
                  }`}
                >
                  <div className="text-sm font-medium">{s.label}</div>
                  <div className="text-[11px] text-zinc-500">{s.blurb}</div>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <main className="min-w-0 flex-1">
          <div className="border-b border-zinc-800 p-2 md:hidden">
            <select className={inputClass} value={active} onChange={(e) => setActive(e.target.value as SectionId)}>
              {SECTIONS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          <div className={`p-4 md:p-8 ${consoleOpen ? "pb-80" : "pb-16"}`}>
            {SECTIONS.map(({ id, Component }) => (
              <div key={id} hidden={active !== id}>
                <Component />
              </div>
            ))}
          </div>
        </main>
      </div>
      <LogConsole open={consoleOpen} onToggle={() => setConsoleOpen((o) => !o)} />
    </div>
  );
}

function TopBar() {
  const { network, networkId, setNetwork, client, key } = usePlayground();
  const [height, setHeight] = useState<{ rpc: string; h: number | null; err?: string } | null>(null);
  const [customDraft, setCustomDraft] = useState("");

  useEffect(() => {
    let cancelled = false;
    const tick = () =>
      client.getNodeInfo().then(
        (info) => !cancelled && setHeight({ rpc: network.rpcUrl, h: info.latest_block_height }),
        (e: unknown) => !cancelled && setHeight({ rpc: network.rpcUrl, h: null, err: e instanceof Error ? e.message : String(e) }),
      );
    tick();
    const t = setInterval(tick, 10_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [client, network.rpcUrl]);

  const live = height?.rpc === network.rpcUrl ? height : null;

  return (
    <header className="sticky top-0 z-20 flex flex-wrap items-center gap-3 border-b border-zinc-800 bg-zinc-950/90 px-4 py-3 backdrop-blur">
      <div className="flex items-center gap-2">
        <span className="grid size-7 place-items-center rounded bg-orange-500 font-mono text-sm font-bold text-zinc-950">₿</span>
        <div>
          <div className="text-sm font-semibold leading-tight">Tachi Playground</div>
          <div className="text-[11px] leading-tight text-zinc-500">Agentic execution on Bitcoin</div>
        </div>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <select
          className={`${inputClass} w-auto`}
          value={networkId}
          onChange={(e) => setNetwork(e.target.value as typeof networkId, e.target.value === "custom" ? customDraft || network.rpcUrl : undefined)}
        >
          <option value="signet">Signet</option>
          <option value="regtest">Regtest</option>
          <option value="custom">Custom RPC…</option>
        </select>
        {networkId === "custom" ? (
          <input
            className={`${inputClass} w-72`}
            placeholder="http://127.0.0.1:26670"
            defaultValue={network.rpcUrl}
            onChange={(e) => setCustomDraft(e.target.value)}
            onBlur={(e) => setNetwork("custom", e.target.value)}
          />
        ) : null}
        <span className="hidden font-mono text-[11px] text-zinc-500 lg:inline">{network.rpcUrl}</span>
        {live === null ? (
          <Badge>connecting…</Badge>
        ) : live.h !== null ? (
          <Badge tone="green">height {live.h.toLocaleString("en-US")}</Badge>
        ) : (
          <span title={live.err}>
            <Badge tone="red">offline</Badge>
          </span>
        )}
        {key ? <Badge tone="orange">{key.address.slice(0, 10)}…</Badge> : <Badge>no key</Badge>}
      </div>
    </header>
  );
}

const SOURCE_TONE: Record<LogEntry["source"], "zinc" | "blue" | "orange" | "green" | "yellow"> = {
  rpc: "blue",
  evm: "orange",
  mcp: "green",
  vault: "yellow",
  wallet: "yellow",
  extension: "zinc",
  ws: "blue",
};

function LogConsole({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { logs, clearLogs } = usePlayground();
  const [selected, setSelected] = useState<number | null>(null);
  const entry = logs.find((l) => l.id === selected) ?? logs[0];

  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur">
      <div className="flex items-center gap-3 px-4 py-1.5">
        <button type="button" className="text-xs font-semibold text-zinc-300 hover:text-zinc-50" onClick={onToggle}>
          {open ? "▾" : "▸"} Call log
        </button>
        <span className="text-[11px] text-zinc-500">
          {logs.length} call{logs.length === 1 ? "" : "s"} · {logs.filter((l) => !l.ok).length} failed
        </span>
        <Button variant="ghost" className="ml-auto !py-0.5 text-xs" onClick={clearLogs}>
          Clear
        </Button>
      </div>
      {open ? (
        <div className="grid h-64 grid-cols-1 border-t border-zinc-900 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <ul className="overflow-auto">
            {logs.length === 0 ? <li className="p-4 text-xs text-zinc-500">Calls you run show up here.</li> : null}
            {logs.map((l) => (
              <li key={l.id}>
                <button
                  type="button"
                  onClick={() => setSelected(l.id)}
                  className={`flex w-full items-center gap-2 px-4 py-1 text-left font-mono text-xs hover:bg-zinc-900 ${
                    entry?.id === l.id ? "bg-zinc-900" : ""
                  }`}
                >
                  <span className={l.ok ? "text-emerald-400" : "text-red-400"}>{l.ok ? "✓" : "✗"}</span>
                  <Badge tone={SOURCE_TONE[l.source]}>{l.source}</Badge>
                  <span className="truncate text-zinc-200">{l.method}</span>
                  <span className="ml-auto shrink-0 text-zinc-600">{l.ms} ms</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-auto border-l border-zinc-900 p-3 md:block">
            {entry ? (
              <pre className="font-mono text-[11px] leading-4 text-zinc-400">
                {safeStringify({
                  method: entry.method,
                  at: new Date(entry.at).toISOString(),
                  params: entry.params,
                  ...(entry.ok ? { result: entry.result } : { error: entry.error }),
                })}
              </pre>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
