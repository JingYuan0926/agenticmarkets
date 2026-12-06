'use client';

import { useState } from 'react';
import { useParallax } from '@/components/parallax-app/ParallaxProvider';
import { explorerAddress } from '@/lib/parallax/config';
import { PUSD_DECIMALS } from '@/lib/parallax/types';

/** The browser key slot shared by the board, /parallax and /playground. */
const KEY_SLOT = 'tachi.secretKey';

function storeKey(secretKeyHex: string | null) {
  if (secretKeyHex) window.localStorage.setItem(KEY_SLOT, secretKeyHex);
  else window.localStorage.removeItem(KEY_SLOT);
  // Both providers listen for their own same-tab event; the "storage" event only fires in other tabs.
  window.dispatchEvent(new Event('parallax-storage'));
  window.dispatchEvent(new Event('tachi-playground-storage'));
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const pusd = (v: bigint) => (Number(v) / 10 ** PUSD_DECIMALS).toLocaleString('en-US', { maximumFractionDigits: 2 });

/**
 * "Connect wallet" for the Tachi signet demo: loads the local demo wallet (derived from the
 * team's seed) via /api/dev-wallet into the browser key slot. See src/app/api/dev-wallet/route.ts.
 */
export function TachiConnect() {
  const { ready, address, balance, network } = useParallax();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!ready) return <button className="btn" disabled>Wallet…</button>;

  if (!address) {
    return (
      <div className="flex items-center gap-2">
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const res = await fetch('/api/dev-wallet', { cache: 'no-store' });
              const body = (await res.json()) as { secretKeyHex?: string; error?: string };
              if (!res.ok || !body.secretKeyHex) throw new Error(body.error ?? `HTTP ${res.status}`);
              storeKey(body.secretKeyHex);
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Connecting…' : 'Connect wallet'}
        </button>
        {error && <span className="text-xs text-red-600">{error}</span>}
      </div>
    );
  }

  const href = explorerAddress(network, address);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <a
        className="rounded-md border border-[var(--border)] px-2 py-1 font-mono text-sm"
        title={`${address} on Tachi ${network}`}
        href={href ?? undefined}
        target="_blank"
        rel="noopener noreferrer"
      >
        {short(address)}
        {balance !== null ? ` · ${pusd(balance)} pUSD` : ''}
      </a>
      <button className="btn" onClick={() => storeKey(null)}>
        Disconnect
      </button>
    </div>
  );
}
