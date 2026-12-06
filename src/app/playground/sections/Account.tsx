"use client";

import type { AddressResponse, AddressVTXOsResponse, BalanceResponse, MempoolByAddressResponse } from "@tachibtc/tachi-sdk-ts";
import { useEffect, useState, type ReactNode } from "react";
import {
  Badge,
  Button,
  Card,
  CopyButton,
  ErrorBox,
  ExternalLink,
  JsonView,
  KeyValue,
  Label,
  Notice,
  SectionHeader,
  inputClass,
} from "../_components/ui";
import { errorMessage, formatSats, shortHex } from "../_lib/format";
import { generateSecretKeyHex, keyFromSecret, type PlaygroundKey } from "../_lib/keys";
import { explorerAddressUrl, explorerTxUrl, explorerVtxoUrl } from "../_lib/networks";
import { callServer, usePlayground } from "../_lib/store";

type Settled<T> = { ok: true; value: T } | { ok: false; error: string };

function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  return p.then(
    (value) => ({ ok: true, value }),
    (e: unknown) => ({ ok: false, error: errorMessage(e) }),
  );
}

/** /tachi_balance returns more than the SDK type declares; these are read when present. */
type BalanceDetail = BalanceResponse & {
  available_sat?: number;
  locked_sat?: number;
  pending_in_sat?: number;
  pending_out_sat?: number;
  height?: number;
};

interface Summary {
  address: Settled<AddressResponse>;
  balance: Settled<BalanceDetail>;
  nonce: Settled<Record<string, unknown>>;
  evmNonce: Settled<bigint>;
  mempool: Settled<MempoolByAddressResponse>;
}

export default function AccountSection() {
  const { key, network } = usePlayground();
  return (
    <div>
      <SectionHeader
        title="Account & Faucet"
        description={
          <>
            One BIP-340 key is your whole Tachi identity: its x-only pubkey owns VTXOs on the Tachi ledger, its taproot address
            receives faucet funds, and the EVM address derived from it is <code className="text-zinc-200">msg.sender</code> for
            every contract call it signs. Generate one, fund it, then use it in the other tabs.
          </>
        }
      />
      <div className="grid gap-4 xl:grid-cols-2">
        <GettingStarted />
        <KeyCard />
        <FaucetCard />
        <CredentialsCard />
      </div>
      <div className="mt-10">
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-orange-400">Live account overview</h3>
        {key ? (
          <AccountOverview key={`${network.rpcUrl}|${key.address}`} account={key} />
        ) : (
          <Card>
            <p className="text-sm text-zinc-400">Generate or import a key above to see its balance, nonces, VTXOs and mempool.</p>
          </Card>
        )}
      </div>
    </div>
  );
}

// ── getting started ──────────────────────────────────────────────────────────

function GettingStarted() {
  const { key, network, client } = usePlayground();
  const [funded, setFunded] = useState<{ address: string; value: boolean } | null>(null);

  // Re-checked periodically so step 2 ticks itself once the faucet payment
  // lands. Every section stays mounted, so skip while the page is hidden and
  // stop once funded.
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const check = () => {
      if (document.hidden) return;
      client.getBalance(key.address).then(
        (b) => {
          if (cancelled) return;
          setFunded({ address: key.address, value: b.balance_sat > 0 });
          if (b.balance_sat > 0) clearInterval(timer);
        },
        () => undefined,
      );
    };
    const timer = setInterval(check, 15_000);
    check();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [client, key]);

  const isFunded = key && funded?.address === key.address ? funded.value : false;
  const steps: { done: boolean; label: ReactNode }[] = [
    { done: !!key, label: "Generate (or import) a testnet key below." },
    {
      done: isFunded,
      label: network.faucetUrl ? (
        <>
          Fund its tb1p address from the <ExternalLink href={network.faucetUrl}>faucet</ExternalLink>, then refresh the overview.
        </>
      ) : (
        "Fund its address (this network has no public faucet)."
      ),
    },
    {
      done: false,
      label: (
        <>
          Deploy and call a contract on SatVM in{" "}
          <a className="text-orange-400 hover:underline" href="#evm">
            SatVM / EVM
          </a>
          .
        </>
      ),
    },
    {
      done: false,
      label: (
        <>
          Connect an agent through the Tachi{" "}
          <a className="text-orange-400 hover:underline" href="#mcp">
            MCP server
          </a>
          .
        </>
      ),
    },
  ];

  return (
    <Card className="flex flex-col gap-3">
      <span className="text-sm font-semibold text-zinc-50">Getting started</span>
      <ol className="flex flex-col gap-2 text-sm text-zinc-300">
        {steps.map((s, i) => (
          <li key={i} className="flex items-start gap-3">
            <span
              className={`grid size-5 shrink-0 place-items-center rounded-full font-mono text-[11px] ${
                s.done ? "bg-emerald-500/20 text-emerald-300" : "bg-zinc-800 text-zinc-400"
              }`}
            >
              {s.done ? "✓" : i + 1}
            </span>
            <span className="leading-5">{s.label}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

// ── key management ───────────────────────────────────────────────────────────

function KeyCard() {
  const { key, keyError, network, setSecretKey } = usePlayground();
  const [revealed, setRevealed] = useState(false);
  const [importHex, setImportHex] = useState("");
  const [importError, setImportError] = useState<string | null>(null);

  function replaceKey(secretKeyHex: string) {
    if (key && !window.confirm("Replace the current key? Its secret is gone for good unless you copied it.")) return false;
    setSecretKey(secretKeyHex);
    setRevealed(false);
    return true;
  }

  function importKey() {
    try {
      const imported = keyFromSecret(importHex.trim(), network.hrp);
      if (replaceKey(imported.secretKeyHex)) {
        setImportHex("");
        setImportError(null);
      }
    } catch (e) {
      setImportError(errorMessage(e));
    }
  }

  function clearKey() {
    if (window.confirm("Remove the key from this browser? Copy the secret first if the account holds anything.")) {
      setSecretKey(null);
      setRevealed(false);
    }
  }

  const explorerLink = (value: string) => {
    const url = explorerAddressUrl(network, value);
    return url ? <ExternalLink href={url}>explorer</ExternalLink> : null;
  };
  const valueRow = (value: string, link = true) => (
    <span className="flex flex-wrap items-center gap-x-2">
      <span className="break-all">{value}</span>
      <CopyButton text={value} />
      {link ? explorerLink(value) : null}
    </span>
  );

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold text-zinc-50">Playground key</span>
        <div className="flex gap-2">
          <Button onClick={() => replaceKey(generateSecretKeyHex())} variant={key ? "secondary" : "primary"}>
            {key ? "Generate new" : "Generate key"}
          </Button>
          {key ? (
            <Button variant="ghost" onClick={clearKey}>
              Clear
            </Button>
          ) : null}
        </div>
      </div>
      <Notice tone="warn">
        Testnet only. The secret is stored unencrypted in this browser&apos;s localStorage and signs ledger and EVM
        transactions in this playground. Never paste a key that holds real BTC.
      </Notice>
      {keyError ? <ErrorBox message={`Stored key is invalid: ${keyError}`} /> : null}
      {key ? (
        <KeyValue
          rows={[
            ["Taproot address", valueRow(key.address)],
            ["x-only pubkey", valueRow(key.pubKeyHex, false)],
            ["EVM address", valueRow(key.evmAddress)],
            [
              "Secret key",
              <span key="secret" className="flex flex-wrap items-center gap-x-2">
                <span className="break-all">{revealed ? key.secretKeyHex : "•".repeat(32)}</span>
                <button
                  type="button"
                  className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  onClick={() => setRevealed((r) => !r)}
                >
                  {revealed ? "Hide" : "Reveal"}
                </button>
                <CopyButton text={key.secretKeyHex} />
              </span>,
            ],
          ]}
        />
      ) : null}
      <label className="block">
        <Label hint="32-byte hex">Import a secret key</Label>
        <div className="flex gap-2">
          <input
            className={inputClass}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="64 hex characters"
            value={importHex}
            onChange={(e) => setImportHex(e.target.value)}
          />
          <Button variant="secondary" onClick={importKey} disabled={!importHex.trim()}>
            Import
          </Button>
        </div>
      </label>
      {importError ? <ErrorBox message={importError} /> : null}
    </Card>
  );
}

// ── faucet ───────────────────────────────────────────────────────────────────

function FaucetCard() {
  const { key, network } = usePlayground();
  const [copiedAddress, setCopiedAddress] = useState<string | null>(null);

  return (
    <Card className="flex flex-col gap-3">
      <span className="text-sm font-semibold text-zinc-50">Faucet</span>
      {network.faucetUrl ? (
        <>
          <ol className="list-decimal space-y-1 pl-5 text-sm leading-6 text-zinc-300">
            <li>Open the faucet (your taproot address is copied to the clipboard).</li>
            <li>Paste the tb1p address and pass the Cloudflare check.</li>
            <li>Wait for the next Tachi block, then refresh the overview below.</li>
          </ol>
          <p className="text-xs leading-5 text-zinc-500">
            The faucet credits a VTXO on the Tachi ledger. That sats balance pays ledger fees and SatVM gas. It is
            Cloudflare-protected and has no API, so it opens in a new tab.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {key ? (
              <a
                href={network.faucetUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  // Copy before the new tab takes focus; clipboard writes need a focused document.
                  navigator.clipboard.writeText(key.address).then(
                    () => setCopiedAddress(key.address),
                    () => setCopiedAddress(null),
                  );
                }}
                className="inline-flex items-center rounded-md bg-orange-500 px-3 py-1.5 text-sm font-medium text-zinc-950 hover:bg-orange-400"
              >
                Copy address &amp; open faucet ↗
              </a>
            ) : (
              <ExternalLink href={network.faucetUrl}>Open faucet</ExternalLink>
            )}
            {copiedAddress && copiedAddress === key?.address ? (
              <Badge tone="green">copied {shortHex(copiedAddress, 10, 6)}</Badge>
            ) : null}
          </div>
          {!key ? <span className="text-xs text-zinc-500">Generate a key first so there is an address to fund.</span> : null}
        </>
      ) : (
        <p className="text-sm text-zinc-400">
          {network.label} has no public faucet. Fund the address from your own node (e.g. a regtest miner), then refresh.
        </p>
      )}
    </Card>
  );
}

// ── credentials ──────────────────────────────────────────────────────────────

/** The fields of taurus-vault-core's listVaults result the key test reads. */
interface ServerVaultList {
  total: number;
  vaults: { csvDelay?: number; quorumKeyset?: string[] }[];
}

/**
 * Signet's CORS policy does not allow the X-Api-Key header, so a browser
 * TachiClient.listVaults with an API key never reaches the daemon. The test
 * therefore runs taurus-vault-core's listVaults in this app's /api/vault route,
 * which only forwards to the official Tachi RPC hosts (or localhost).
 */
function CredentialsCard() {
  const { apiKey, setApiKey, key, network, track } = usePlayground();
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<Settled<ServerVaultList> | null>(null);

  async function testKey() {
    if (!key || !apiKey) return;
    setBusy(true);
    // The route wants a compressed key; the daemon merges vaults across both parity prefixes.
    const user = `02${key.pubKeyHex}`;
    const logged = { user, rpcUrl: network.rpcUrl, apiKey: "(hidden)" };
    setTest(
      await settle(
        track("vault", "listVaults (/api/vault)", logged, () =>
          callServer<ServerVaultList>("/api/vault", "listVaults", { user, rpcUrl: network.rpcUrl, apiKey }),
        ),
      ),
    );
    setBusy(false);
  }

  const firstVault = test?.ok ? test.value.vaults[0] : undefined;
  const unlocked = firstVault ? firstVault.csvDelay !== undefined || firstVault.quorumKeyset !== undefined : null;

  return (
    <Card className="flex flex-col gap-3">
      <span className="text-sm font-semibold text-zinc-50">Credentials</span>
      <label className="block">
        <Label hint={apiKey ? "saved" : "optional"}>Daemon API key</Label>
        <div className="flex gap-2">
          <input
            className={inputClass}
            type={shown ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            placeholder="X-Api-Key value"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <Button variant="ghost" onClick={() => setShown((s) => !s)}>
            {shown ? "Hide" : "Show"}
          </Button>
          <Button variant="secondary" onClick={testKey} busy={busy} disabled={!key || !apiKey}>
            Test
          </Button>
        </div>
      </label>
      <p className="text-xs leading-5 text-zinc-500">
        Unlocks the vault reconstruction parameters (csv_delay, threshold, quorum_keyset, user_key) that{" "}
        <code>listVaults</code> otherwise redacts. It is stored in this browser&apos;s localStorage and sent as{" "}
        <code>X-Api-Key</code> to the daemon RPC (<span className="font-mono">{network.rpcUrl}</span>). Signet&apos;s CORS
        policy blocks that header in browsers, so keyed calls (including Test) go through this app&apos;s server routes,
        which forward it only to the official Tachi RPC. The public signet RPC works without one. The MCP bearer token is set
        in the MCP tab.
      </p>
      {test ? (
        test.ok ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <Badge tone="green">listVaults ok (via /api/vault)</Badge>
            {firstVault ? (
              <Badge tone={unlocked ? "green" : "yellow"}>
                {unlocked ? "reconstruction params returned" : "params redacted (key missing or not recognised)"}
              </Badge>
            ) : (
              <span>
                This key owns no vaults ({test.value.total}), so the response cannot show whether the API key is accepted.
              </span>
            )}
          </div>
        ) : (
          <ErrorBox message={test.error} />
        )
      ) : null}
    </Card>
  );
}

// ── live overview ────────────────────────────────────────────────────────────

/** getAddressVtxos is unpaginated; a busy account with spent VTXOs can return thousands. */
const MAX_VTXO_ROWS = 200;

function AccountOverview({ account }: { account: PlaygroundKey }) {
  const { client, network, track } = usePlayground();
  const [refreshTick, setRefreshTick] = useState(0);
  const [includeSpent, setIncludeSpent] = useState(false);
  // Results remember which request they answer, so "loading" needs no extra state.
  const [summary, setSummary] = useState<{ tick: number; data: Summary } | null>(null);
  const [vtxos, setVtxos] = useState<{ query: string; data: Settled<AddressVTXOsResponse> } | null>(null);
  const vtxoQuery = `${refreshTick}|${includeSpent}`;

  useEffect(() => {
    let cancelled = false;
    const address = account.address;
    Promise.all([
      settle(track("rpc", "getAddress", { address }, () => client.getAddress(address))),
      settle(track("rpc", "getBalance", { address }, () => client.getBalance(address) as Promise<BalanceDetail>)),
      settle(track("rpc", "getNonce", { address }, () => client.getNonce(address))),
      settle(track("rpc", "getEvmNonce", { pubKey: account.pubKeyHex }, () => client.getEvmNonce(account.pubKeyHex))),
      settle(track("rpc", "getMempoolByAddress", { address }, () => client.getMempoolByAddress(address))),
    ]).then(([addressInfo, balance, nonce, evmNonce, mempool]) => {
      if (!cancelled) setSummary({ tick: refreshTick, data: { address: addressInfo, balance, nonce, evmNonce, mempool } });
    });
    return () => {
      cancelled = true;
    };
  }, [client, track, account, refreshTick]);

  useEffect(() => {
    let cancelled = false;
    const address = account.address;
    settle(track("rpc", "getAddressVtxos", { address, includeSpent }, () => client.getAddressVtxos(address, includeSpent))).then(
      (data) => !cancelled && setVtxos({ query: vtxoQuery, data }),
    );
    return () => {
      cancelled = true;
    };
  }, [client, track, account, includeSpent, vtxoQuery]);

  const loading = summary?.tick !== refreshTick || vtxos?.query !== vtxoQuery;
  const data = summary?.data;
  const balance = data?.balance.ok ? data.balance.value : null;
  const vtxoList = vtxos?.data.ok ? vtxos.data.value.vtxos : null;
  const isEmpty = balance?.balance_sat === 0 && vtxoList?.length === 0 && !includeSpent;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={() => setRefreshTick((t) => t + 1)} busy={loading}>
          Refresh
        </Button>
        <span className="font-mono text-xs text-zinc-500">{account.address}</span>
      </div>

      {isEmpty ? (
        <Notice>
          This account is empty: no balance and no VTXOs yet. Fund it from the faucet above, wait for the next block, then press
          Refresh.
        </Notice>
      ) : null}

      {data ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <BalanceCard data={data} />
          <MempoolCard mempool={data.mempool} />
        </div>
      ) : null}

      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <code className="font-mono text-sm font-semibold text-zinc-50">getAddressVtxos</code>
            <div className="font-mono text-[11px] text-zinc-500">GET /tachi_addressVtxos</div>
          </div>
          <label className="flex items-center gap-2 text-xs text-zinc-300">
            <input
              type="checkbox"
              className="size-4 accent-orange-500"
              checked={includeSpent}
              onChange={(e) => setIncludeSpent(e.target.checked)}
            />
            include spent
          </label>
        </div>
        {vtxos === null ? (
          <span className="text-xs text-zinc-500">loading…</span>
        ) : !vtxos.data.ok ? (
          <ErrorBox message={vtxos.data.error} />
        ) : vtxos.data.value.vtxos.length === 0 ? (
          <p className="text-sm text-zinc-500">No {includeSpent ? "" : "unspent "}VTXOs for this key.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead className="text-zinc-500">
                <tr className="border-b border-zinc-800">
                  <th className="py-1.5 pr-3 font-medium">id</th>
                  <th className="py-1.5 pr-3 text-right font-medium">amount</th>
                  <th className="py-1.5 pr-3 text-right font-medium">height</th>
                  <th className="py-1.5 pr-3 font-medium">lock</th>
                  <th className="py-1.5 font-medium">state</th>
                </tr>
              </thead>
              <tbody className="text-zinc-300">
                {vtxos.data.value.vtxos.slice(0, MAX_VTXO_ROWS).map((v) => {
                  const vtxoUrl = explorerVtxoUrl(network, v.id);
                  const vaultUrl = v.vault_address ? explorerAddressUrl(network, v.vault_address) : null;
                  return (
                    <tr key={v.id} className="border-b border-zinc-900">
                      <td className="py-1.5 pr-3">
                        {vtxoUrl ? (
                          <a className="text-orange-400 hover:underline" href={vtxoUrl} target="_blank" rel="noopener noreferrer">
                            {shortHex(v.id, 10, 8)}
                          </a>
                        ) : (
                          shortHex(v.id, 10, 8)
                        )}
                        <CopyButton text={v.id} />
                      </td>
                      <td className="py-1.5 pr-3 text-right">{formatSats(v.amount)}</td>
                      <td className="py-1.5 pr-3 text-right">{v.height.toLocaleString("en-US")}</td>
                      <td className="py-1.5 pr-3">
                        {v.locked ? (
                          <span className="flex items-center gap-1.5">
                            <Badge tone="yellow">locked</Badge>
                            {v.vault_address ? (
                              vaultUrl ? (
                                <a className="text-orange-400 hover:underline" href={vaultUrl} target="_blank" rel="noopener noreferrer">
                                  {shortHex(v.vault_address, 10, 6)}
                                </a>
                              ) : (
                                shortHex(v.vault_address, 10, 6)
                              )
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-zinc-600">free</span>
                        )}
                      </td>
                      <td className="py-1.5">{v.spent ? <Badge>spent</Badge> : <Badge tone="green">unspent</Badge>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="mt-2 text-[11px] text-zinc-500">
              {vtxos.data.value.count} VTXO{vtxos.data.value.count === 1 ? "" : "s"}
              {vtxos.data.value.vtxos.length > MAX_VTXO_ROWS ? ` (table shows the first ${MAX_VTXO_ROWS}; all are in Raw responses)` : ""} ·
              unspent total {formatSats(vtxos.data.value.vtxos.filter((v) => !v.spent).reduce((sum, v) => sum + v.amount, 0))}
            </div>
          </div>
        )}
      </Card>

      {data ? (
        <details className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
          <summary className="cursor-pointer text-xs font-medium text-zinc-400">Raw responses</summary>
          <div className="mt-3">
            <JsonView value={{ ...data, getAddressVtxos: vtxos?.data }} />
          </div>
        </details>
      ) : null}
    </div>
  );
}

function settledValue<T>(s: Settled<T>, render: (v: T) => ReactNode): ReactNode {
  return s.ok ? render(s.value) : <span className="text-red-300">{s.error}</span>;
}

function BalanceCard({ data }: { data: Summary }) {
  const optionalSats = (v: number | undefined) => (v === undefined ? "n/a" : formatSats(v));
  return (
    <Card className="flex flex-col gap-3">
      <div>
        <code className="font-mono text-sm font-semibold text-zinc-50">getAddress · getBalance · getNonce · getEvmNonce</code>
        <div className="font-mono text-[11px] text-zinc-500">GET /tachi_address, /tachi_balance, /tachi_nonce</div>
      </div>
      <KeyValue
        rows={[
          ["Balance", settledValue(data.balance, (b) => <span className="text-base text-zinc-50">{formatSats(b.balance_sat)}</span>)],
          ["Available", settledValue(data.balance, (b) => optionalSats(b.available_sat))],
          ["Locked in vaults", settledValue(data.balance, (b) => optionalSats(b.locked_sat))],
          [
            "Pending (mempool)",
            settledValue(data.balance, (b) => `+${optionalSats(b.pending_in_sat)} / −${optionalSats(b.pending_out_sat)}`),
          ],
          ["VTXO count", settledValue(data.address, (a) => a.vtxo_count)],
          [
            "Ledger nonce",
            settledValue(data.nonce, (n) => (
              <>
                {String(n.nonce)} <span className="text-zinc-500">(next_nonce {String(n.next_nonce)})</span>
              </>
            )),
          ],
          [
            "EVM nonce",
            settledValue(data.evmNonce, (n) => (
              <>
                {n.toString()} <span className="text-zinc-500">(nonce the next EVM tx must use)</span>
              </>
            )),
          ],
          ["As of height", settledValue(data.balance, (b) => (b.height === undefined ? "n/a" : b.height.toLocaleString("en-US")))],
        ]}
      />
    </Card>
  );
}

function MempoolCard({ mempool }: { mempool: Settled<MempoolByAddressResponse> }) {
  const { network } = usePlayground();
  return (
    <Card className="flex flex-col gap-3">
      <div>
        <code className="font-mono text-sm font-semibold text-zinc-50">getMempoolByAddress</code>
        <div className="font-mono text-[11px] text-zinc-500">GET /tachi_mempoolByAddress</div>
      </div>
      {!mempool.ok ? (
        <ErrorBox message={mempool.error} />
      ) : mempool.value.transactions.length === 0 ? (
        <p className="text-sm text-zinc-500">No pending transactions for this key.</p>
      ) : (
        <ul className="flex flex-col gap-1.5 font-mono text-xs">
          {/* /tachi_mempoolByAddress also returns `truncated`, which the SDK type omits. */}
          {(mempool.value as MempoolByAddressResponse & { truncated?: boolean }).truncated ? (
            <li className="text-yellow-200">The daemon truncated this list; more transactions are pending.</li>
          ) : null}
          {mempool.value.transactions.map((tx) => {
            const url = explorerTxUrl(network, tx.tx_hash);
            return (
              <li key={tx.tx_hash} className="flex flex-wrap items-center gap-2">
                <Badge tone="blue">{tx.type}</Badge>
                {tx.direction ? <Badge>{tx.direction}</Badge> : null}
                {url ? <ExternalLink href={url}>{shortHex(tx.tx_hash, 10, 8)}</ExternalLink> : shortHex(tx.tx_hash, 10, 8)}
                <span className="text-zinc-500">fee {formatSats(tx.fee)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
