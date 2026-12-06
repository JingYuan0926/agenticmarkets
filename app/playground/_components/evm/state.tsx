"use client";

import type { VTXOItem } from "@tachibtc/tachi-sdk-ts";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchSpendableVtxos, parseSavedContracts, type SavedContract } from "../../_lib/evm";
import { errorMessage } from "../../_lib/format";
import { usePersistentString, usePlayground } from "../../_lib/store";

// ── spendable VTXOs of the playground key, shared by every tx form ───────────

interface VtxoState {
  vtxos: VTXOItem[] | null;
  error: string | null;
  loading: boolean;
  refresh: () => void;
}

const VtxoCtx = createContext<VtxoState | null>(null);

export function SpendableVtxosProvider({ children }: { children: ReactNode }) {
  const { client, key, network, track } = usePlayground();
  const pubKeyHex = key?.pubKeyHex ?? null;
  // VTXOs belong to a key on one network: results for another pair are stale.
  const owner = pubKeyHex ? `${network.rpcUrl}|${pubKeyHex}` : null;
  const [state, setState] = useState<{ for: string | null; vtxos: VTXOItem[] | null; error: string | null; loading: boolean }>({
    for: null,
    vtxos: null,
    error: null,
    loading: false,
  });
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (!pubKeyHex || !owner) return;
    let cancelled = false;
    track("evm", "getAddressVtxos (spendable)", { address: pubKeyHex }, () => fetchSpendableVtxos(client, pubKeyHex)).then(
      (vtxos) => !cancelled && setState({ for: owner, vtxos, error: null, loading: false }),
      (e: unknown) => !cancelled && setState({ for: owner, vtxos: null, error: errorMessage(e), loading: false }),
    );
    return () => {
      cancelled = true;
    };
  }, [client, pubKeyHex, owner, track, generation]);

  const refresh = useCallback(() => {
    setState((s) => ({ ...s, loading: true }));
    setGeneration((g) => g + 1);
  }, []);

  const current = state.for === owner;
  const value = useMemo<VtxoState>(
    () => ({
      vtxos: current ? state.vtxos : null,
      error: current ? state.error : null,
      loading: !!pubKeyHex && (!current || state.loading),
      refresh,
    }),
    [current, state, pubKeyHex, refresh],
  );
  return <VtxoCtx.Provider value={value}>{children}</VtxoCtx.Provider>;
}

export function useSpendableVtxos(): VtxoState {
  const ctx = useContext(VtxoCtx);
  if (!ctx) throw new Error("useSpendableVtxos must be used inside <SpendableVtxosProvider>");
  return ctx;
}

// ── contracts remembered per network ─────────────────────────────────────────

export function useSavedContracts() {
  const { networkId } = usePlayground();
  const storageKey = `tachi.evm.contracts.${networkId}`;
  const [json, setJson] = usePersistentString(storageKey, "[]");
  const contracts = useMemo(() => parseSavedContracts(json), [json]);

  // `save` runs when a deploy confirms, long after the click that started it,
  // so it reads the list from storage instead of a possibly stale render.
  const othersThan = useCallback(
    (address: string) =>
      parseSavedContracts(window.localStorage.getItem(storageKey) ?? "[]").filter(
        (x) => x.address.toLowerCase() !== address.toLowerCase(),
      ),
    [storageKey],
  );
  const save = useCallback((c: SavedContract) => setJson(JSON.stringify([c, ...othersThan(c.address)])), [othersThan, setJson]);
  const remove = useCallback(
    (address: string) => {
      const rest = othersThan(address);
      setJson(rest.length ? JSON.stringify(rest) : "");
    },
    [othersThan, setJson],
  );
  return { contracts, save, remove };
}
