'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { bytesToHex } from 'viem';
import { useParallax } from '@/components/parallax-app/ParallaxProvider';
import { parsePusd } from '@/components/parallax-app/format';
import { explorerAddress } from '@/lib/parallax/config';
import { accountFromConnectResult, describeResultKeys, parseStoredAccount, type ExtensionAccount } from '@/lib/parallax/extension-account';
import { parseSecretKey, tachiAddressFromXOnly, xOnlyPublicKey } from '@/lib/parallax/signer';
import { PUSD_DECIMALS } from '@/lib/parallax/types';
import { EXTENSION_STORE_URL, getTachiExtension, requireExtensionMethod } from '@/app/playground/_lib/extension';

/** The browser key slot shared by the board, /parallax and /playground. */
const KEY_SLOT = 'tachi.secretKey';
const FAUCET_URL = 'https://faucet.tachibtc.com/signet';
/** The account shared by the Taurus Vault extension (JSON: xOnly, tachiAddress, evmAddress). */
const EXT_SLOT = 'tachi.extensionAccount';
const EXT_EVENT = 'tachi-extension-account';

function storeExtensionAccount(account: ExtensionAccount | null) {
  if (account) window.localStorage.setItem(EXT_SLOT, JSON.stringify(account));
  else window.localStorage.removeItem(EXT_SLOT);
  window.dispatchEvent(new Event(EXT_EVENT));
}

function subscribeExtensionAccount(cb: () => void) {
  window.addEventListener('storage', cb);
  window.addEventListener(EXT_EVENT, cb);
  return () => {
    window.removeEventListener('storage', cb);
    window.removeEventListener(EXT_EVENT, cb);
  };
}

/** The raw stored string, so the snapshot stays stable between renders. */
const extensionAccountSnapshot = () => window.localStorage.getItem(EXT_SLOT);

// Extensions inject window.tachi after page scripts may already have run, so poll.
function subscribeDetection(cb: () => void) {
  const timer = setInterval(cb, 1500);
  return () => clearInterval(timer);
}
const hasExtension = () => getTachiExtension() !== null;

function storeKey(secretKeyHex: string | null) {
  if (secretKeyHex) window.localStorage.setItem(KEY_SLOT, secretKeyHex);
  else window.localStorage.removeItem(KEY_SLOT);
  // A browser key replaces any extension account.
  if (secretKeyHex) storeExtensionAccount(null);
  // Both providers listen for their own same-tab event; the "storage" event only fires in other tabs.
  window.dispatchEvent(new Event('parallax-storage'));
  window.dispatchEvent(new Event('tachi-playground-storage'));
}

/** A new random BIP-340 key, made in the browser. It never leaves this browser. */
function newSecretKeyHex(): string {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const hex = bytesToHex(bytes).slice(2);
    try {
      parseSecretKey(hex);
      return hex;
    } catch {
      // Out of the secp256k1 range: astronomically rare, try again.
    }
  }
}

const noop = () => () => {};

function isLocalhost(): boolean {
  if (typeof window === 'undefined') return false;
  return ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const pusd = (v: bigint) => (Number(v) / 10 ** PUSD_DECIMALS).toLocaleString('en-US', { maximumFractionDigits: 2 });
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * "Connect wallet" for Tachi signet. Each visitor creates their own key; it is kept in
 * this browser's localStorage and never sent to our server. On localhost only, the team's demo
 * wallet (/api/dev-wallet, needs PARALLAX_DEMO_WALLET=1) is offered as well.
 */
export function TachiConnect() {
  const { ready, address, balance, network, client, refreshBalance } = useParallax();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const local = useSyncExternalStore(noop, isLocalhost, () => false);
  const extensionFound = useSyncExternalStore(subscribeDetection, hasExtension, () => false);
  const storedAccount = useSyncExternalStore(subscribeExtensionAccount, extensionAccountSnapshot, () => null);
  const extAccount = useMemo(() => parseStoredAccount(storedAccount), [storedAccount]);

  // Close the panel on an outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const tachiAddress = useMemo(() => {
    if (!address) return null;
    try {
      const key = window.localStorage.getItem(KEY_SLOT);
      return key ? tachiAddressFromXOnly(xOnlyPublicKey(parseSecretKey(key))) : null;
    } catch {
      return null;
    }
  }, [address]);

  if (!ready) return <button className="btn" disabled>Wallet…</button>;

  const reset = () => {
    setError(null);
    setNote(null);
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    reset();
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNote(`${what} copied.`);
    } catch {
      setError(`Could not copy the ${what.toLowerCase()}.`);
    }
  };

  const panel = 'absolute right-0 z-50 mt-2 w-80 rounded-lg border border-[var(--border)] bg-[var(--background,#fff)] p-3 text-sm shadow-xl';
  const item = 'w-full rounded-md border border-[var(--border)] px-3 py-2 text-left hover:bg-black/5 disabled:opacity-50';
  const muted = 'text-xs text-[var(--muted,#666)]';

  // ── connected with Taurus Vault (no browser key) ───────────────────────────
  if (!address && extAccount) {
    const { evmAddress, tachiAddress: extTachi } = extAccount;
    const extHref = explorerAddress(network, evmAddress);
    return (
      <div className="relative" ref={box}>
        <button
          className="rounded-md border border-[var(--border)] px-2 py-1 font-mono text-sm"
          title={`${evmAddress} on Tachi ${network}, connected with Taurus Vault`}
          onClick={() => { reset(); setOpen((o) => !o); }}
        >
          {short(evmAddress)} <span className="text-xs text-[var(--muted,#666)]">Taurus Vault</span>
        </button>
        {open && (
          <div className={panel}>
            <div className="flex flex-col gap-2">
              <div>
                <div className={muted}>EVM address</div>
                <div className="flex items-center justify-between gap-2 font-mono text-xs">
                  <span className="truncate">{evmAddress}</span>
                  <button className="underline" onClick={() => copy(evmAddress, 'Address')}>Copy</button>
                </div>
              </div>
              <div>
                <div className={muted}>Tachi address (for sats)</div>
                <div className="flex items-center justify-between gap-2 font-mono text-xs">
                  <span className="truncate">{extTachi}</span>
                  <button className="underline" onClick={() => copy(extTachi, 'Tachi address')}>Copy</button>
                </div>
              </div>
              <p className="rounded-md bg-black/5 p-2 text-xs leading-relaxed">
                Connected with Taurus Vault. Signing from the extension is coming soon, so this page is read-only for now.
              </p>
              <div className="flex flex-wrap gap-2">
                {extHref && (
                  <a className="btn" href={extHref} target="_blank" rel="noopener noreferrer">Explorer</a>
                )}
                <button className="btn" onClick={() => { storeExtensionAccount(null); setOpen(false); }}>Disconnect</button>
              </div>
              {note && <p className="text-xs text-green-700">{note}</p>}
              {error && <p className="text-xs text-red-600">{error}</p>}
            </div>
          </div>
        )}
      </div>
    );
  }

  // ── not connected ──────────────────────────────────────────────────────────
  if (!address) {
    return (
      <div className="relative" ref={box}>
        <button className="btn btn-primary" onClick={() => { reset(); setOpen((o) => !o); }}>
          Connect wallet
        </button>
        {open && (
          <div className={panel}>
              <div className="flex flex-col gap-2">
                <button
                  className={item}
                  disabled={!!busy}
                  onClick={() => run('create', async () => { storeKey(newSecretKeyHex()); setOpen(false); })}
                >
                  <b>Create a new wallet</b>
                  <div className={muted}>A new Tachi signet key, made and kept in this browser.</div>
                </button>
                {local && (
                  <button
                    className={item}
                    disabled={!!busy}
                    onClick={() =>
                      run('demo', async () => {
                        const res = await fetch('/api/dev-wallet', { cache: 'no-store' });
                        const body = (await res.json()) as { secretKeyHex?: string; error?: string };
                        if (!res.ok || !body.secretKeyHex) throw new Error(body.error ?? `HTTP ${res.status}`);
                        storeKey(body.secretKeyHex);
                        setOpen(false);
                      })
                    }
                  >
                    <b>{busy === 'demo' ? 'Loading…' : 'Use the demo wallet'}</b>
                    <div className={muted}>Localhost only. The team&apos;s funded test wallet.</div>
                  </button>
                )}
                {extensionFound ? (
                  <button
                    className={item}
                    disabled={!!busy}
                    onClick={() =>
                      run('extension', async () => {
                        const connect = requireExtensionMethod('connect');
                        const result: unknown = await connect({ appName: 'Parallax' });
                        const account = accountFromConnectResult(result);
                        if (!account) {
                          throw new Error(
                            `Taurus Vault connected, but its reply has no Tachi account. Reply keys: ${describeResultKeys(result)}.`,
                          );
                        }
                        storeExtensionAccount(account);
                        setOpen(false);
                      })
                    }
                  >
                    <b>{busy === 'extension' ? 'Waiting for Taurus Vault…' : 'Connect Taurus Vault'}</b>
                    <div className={muted}>The Tachi browser wallet.</div>
                  </button>
                ) : (
                  <a className={`block ${item}`} href={EXTENSION_STORE_URL} target="_blank" rel="noopener noreferrer">
                    <b>Connect Taurus Vault</b>
                    <div className={muted}>The Taurus Vault extension is not installed. Click to get it, then reload this page.</div>
                  </a>
                )}
                <p className={muted}>Test network only. The key stays in this browser. Use Back up key to save it.</p>
              </div>
            {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
          </div>
        )}
      </div>
    );
  }

  // ── connected ──────────────────────────────────────────────────────────────
  const href = explorerAddress(network, address);
  const noFunds = balance !== null && balance === BigInt(0);

  return (
    <div className="relative" ref={box}>
      <button
        className="rounded-md border border-[var(--border)] px-2 py-1 font-mono text-sm"
        title={`${address} on Tachi ${network}`}
        onClick={() => { reset(); setOpen((o) => !o); }}
      >
        {short(address)}
        {balance !== null ? ` · ${pusd(balance)} pUSD` : ''}
      </button>
      {open && (
        <div className={panel}>
          <div className="flex flex-col gap-2">
            <div>
              <div className={muted}>EVM address</div>
              <div className="flex items-center justify-between gap-2 font-mono text-xs">
                <span className="truncate">{address}</span>
                <button className="underline" onClick={() => copy(address, 'Address')}>Copy</button>
              </div>
            </div>
            {tachiAddress && (
              <div>
                <div className={muted}>Tachi address (for sats)</div>
                <div className="flex items-center justify-between gap-2 font-mono text-xs">
                  <span className="truncate">{tachiAddress}</span>
                  <button className="underline" onClick={() => copy(tachiAddress, 'Tachi address')}>Copy</button>
                </div>
              </div>
            )}

            <div className="rounded-md bg-black/5 p-2 text-xs leading-relaxed">
              <b>To send transactions</b>
              <ol className="ml-4 list-decimal">
                <li>Get signet sats from the <a className="underline" href={FAUCET_URL} target="_blank" rel="noopener noreferrer">Tachi faucet</a>.</li>
                <li>Deposit them on the <Link className="underline" href="/playground">playground</Link> Ledger page.</li>
                <li>Mint test pUSD below.</li>
              </ol>
            </div>

            <button
              className={item}
              disabled={!!busy || !client}
              onClick={() =>
                run('mint', async () => {
                  if (!client) throw new Error('No chain client');
                  await client.mintPusd(address, parsePusd('1000'));
                  refreshBalance();
                  setNote('Minted 1,000 test pUSD.');
                })
              }
            >
              <b>{busy === 'mint' ? 'Minting… (about 10 s)' : 'Mint 1,000 test pUSD'}</b>
              <div className={muted}>{noFunds ? 'Needs signet sats for gas first.' : 'Free test token. Needs sats for gas.'}</div>
            </button>

            <div className="flex flex-wrap gap-2">
              {href && (
                <a className="btn" href={href} target="_blank" rel="noopener noreferrer">Explorer</a>
              )}
              <button
                className="btn"
                onClick={() => {
                  const key = window.localStorage.getItem(KEY_SLOT);
                  if (key) void copy(key, 'Secret key');
                }}
              >
                Back up key
              </button>
              <button className="btn" onClick={() => { storeKey(null); setOpen(false); }}>Disconnect</button>
            </div>
            <p className={muted}>Disconnect deletes the key from this browser. Back it up first if it holds funds.</p>
            {note && <p className="text-xs text-green-700">{note}</p>}
            {error && <p className="text-xs text-red-600">{error}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
