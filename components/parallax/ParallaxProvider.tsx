"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { Address } from "viem";
import { createParallaxClient } from "@/lib/parallax/client";
import { defaultNetwork, getDeployment } from "@/lib/parallax/config";
import { ParallaxHttp } from "@/lib/parallax/http";
import { createSigner, type ParallaxSigner } from "@/lib/parallax/signer";
import type { Deployment, ParallaxClientApi, ParallaxNetwork } from "@/lib/parallax/types";
import { errorMessage } from "./format";

/** The playground's browser key (shared with /playground). */
const PLAYGROUND_KEY = "tachi.secretKey";
/** Optional key used only on the local anvil network (anvil accounts hold the test ETH for gas). */
const LOCAL_KEY = "parallax.localSecretKey";
const NETWORK_KEY = "parallax.network";
const STORAGE_EVENT = "parallax-storage";

function subscribeStorage(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(STORAGE_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(STORAGE_EVENT, cb);
  };
}

function useStoredString(key: string): [string | null, (v: string | null) => void] {
  const value = useSyncExternalStore(
    subscribeStorage,
    () => window.localStorage.getItem(key),
    () => null,
  );
  const set = useCallback(
    (v: string | null) => {
      if (v === null || v === "") window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, v);
      window.dispatchEvent(new Event(STORAGE_EVENT));
    },
    [key],
  );
  return [value, set];
}

export interface ParallaxContextValue {
  /** False on the server and during hydration: the key and chain client are not known yet. */
  ready: boolean;
  network: ParallaxNetwork;
  setNetwork: (n: ParallaxNetwork) => void;
  /** Null when Parallax has not been deployed to this network yet. */
  deployment: Deployment | null;
  signer: ParallaxSigner | null;
  keyError: string | null;
  /** Where the active key came from. */
  keySource: "playground" | "local-override" | null;
  setLocalKey: (secretKeyHex: string | null) => void;
  /** Read-only when there is no key; null when not deployed. */
  client: ParallaxClientApi | null;
  clientError: string | null;
  http: ParallaxHttp;
  address: Address | null;
  balance: bigint | null;
  refreshBalance: () => void;
  /** Chain time minus wall-clock time, in seconds (non-zero on anvil after evm_increaseTime). */
  chainOffsetSec: number;
}

const ParallaxContext = createContext<ParallaxContextValue | null>(null);
const ClockContext = createContext<number | null>(null);

const noopSubscribe = () => () => {};

/**
 * Reads the key from localStorage and talks to the chain from the browser. On the
 * server (and during hydration) it renders keyless with no chain client, so pages
 * show their loading state until the browser takes over.
 */
export function ParallaxProvider({ children }: { children: ReactNode }) {
  const inBrowser = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );

  const [storedNetwork, setStoredNetwork] = useStoredString(NETWORK_KEY);
  const [playgroundKey] = useStoredString(PLAYGROUND_KEY);
  const [localKey, setLocalKey] = useStoredString(LOCAL_KEY);

  const network: ParallaxNetwork = storedNetwork === "signet" || storedNetwork === "local" ? storedNetwork : defaultNetwork();
  const setNetwork = useCallback((n: ParallaxNetwork) => setStoredNetwork(n), [setStoredNetwork]);

  const deployment = useMemo(() => getDeployment(network), [network]);

  const keySource = network === "local" && localKey ? "local-override" : playgroundKey ? "playground" : null;
  const secretKeyHex = keySource === "local-override" ? localKey : keySource === "playground" ? playgroundKey : null;

  const { signer, keyError } = useMemo(() => {
    if (!secretKeyHex) return { signer: null, keyError: null };
    try {
      return { signer: createSigner(network, secretKeyHex), keyError: null };
    } catch (e) {
      return { signer: null, keyError: `Your stored key is not usable: ${errorMessage(e)}` };
    }
  }, [network, secretKeyHex]);

  const { client, clientError } = useMemo(() => {
    if (!deployment || !inBrowser) return { client: null, clientError: null };
    try {
      const c: ParallaxClientApi = createParallaxClient(network, signer ? (secretKeyHex ?? undefined) : undefined);
      return { client: c, clientError: null };
    } catch (e) {
      return { client: null, clientError: errorMessage(e) };
    }
  }, [deployment, inBrowser, network, signer, secretKeyHex]);

  // Requests are only made from effects and handlers, i.e. in the browser where the origin is known.
  const http = useMemo(
    () => new ParallaxHttp(inBrowser ? window.location.origin : "", network, signer ?? undefined),
    [inBrowser, network, signer],
  );

  const address = signer?.address ?? null;

  const [balanceState, setBalanceState] = useState<{ for: string; value: bigint } | null>(null);
  const [balanceNonce, setBalanceNonce] = useState(0);
  const refreshBalance = useCallback(() => setBalanceNonce((n) => n + 1), []);
  const balanceFor = client && address ? `${network}:${address}` : null;

  useEffect(() => {
    if (!client || !address || !balanceFor) return;
    let cancelled = false;
    const load = () =>
      client.balanceOf(address).then(
        (value) => !cancelled && setBalanceState({ for: balanceFor, value }),
        () => undefined,
      );
    load();
    const t = setInterval(load, 15_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [client, address, balanceFor, balanceNonce]);

  const balance = balanceState && balanceState.for === balanceFor ? balanceState.value : null;

  const [offset, setOffset] = useState<{ network: ParallaxNetwork; sec: number } | null>(null);
  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    const sync = () =>
      client.chain.now().then(
        (t) => !cancelled && setOffset({ network, sec: Number(t) - Math.floor(Date.now() / 1000) }),
        () => undefined,
      );
    sync();
    const t = setInterval(sync, 30_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [client, network]);
  const chainOffsetSec = offset && offset.network === network ? offset.sec : 0;

  const value = useMemo<ParallaxContextValue>(
    () => ({
      ready: inBrowser,
      network,
      setNetwork,
      deployment,
      signer,
      keyError,
      keySource,
      setLocalKey,
      client,
      clientError,
      http,
      address,
      balance,
      refreshBalance,
      chainOffsetSec,
    }),
    [inBrowser, network, setNetwork, deployment, signer, keyError, keySource, setLocalKey, client, clientError, http, address, balance, refreshBalance, chainOffsetSec],
  );

  return (
    <ParallaxContext.Provider value={value}>
      <ClockProvider offsetSec={chainOffsetSec}>{children}</ClockProvider>
    </ParallaxContext.Provider>
  );
}

/** Ticks once per second; only components that read useChainNow() re-render. */
function ClockProvider({ offsetSec, children }: { offsetSec: number; children: ReactNode }) {
  const [wall, setWall] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setWall(Math.floor(Date.now() / 1000));
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);
  return <ClockContext.Provider value={wall === null ? null : wall + offsetSec}>{children}</ClockContext.Provider>;
}

export function useParallax(): ParallaxContextValue {
  const ctx = useContext(ParallaxContext);
  if (!ctx) throw new Error("useParallax must be used inside <ParallaxProvider>");
  return ctx;
}

/** Current chain time in unix seconds (null until the first tick after mount). */
export function useChainNow(): number | null {
  return useContext(ClockContext);
}
