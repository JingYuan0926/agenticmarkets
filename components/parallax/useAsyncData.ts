"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "./format";

export interface AsyncData<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  refresh: () => void;
}

/**
 * Load `fetcher` whenever `key` changes and re-poll every `intervalMs` (0 = once).
 * Keeps the last good data while a refresh is in flight; `key` null = idle.
 */
export function useAsyncData<T>(key: string | null, fetcher: () => Promise<T>, intervalMs = 0): AsyncData<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null } | null>(null);
  const [nonce, setNonce] = useState(0);
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const data = await fetcherRef.current();
        if (!cancelled) setState({ key, data, error: null });
      } catch (e) {
        if (!cancelled) setState((prev) => ({ key, data: prev?.key === key ? prev.data : null, error: errorMessage(e) }));
      } finally {
        inFlight = false;
      }
    };
    void load();
    const t = intervalMs > 0 ? setInterval(load, intervalMs) : null;
    return () => {
      cancelled = true;
      if (t) clearInterval(t);
    };
  }, [key, intervalMs, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  const current = state && state.key === key ? state : null;
  return {
    data: current?.data ?? null,
    error: current?.error ?? null,
    loading: key !== null && current === null,
    refresh,
  };
}
