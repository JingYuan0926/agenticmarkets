"use client";

import Link from "next/link";
import { explorerAddress, isParallaxNetwork } from "@/lib/parallax/config";
import { formatPusd, parsePusd, shortHex } from "./format";
import { useParallax } from "./ParallaxProvider";
import { TxSteps, useTxFlow } from "./TxFlow";
import { Badge, Button, CopyButton, ErrorBox, ExternalLink, inputClass, Notice } from "./ui";

/**
 * Anvil's first default dev account. It is published in Foundry's docs and only
 * holds test ETH on a local anvil node; used so local demos have gas.
 */
const ANVIL_DEV_KEY_0 = "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export function ParallaxHeader() {
  return (
    <header className="sticky top-0 z-20 border-b border-zinc-800 bg-zinc-950/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 md:px-8">
        <Link href="/" className="flex items-center gap-2">
          <span className="grid size-7 place-items-center rounded bg-orange-500 font-mono text-sm font-bold text-zinc-950">∥</span>
          <span className="text-sm font-semibold tracking-tight">Parallax</span>
        </Link>
        <nav className="flex flex-wrap items-center gap-1 text-sm">
          <NavLink href="/parallax">Questions</NavLink>
          <NavLink href="/parallax/new">Ask a question</NavLink>
          <NavLink href="/parallax/agents">Agents</NavLink>
          <NavLink href="/playground">Playground</NavLink>
        </nav>
      </div>
    </header>
  );
}

function NavLink({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} className="rounded-md px-2.5 py-1 text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-100">
      {children}
    </Link>
  );
}

/** Network switch, key, pUSD balance and the test-token faucet. */
export function AccountBar() {
  const { ready, network, setNetwork, deployment, signer, keyError, keySource, setLocalKey, client, clientError, address, balance, refreshBalance } =
    useParallax();
  const mint = useTxFlow();
  const explorer = address ? explorerAddress(network, address) : null;

  const onMint = async () => {
    if (!client || !address) return;
    const ok = await mint.run([{ label: "Mint 1,000 test pUSD", run: async () => ({ tx: await client.mintPusd(address, parsePusd("1000")) }) }]);
    if (ok) refreshBalance();
  };

  return (
    <div className="border-b border-zinc-900 bg-zinc-950">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-2.5 text-sm md:px-8">
        <select
          aria-label="Network"
          className={`${inputClass} w-auto py-1 text-xs`}
          value={network}
          onChange={(e) => isParallaxNetwork(e.target.value) && setNetwork(e.target.value)}
        >
          <option value="signet">Tachi Signet</option>
          <option value="local">Local anvil</option>
        </select>
        {deployment ? <Badge tone="green">deployed</Badge> : <Badge tone="yellow">not deployed</Badge>}

        <div className="ml-auto flex flex-wrap items-center gap-3">
          {!ready ? (
            <span className="text-xs text-zinc-600">Loading your key…</span>
          ) : signer && address ? (
            <>
              <span className="flex items-center gap-1 font-mono text-xs text-zinc-300">
                {explorer ? <ExternalLink href={explorer}>{shortHex(address)}</ExternalLink> : shortHex(address)}
                <CopyButton text={address} />
              </span>
              <span className="font-mono text-xs text-zinc-200">{balance === null ? "… pUSD" : formatPusd(balance)}</span>
              <Button onClick={onMint} busy={mint.running} disabled={!client} className="py-1 text-xs">
                Mint 1,000 test pUSD
              </Button>
            </>
          ) : (
            <span className="text-xs text-zinc-400">
              Create or import a key in the{" "}
              <Link href="/playground" className="text-orange-400 hover:underline">
                Playground (/playground)
              </Link>
            </span>
          )}
          {network === "local" ? (
            keySource === "local-override" ? (
              <Button variant="ghost" className="py-1 text-xs" onClick={() => setLocalKey(null)}>
                Use playground key
              </Button>
            ) : (
              <Button variant="ghost" className="py-1 text-xs" onClick={() => setLocalKey(ANVIL_DEV_KEY_0)}>
                Use anvil dev account #0
              </Button>
            )
          ) : null}
        </div>
      </div>
      {keyError || clientError || !deployment || mint.steps.length > 0 ? (
        <div className="mx-auto max-w-6xl space-y-2 px-4 pb-3 md:px-8">
          {!deployment ? (
            <Notice tone="warn">
              Parallax is not deployed on {network === "signet" ? "Tachi Signet" : "local anvil"} yet (no src/lib/parallax/deployments/{network}.json).
              Deploy with <code className="font-mono">npm run parallax:deploy</code>
              {network === "signet" ? " once the deployer key holds signet funds, or switch to Local anvil." : " against a running anvil."}
            </Notice>
          ) : null}
          {keyError ? <ErrorBox message={keyError} /> : null}
          {clientError ? <ErrorBox message={`Could not connect: ${clientError}`} /> : null}
          {mint.steps.length > 0 ? (
            <div className="flex items-start gap-2">
              <div className="flex-1">
                <TxSteps steps={mint.steps} />
              </div>
              {!mint.running ? (
                <Button variant="ghost" className="text-xs" onClick={mint.reset}>
                  Dismiss
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {signer && network === "signet" && deployment ? (
        <div className="mx-auto max-w-6xl px-4 pb-2 text-[11px] text-zinc-600 md:px-8">
          Every Tachi transaction pays gas from your key&apos;s signet sats: fund it in Playground › Account &amp; Faucet.
        </div>
      ) : null}
    </div>
  );
}
