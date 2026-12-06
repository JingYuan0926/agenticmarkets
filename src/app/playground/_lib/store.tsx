"use client";

import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { errorMessage } from "./format";
import { keyFromSecret, type PlaygroundKey } from "./keys";
import { DEFAULT_NETWORK, NETWORKS, type NetworkConfig, type NetworkId } from "./networks";

// ── persisted settings (localStorage, hydration-safe) ────────────────────────

const STORAGE_EVENT = "tachi-playground-storage";

function subscribeStorage(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(STORAGE_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(STORAGE_EVENT, cb);
  };
}

/** A string setting persisted in localStorage. Renders `fallback` on the server. */
export function usePersistentString(key: string, fallback: string): [string, (v: string) => void] {
  const value = useSyncExternalStore(
    subscribeStorage,
    () => window.localStorage.getItem(key) ?? fallback,
    () => fallback,
  );
  const set = useCallback(
    (v: string) => {
      if (v === "") window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, v);
      window.dispatchEvent(new Event(STORAGE_EVENT));
    },
    [key],
  );
  return [value, set];
}

// ── call log ─────────────────────────────────────────────────────────────────

export type LogSource = "rpc" | "evm" | "mcp" | "vault" | "wallet" | "extension" | "ws";

export interface LogEntry {
  id: number;
  at: number;
  source: LogSource;
  method: string;
  params?: unknown;
  ok: boolean;
  result?: unknown;
  error?: string;
  ms: number;
}

// ── context ──────────────────────────────────────────────────────────────────

export interface PlaygroundContext {
  network: NetworkConfig;
  networkId: NetworkId;
  /** Switch network. For "custom", pass the RPC URL (other fields fall back to signet). */
  setNetwork: (id: NetworkId, customRpcUrl?: string) => void;
  /** A TachiClient bound to the current network's RPC URL. */
  client: TachiClient;

  /** The active playground key, derived for the current network, or null. */
  key: PlaygroundKey | null;
  keyError: string | null;
  setSecretKey: (secretKeyHex: string | null) => void;

  /** Bearer token for the hosted MCP server (sent only to our own /api/mcp proxy). */
  mcpToken: string;
  setMcpToken: (t: string) => void;
  /** Optional daemon API key (X-Api-Key) that unlocks vault reconstruction params. */
  apiKey: string;
  setApiKey: (k: string) => void;

  logs: LogEntry[];
  clearLogs: () => void;
  /**
   * Run `fn`, time it, and record the call in the log. Re-throws on failure so
   * callers can show the error inline too.
   */
  track: <T>(source: LogSource, method: string, params: unknown, fn: () => Promise<T>) => Promise<T>;
}

const Ctx = createContext<PlaygroundContext | null>(null);

let nextLogId = 1;
const MAX_LOGS = 200;

export function PlaygroundProvider({ children }: { children: ReactNode }) {
  const [networkId, setNetworkId] = usePersistentString("tachi.network", "signet");
  const [customRpc, setCustomRpc] = usePersistentString("tachi.customRpc", "");
  const [secretKeyHex, setSecretKeyHex] = usePersistentString("tachi.secretKey", "");
  const [mcpToken, setMcpToken] = usePersistentString("tachi.mcpToken", "");
  const [apiKey, setApiKey] = usePersistentString("tachi.apiKey", "");
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const id = (["signet", "regtest", "custom"].includes(networkId) ? networkId : "signet") as NetworkId;

  const network = useMemo<NetworkConfig>(() => {
    if (id === "custom") {
      return { ...DEFAULT_NETWORK, id: "custom", label: "Custom RPC", rpcUrl: customRpc || DEFAULT_NETWORK.rpcUrl };
    }
    return NETWORKS[id];
  }, [id, customRpc]);

  const client = useMemo(() => new TachiClient({ baseUrl: network.rpcUrl }), [network.rpcUrl]);

  const { key, keyError } = useMemo(() => {
    if (!secretKeyHex) return { key: null, keyError: null };
    try {
      return { key: keyFromSecret(secretKeyHex, network.hrp), keyError: null };
    } catch (e) {
      return { key: null, keyError: errorMessage(e) };
    }
  }, [secretKeyHex, network.hrp]);

  const setNetwork = useCallback(
    (next: NetworkId, customRpcUrl?: string) => {
      if (next === "custom" && customRpcUrl !== undefined) setCustomRpc(customRpcUrl.replace(/\/+$/, ""));
      setNetworkId(next);
    },
    [setCustomRpc, setNetworkId],
  );

  const track = useCallback(
    async <T,>(source: LogSource, method: string, params: unknown, fn: () => Promise<T>): Promise<T> => {
      const t0 = performance.now();
      const push = (e: Omit<LogEntry, "id" | "at" | "ms" | "source" | "method" | "params">) =>
        setLogs((prev) =>
          [
            { id: nextLogId++, at: Date.now(), ms: Math.round(performance.now() - t0), source, method, params, ...e },
            ...prev,
          ].slice(0, MAX_LOGS),
        );
      try {
        const result = await fn();
        push({ ok: true, result });
        return result;
      } catch (e) {
        push({ ok: false, error: errorMessage(e) });
        throw e;
      }
    },
    [],
  );

  const value = useMemo<PlaygroundContext>(
    () => ({
      network,
      networkId: id,
      setNetwork,
      client,
      key,
      keyError,
      setSecretKey: (hex) => setSecretKeyHex(hex ?? ""),
      mcpToken,
      setMcpToken,
      apiKey,
      setApiKey,
      logs,
      clearLogs: () => setLogs([]),
      track,
    }),
    [network, id, setNetwork, client, key, keyError, setSecretKeyHex, mcpToken, setMcpToken, apiKey, setApiKey, logs, track],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePlayground(): PlaygroundContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("usePlayground must be used inside <PlaygroundProvider>");
  return ctx;
}

// ── server route helper ──────────────────────────────────────────────────────

/**
 * POST `{ action, params }` to one of this app's own API routes (e.g.
 * "/api/vault") and return `data`, throwing the route's error message on
 * failure. Routes reply `{ ok: true, data }` or `{ ok: false, error }`.
 */
export async function callServer<T = unknown>(route: string, action: string, params: unknown = {}): Promise<T> {
  const res = await fetch(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, params }),
  });
  let body: { ok?: boolean; data?: T; error?: string } | null = null;
  try {
    body = await res.json();
  } catch {
    throw new Error(`${route} ${action}: HTTP ${res.status} (non-JSON response)`);
  }
  if (!res.ok || !body?.ok) throw new Error(body?.error ?? `${route} ${action}: HTTP ${res.status}`);
  return body.data as T;
}
