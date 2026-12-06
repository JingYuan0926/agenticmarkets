"use client";

import { Fragment, useState } from "react";
import { MethodList, type FieldSpec, type FieldValues, type MethodSpec } from "../_components/MethodRunner";
import {
  Button,
  Card,
  CopyButton,
  ErrorBox,
  ExternalLink,
  Group,
  KeyValue,
  Label,
  Notice,
  SectionHeader,
  inputClass,
} from "../_components/ui";
import { errorMessage, toJsonSafe } from "../_lib/format";
import { explorerAddressUrl, explorerVtxoUrl } from "../_lib/networks";
import { callServer, usePlayground, type PlaygroundContext } from "../_lib/store";

const ROUTE = "/api/vault";
const VAULT_APP_URL = "https://vault.tachibtc.com";
const EXTENSION_URL = "https://chromewebstore.google.com/detail/taurus-vault/jelaccmjgipfegedpbdlgmmhikjhmnlo";
/** Public BIP-39 test vector. Anyone can spend from it; it has vaults registered on signet. */
const TEST_VECTOR_MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
/** Placeholder outpoint so build → verify → sign → finalize can be walked without funds. */
const DUMMY_TXID = "11".repeat(32);

/**
 * Call /api/vault. `secrets` (mnemonic, secret key, API key) are merged into
 * the request but kept out of `values`, which is what the call log records.
 */
function vaultCall(action: string, ctx: PlaygroundContext, values: FieldValues = {}, secrets: Record<string, string> = {}) {
  const base = {
    rpcUrl: ctx.network.rpcUrl,
    network: ctx.network.walletChain,
    walletChain: ctx.network.walletChain,
    ...(ctx.apiKey ? { apiKey: ctx.apiKey } : {}),
  };
  return callServer(ROUTE, action, toJsonSafe({ ...base, ...values, ...secrets }));
}

function requireSecretKey(ctx: PlaygroundContext): Record<string, string> {
  if (!ctx.key) throw new Error("No playground key. Create one in Account & Faucet first.");
  return { secretKey: ctx.key.secretKeyHex };
}

/** BIP-340 keys always lift to the even-Y point, so the compressed form is 02‖x. */
function compressedOf(xOnlyHex: string): string {
  return `02${xOnlyHex}`;
}

// ── result types (wire JSON from /api/vault: bytes as hex, bigint as string) ──

interface QuorumWire {
  nodePubkeys: string[];
  threshold: number;
  source: string;
}

interface VaultWire {
  p2tr: {
    address: string;
    output: string;
    internalKey: string;
    network: string;
    cooperativeLeaf: { script: string; threshold: number; totalNodes: number };
    exitLeaf: { script: string; csvBlocks: number };
  };
  userKey: { compressedHex?: string; xOnly: string };
}

function field<T>(result: unknown, key: string): T | undefined {
  return result && typeof result === "object" && key in result ? ((result as Record<string, unknown>)[key] as T) : undefined;
}

function addressLinks(address: string | undefined, ctx: PlaygroundContext) {
  const href = address ? explorerAddressUrl(ctx.network, address) : null;
  return href ? [{ label: "explorer", href }] : [];
}

/** Shows a PSBT / raw tx from a result with a one-click copy for the next step. */
function CopyField({ label, value }: { label: string; value: unknown }) {
  if (typeof value !== "string") return null;
  return (
    <div className="flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1">
      <span className="shrink-0 text-[11px] text-zinc-500">{label}</span>
      <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-300">{value}</code>
      <CopyButton text={value} />
    </div>
  );
}

const psbtResult = (result: unknown) => <CopyField label="psbt (base64)" value={field<string>(result, "psbtBase64")} />;
const txHexResult = (result: unknown) => (
  <>
    <CopyField label="raw tx hex" value={field<string>(result, "txHex")} />
    <span className="text-[11px] text-zinc-500">Broadcast with sendrawtransaction to Bitcoin signet (not to the Tachi ledger).</span>
  </>
);

// ── section ──────────────────────────────────────────────────────────────────

export default function VaultSection() {
  const ctx = usePlayground();
  const [mnemonic, setMnemonic] = useState("");
  const userKey = ctx.key ? compressedOf(ctx.key.pubKeyHex) : "";
  const address = ctx.key?.address ?? "";
  const s = buildSpecs({ userKey, address, xOnly: ctx.key?.pubKeyHex ?? "", mnemonic });
  // Remount key-derived state when the key or network changes, so no card shows
  // defaults or a preview built for the previous key/network.
  const remountKey = `${ctx.network.rpcUrl}|${userKey}|${address}`;

  return (
    <div>
      <SectionHeader
        title="Taurus Vault"
        description={
          <>
            Self-custodial Bitcoin vaults behind Tachi, from <code>@tachibtc/taurus-vault-core</code> and{" "}
            <code>@tachibtc/taurus-wallet-aggregator</code>. Both libraries need Node (Buffer/crypto), so every card here calls
            this app’s <code>/api/vault</code> route, which calls the library function of the same name.
          </>
        }
      />

      <VaultModel />

      <Group
        title="Preview my vault"
        description="Derive the vault address your playground key would own, from the live signet quorum. Nothing is sent on-chain."
      >
        <VaultPreview key={remountKey} />
      </Group>

      <Fragment key={remountKey}>
        <Group title="Daemon identity & quorum" description="Chain-id preflight and the genesis validator set every vault script commits to.">
          <MethodList specs={s.daemon} source="vault" />
        </Group>
        <Group title="Ledger queries" description="Read-only /tachi_* REST queries. Amounts are sats.">
          <MethodList specs={s.queries} source="vault" />
        </Group>
        <Group title="Scripts & addresses" description="Tapscript leaves, the two-leaf P2TR, the to_local commitment and pubkey helpers. Pure functions unless the quorum is fetched live.">
          <MethodList specs={s.scripts} source="vault" />
        </Group>
        <Group title="Payloads & identifiers" description="The byte formats the daemon commits to: TxVaultOpen / TxVaultClose payloads, VaultID, lock consent.">
          <MethodList specs={s.payloads} source="vault" />
        </Group>
        <Group title="State hints & cosign gossip" description="Obfuscated commitment state numbers (nSequence/nLockTime) and the tachi/vault/v1 partial-signature message.">
          <MethodList specs={s.gossip} source="vault" />
        </Group>
        <Group
          title="Unilateral exit (escape hatch)"
          description="Spend the exit leaf alone after the CSV delay: build → verify → sign → finalize, then broadcast the raw tx to Bitcoin signet. Needs no daemon and no quorum."
        >
          <PsbtNotice />
          <MethodList specs={s.exit} source="vault" />
        </Group>
        <Group
          title="Cooperative VTXO transfer"
          description="Spend through the cooperative leaf: you sign, the quorum adds 5-of-7 partials via /tachi_signTransfer, then finalize."
        >
          <MethodList specs={s.transfer} source="vault" />
        </Group>
        <Group
          title="Cooperative refund → to_local"
          description="Withdraw into the to_local commitment (penalty branch = quorum threshold, self-exit branch = you after the CSV). Co-signed via /tachi_signTransaction."
        >
          <MethodList specs={s.refund} source="vault" />
        </Group>
        <Group title="Claim to_local (self-exit)" description="After a refund confirms, sweep the to_local output through its CSV-gated OP_ELSE branch. User only.">
          <MethodList specs={s.toLocal} source="vault" />
        </Group>
        <Group
          title="Register, discover & recover"
          description="Put a funded vault on the ledger (TxVaultOpen), find vaults from the daemon alone, and rebuild vaults from a mnemonic."
        >
          <MnemonicCard mnemonic={mnemonic} setMnemonic={setMnemonic} />
          <MethodList specs={s.lifecycle} source="vault" />
        </Group>
        <Group title="Wallet aggregator" description="BIP-39/84 keys, coin selection, BIP-322, address/network registry and the hosted signet node.">
          <MethodList specs={s.wallet} source="wallet" />
        </Group>
      </Fragment>
    </div>
  );
}

function VaultModel() {
  return (
    <Card className="mb-8 grid gap-4 text-sm leading-6 text-zinc-300 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div>
        <p>
          A Taurus vault is a Bitcoin taproot output whose internal key is the BIP-341 <strong>NUMS point</strong>{" "}
          <code>H = lift_x(SHA256(G))</code>: nobody knows its private key, so the key path is unusable and every spend must
          reveal one of two script leaves.
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            <strong>Cooperative leaf</strong> — you <em>and</em> M-of-N of the Tachi validator quorum (5-of-7 today), no
            timelock. Used for fast co-signed transfers and refunds while validators are online.
          </li>
          <li>
            <strong>Exit leaf</strong> — you alone, after a relative timelock (CSV, default 1008 blocks ≈ 1 week). Your
            guarantee that funds can always leave, even if every validator disappears.
          </li>
        </ul>
        <p className="mt-2 text-zinc-400">
          Fund the address on L1, register it on the Tachi ledger with a TxVaultOpen, and the locked BTC becomes VTXOs you can
          move on Tachi (and use from SatVM contracts) without a bridge or wrapped token.
        </p>
      </div>
      <pre className="overflow-auto rounded-md border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] leading-5 text-zinc-400">
        {`P2TR(internal = NUMS)
├─ cooperative leaf
│   <user> CHECKSIGVERIFY
│   <node1> CHECKSIG
│   <node2..N> CHECKSIGADD
│   <M> NUMEQUAL
└─ exit leaf
    <csv> CHECKSEQUENCEVERIFY DROP
    <user> CHECKSIG`}
      </pre>
    </Card>
  );
}

function PsbtNotice() {
  return (
    <div className="xl:col-span-2">
      <Notice>
        The PSBT cards rebuild the vault from <code>userPubkey</code> + the live quorum on every call, and exchange PSBTs as
        base64: copy <code>psbtBase64</code> from one card into the next. Funding fields are prefilled with a dummy outpoint (
        <code>11…11:0</code>) so the whole flow runs without L1 funds; the resulting transaction is valid in shape but spends
        nothing real. Replace it with your vault’s funding UTXO (display-order txid from the explorer) to do it for real.
        Signing cards send your playground secret key to this app’s own <code>/api/vault</code> route (testnet keys only);
        it is never logged or returned.
      </Notice>
    </div>
  );
}

// ── guided preview ───────────────────────────────────────────────────────────

interface Preview {
  vault: VaultWire;
  quorum: QuorumWire;
  cooperativeAsm: string;
  exitAsm: string;
}

function VaultPreview() {
  const ctx = usePlayground();
  const [csv, setCsv] = useState("1008");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<{ ok: true; preview: Preview } | { ok: false; error: string } | null>(null);

  async function run() {
    if (!ctx.key) return;
    setBusy(true);
    try {
      const quorum = await ctx.track("vault", "fetchConsensusQuorum", { expectedChainId: ctx.network.walletChain }, () =>
        vaultCall("fetchConsensusQuorum", ctx, { expectedChainId: ctx.network.walletChain }),
      ) as QuorumWire;
      const params = {
        userPubkey: compressedOf(ctx.key.pubKeyHex),
        csvBlocks: Number(csv),
        nodePubkeys: quorum.nodePubkeys,
        threshold: quorum.threshold,
      };
      const vault = (await ctx.track("vault", "createVault", params, () => vaultCall("createVault", ctx, params))) as VaultWire;
      const describe = (script: string) =>
        ctx.track("vault", "describeTapscript", { script }, () => vaultCall("describeTapscript", ctx, { script })) as Promise<string>;
      const [cooperativeAsm, exitAsm] = await Promise.all([
        describe(vault.p2tr.cooperativeLeaf.script),
        describe(vault.p2tr.exitLeaf.script),
      ]);
      setState({ ok: true, preview: { vault, quorum, cooperativeAsm, exitAsm } });
    } catch (e) {
      setState({ ok: false, error: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!ctx.key) {
    return (
      <Card className="xl:col-span-2">
        <Notice tone="warn">Create or import a playground key in Account &amp; Faucet first; the vault is built from its public key.</Notice>
      </Card>
    );
  }

  const p = state?.ok ? state.preview : null;
  const explorer = p ? explorerAddressUrl(ctx.network, p.vault.p2tr.address) : null;

  return (
    <Card className="flex flex-col gap-4 xl:col-span-2">
      <div className="flex flex-wrap items-end gap-3">
        <label className="block w-40">
          <Label hint="blocks">Exit CSV</Label>
          <input className={inputClass} value={csv} inputMode="numeric" onChange={(e) => setCsv(e.target.value)} />
        </label>
        <div className="min-w-0 flex-1 text-xs leading-5 text-zinc-400">
          fetchConsensusQuorum → createVault (user key <code className="break-all">{compressedOf(ctx.key.pubKeyHex)}</code>) →
          describeTapscript ×2
        </div>
        <Button onClick={run} busy={busy}>
          Preview vault
        </Button>
      </div>

      {state && !state.ok ? <ErrorBox message={state.error} /> : null}

      {p ? (
        <>
          <KeyValue
            rows={[
              [
                "Vault address",
                <span key="addr" className="flex flex-wrap items-center gap-2">
                  <span className="text-orange-300">{p.vault.p2tr.address}</span>
                  <CopyButton text={p.vault.p2tr.address} />
                  {explorer ? <ExternalLink href={explorer}>explorer</ExternalLink> : null}
                </span>,
              ],
              ["Network", p.vault.p2tr.network],
              [
                "Quorum",
                `${p.vault.p2tr.cooperativeLeaf.threshold}-of-${p.vault.p2tr.cooperativeLeaf.totalNodes} (source: ${p.quorum.source})`,
              ],
              ["Exit delay", `${p.vault.p2tr.exitLeaf.csvBlocks} blocks`],
              ["Internal key (NUMS)", p.vault.p2tr.internalKey],
              ["scriptPubKey", p.vault.p2tr.output],
              ["Cooperative leaf", <LeafAsm key="coop" asm={p.cooperativeAsm} />],
              ["Exit leaf", <LeafAsm key="exit" asm={p.exitAsm} />],
            ]}
          />
          <FundingHelp />
        </>
      ) : null}
    </Card>
  );
}

function LeafAsm({ asm }: { asm: string }) {
  return <span className="block whitespace-pre-wrap text-zinc-300">{asm.split(" OP_").join("\nOP_")}</span>;
}

function FundingHelp() {
  const ctx = usePlayground();
  return (
    <Notice>
      <strong>Funding it.</strong> This address is spendable by your playground key (exit leaf) and by your key plus the quorum
      (cooperative leaf). Ways to put BTC in a vault:
      <ol className="mt-1 list-decimal space-y-0.5 pl-5">
        <li>
          The <ExternalLink href={VAULT_APP_URL}>TAURUS Vault app</ExternalLink> or the{" "}
          <ExternalLink href={EXTENSION_URL}>TAURUS browser extension</ExternalLink> create, fund and register a vault from
          their own wallet in one flow (that vault uses the extension’s key, not this playground key).
        </li>
        <li>
          Or send L1 signet BTC to the address above from any signet wallet, wait for confirmation, then call{" "}
          <code>registerVault</code> below with the funding outpoint. Registration spends a ledger VTXO for its fee input
          {ctx.network.faucetUrl ? (
            <>
              {" "}
              (get one from the <ExternalLink href={ctx.network.faucetUrl}>Tachi faucet</ExternalLink>)
            </>
          ) : null}
          .
        </li>
        <li>
          Or use <code>depositToVault</code> below: it funds this vault (your playground key is its default owner) from
          a test mnemonic’s L1 signet P2WPKH wallet, then <code>registerVault</code> registers it.
        </li>
      </ol>
    </Notice>
  );
}

// ── mnemonic (kept in memory only, never in the call log) ────────────────────

function MnemonicCard({ mnemonic, setMnemonic }: { mnemonic: string; setMnemonic: (m: string) => void }) {
  const ctx = usePlayground();
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      setMnemonic(String(await vaultCall("generateMnemonic", ctx, { strength: 128 })));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3 xl:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <code className="font-mono text-sm font-semibold text-zinc-50">Test mnemonic</code>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={generate} busy={busy}>
            Generate
          </Button>
          <Button variant="secondary" onClick={() => setMnemonic(TEST_VECTOR_MNEMONIC)}>
            Use BIP-39 test vector
          </Button>
          <Button variant="ghost" onClick={() => setShow((v) => !v)}>
            {show ? "Hide" : "Show"}
          </Button>
        </div>
      </div>
      <input
        type={show ? "text" : "password"}
        className={inputClass}
        placeholder="twelve or twenty-four BIP-39 words"
        value={mnemonic}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setMnemonic(e.target.value)}
      />
      {error ? <ErrorBox message={error} /> : null}
      <Notice tone="warn">
        Testnet only. Used by importUserWallet, syncUserWallet, discoverVaults (wallet mode), recoverVault, identifyUserKey,
        depositToVault and the wallet-aggregator key cards. It lives in this tab’s memory, is sent only to this app’s own{" "}
        <code>/api/vault</code> route, and is left out of the call log. The “abandon … about” test vector is public and has
        vaults registered on signet, which makes it handy for discoverVaults / recoverVault.
      </Notice>
    </Card>
  );
}

// ── specs ────────────────────────────────────────────────────────────────────

interface SpecInputs {
  /** Compressed (02‖x) playground key, or "" when there is none. */
  userKey: string;
  address: string;
  xOnly: string;
  mnemonic: string;
}

function buildSpecs({ userKey, address, xOnly, mnemonic }: SpecInputs) {
  const call =
    (action: string) =>
    (values: FieldValues, ctx: PlaygroundContext): Promise<unknown> =>
      vaultCall(action, ctx, values);
  const withKey =
    (action: string) =>
    (values: FieldValues, ctx: PlaygroundContext): Promise<unknown> =>
      vaultCall(action, ctx, values, requireSecretKey(ctx));
  const withMnemonic =
    (action: string) =>
    (values: FieldValues, ctx: PlaygroundContext): Promise<unknown> => {
      if (!mnemonic.trim()) throw new Error("Enter or generate a test mnemonic in the Test mnemonic card first.");
      return vaultCall(action, ctx, values, { mnemonic });
    };

  const userPubkeyField: FieldSpec = {
    name: "userPubkey",
    label: "userPubkey",
    required: true,
    defaultValue: userKey,
    placeholder: "02… compressed (or 32-byte x-only)",
    help: "Defaults to your playground key as 02‖x-only. Compressed form is required for vault-open payloads.",
  };
  const quorumFields: FieldSpec[] = [
    {
      name: "threshold",
      type: "number",
      placeholder: "live (5)",
      help: "M in M-of-N. Empty = live quorum threshold.",
    },
    {
      name: "nodePubkeys",
      type: "json",
      placeholder: '["02…", "03…"]',
      help: "Compressed node keys. Empty = live consensus quorum (/tachi_validatorsPower).",
    },
  ];
  const csvField: FieldSpec = { name: "csvBlocks", type: "number", defaultValue: "1008", help: "Exit-leaf relative timelock, blocks." };
  const vaultFields: FieldSpec[] = [userPubkeyField, csvField, ...quorumFields];
  const psbtField: FieldSpec = { name: "psbt", type: "textarea", required: true, placeholder: "base64 (or hex) PSBT" };
  const maxFeeFields: FieldSpec[] = [
    { name: "maxFeeSats", type: "bigint", defaultValue: "5000", required: true, help: "Ceiling on the implicit fee, sats." },
    { name: "maxFeeRateSatVb", type: "number", placeholder: "5000", help: "Fee-rate ceiling, sat/vB (default 5000)." },
  ];
  const destOutputs = JSON.stringify([{ address: address || "tb1q…", valueSats: "99000" }]);
  const fundingField = (help: string): FieldSpec => ({
    name: "funding",
    type: "json",
    required: true,
    defaultValue: JSON.stringify({ txid: DUMMY_TXID, vout: 0, valueSats: "100000" }),
    help,
  });
  const feeField: FieldSpec = { name: "feeSats", type: "bigint", defaultValue: "1000", required: true, help: "Must equal inputs − outputs." };

  const daemon: MethodSpec[] = [
    {
      name: "fetchNodeInfo",
      signature: "GET /tachi_nodeInfo",
      description: "Chain id, version, height and feature flags of the daemon.",
      run: call("fetchNodeInfo"),
    },
    {
      name: "assertDaemonChainId",
      signature: "assertDaemonChainId(expectedChainId, { baseUrl })",
      description: "Throws ChainIdMismatchError unless the daemon runs the expected chain. A bare network name matches as a token.",
      fields: [{ name: "expectedChainId", defaultValue: "signet", required: true, help: "e.g. signet or tachi-signet-1" }],
      run: call("assertDaemonChainId"),
    },
    {
      name: "chainIdForWalletChain",
      signature: "chainIdForWalletChain(chain)",
      fields: [{ name: "walletChain", type: "select", defaultValue: "signet", options: [{ value: "signet" }, { value: "regtest" }] }],
      run: call("chainIdForWalletChain"),
    },
    {
      name: "fetchConsensusQuorum",
      signature: "GET /tachi_validatorsPower",
      description: "The authoritative quorum vault scripts are built from: secp256k1 validators, sorted, threshold clamped.",
      fields: [
        { name: "cosignThreshold", type: "number", placeholder: "5" },
        { name: "expectedChainId", defaultValue: "signet" },
      ],
      run: call("fetchConsensusQuorum"),
    },
    {
      name: "fetchValidatorNodeKeys",
      signature: "GET /tachi_validators",
      description: "The KDHT seed validator set (pre-genesis). Prefer fetchConsensusQuorum for building vaults.",
      fields: [
        { name: "expectedChainId", defaultValue: "signet" },
        { name: "expectedCount", type: "number", placeholder: "5", help: "Minimum count (a floor)." },
      ],
      run: call("fetchValidatorNodeKeys"),
    },
    {
      name: "parseValidatorSet",
      signature: "parseValidatorSet(raw)",
      description: "Parse a /tachi_validators or Tendermint /validators body. x-only keys are rejected.",
      fields: [
        {
          name: "raw",
          type: "json",
          required: true,
          defaultValue: JSON.stringify({
            validators: [{ pub_key_hex: "020843f55041ebd5b7384ec7960ab54ac88024f89b39a65e1a70d881a2773750dd" }],
          }),
        },
      ],
      run: call("parseValidatorSet"),
    },
    {
      name: "parseConsensusQuorum",
      signature: "parseConsensusQuorum(raw)",
      description: "Parse a CometBFT /validators body; non-secp256k1 validators are skipped.",
      fields: [
        {
          name: "raw",
          type: "json",
          required: true,
          defaultValue: JSON.stringify({
            result: {
              validators: [
                {
                  pub_key: { type: "tendermint/PubKeySecp256k1", value: "AghD9VBB69W3OE7Hlgq1SsiAJPibOaZeGnDYgaJ3N1Dd" },
                  voting_power: "10",
                },
              ],
            },
          }),
        },
      ],
      run: call("parseConsensusQuorum"),
    },
    {
      name: "sortQuorumCompressed",
      signature: "sortQuorumCompressed(nodePubkeys)",
      description: "The daemon’s canonical node order (by 33-byte compressed key).",
      fields: [quorumFields[1]],
      run: call("sortQuorumCompressed"),
    },
    {
      name: "quorumAggregateKey",
      signature: "quorumAggregateKey(nodePubkeys)",
      description: "Concatenated sorted compressed keys: the second input of the state-hint obfuscator.",
      fields: [quorumFields[1]],
      run: call("quorumAggregateKey"),
    },
  ];

  const queries: MethodSpec[] = [
    {
      name: "getBalance",
      signature: "GET /tachi_balance?address=",
      description: "Unspent ledger balance of a taproot address or pubkey, sats.",
      fields: [{ name: "address", required: true, prefill: "address", defaultValue: address }],
      run: call("getBalance"),
    },
    {
      name: "getAddressVtxos",
      signature: "GET /tachi_addressVtxos?address=",
      description: "VTXOs owned by a key, with vault-lock state.",
      fields: [
        { name: "address", required: true, prefill: "address", defaultValue: address },
        { name: "includeSpent", type: "bool" },
      ],
      run: call("getAddressVtxos"),
    },
    {
      name: "getVtxo",
      signature: "GET /tachi_vtxo?id=",
      fields: [{ name: "id", required: true, placeholder: "64-hex VTXO id (try one from listVtxos)" }],
      run: call("getVtxo"),
      links: (_r, v, ctx) => {
        const href = typeof v.id === "string" ? explorerVtxoUrl(ctx.network, v.id) : null;
        return href ? [{ label: "explorer", href }] : [];
      },
    },
    {
      name: "getLockedVtxos",
      signature: "GET /tachi_vtxoLocked?vault=",
      description: "VTXOs locked to a vault address (exact string match on tb1p…).",
      fields: [{ name: "vault", required: true, placeholder: "tb1p… vault address" }],
      run: call("getLockedVtxos"),
    },
    {
      name: "listVtxos",
      signature: "GET /tachi_listVtxos",
      fields: [
        { name: "page", type: "number", defaultValue: "1" },
        { name: "pageSize", type: "number", defaultValue: "10", help: "Max 100." },
      ],
      run: call("listVtxos"),
    },
    {
      name: "listVaults",
      signature: "GET /tachi_listVaults?user=",
      description:
        "Registered vaults of an owner key (both parities merged). Reconstruction params are redacted unless an API key is set in Account.",
      fields: [
        { name: "user", required: true, defaultValue: userKey, placeholder: "02… compressed owner key" },
        { name: "page", type: "number", defaultValue: "1" },
        { name: "pageSize", type: "number", defaultValue: "20" },
      ],
      run: call("listVaults"),
    },
    {
      name: "getFeeEstimate",
      signature: "GET /tachi_feeEstimate",
      description: "Flat per-TachiTx fees in sats (not a sat/vB rate).",
      run: call("getFeeEstimate"),
    },
  ];

  const scripts: MethodSpec[] = [
    { name: "constants", signature: "NUMS_INTERNAL_KEY, DEFAULT_*, …", description: "Every exported constant of both libraries.", run: call("constants") },
    {
      name: "createVault",
      signature: "createVault({ network, userPubkey, nodePubkeys, threshold, csvBlocks })",
      description: "Build and re-verify the two-leaf vault. Check “from mnemonic” to use deriveUserKey(mnemonic) as the user key instead.",
      fields: [
        ...vaultFields,
        { name: "fromMnemonic", type: "bool", help: "Use the Test mnemonic card (userPubkey is then ignored)." },
        { name: "userKeyIndex", type: "number", placeholder: "0", help: "Receive index when deriving from the mnemonic." },
      ],
      run: (values, ctx) => {
        const { fromMnemonic, ...rest } = values;
        if (!fromMnemonic) return vaultCall("createVault", ctx, rest);
        return withMnemonic("createVault")(rest, ctx);
      },
      links: (r, _v, ctx) => addressLinks(field<VaultWire["p2tr"]>(r, "p2tr")?.address, ctx),
    },
    {
      name: "buildVaultP2tr",
      signature: "buildVaultP2tr({ network, userPubkey, nodePubkeys, threshold, csvBlocks })",
      description: "The P2TR output alone. Copy the result into verifyVaultP2tr (try editing a byte).",
      fields: vaultFields,
      run: call("buildVaultP2tr"),
      links: (r, _v, ctx) => addressLinks(field<string>(r, "address"), ctx),
    },
    {
      name: "verifyVaultP2tr",
      signature: "verifyVaultP2tr(p2tr)",
      description: "Re-derive both leaves, NUMS key and output key; throws VaultVerificationError on any mismatch.",
      fields: [{ name: "p2tr", type: "json", required: true, placeholder: "paste buildVaultP2tr result" }],
      run: call("verifyVaultP2tr"),
    },
    {
      name: "buildCooperativeScript",
      signature: "buildCooperativeScript({ userPubkey, nodePubkeys, threshold })",
      fields: [userPubkeyField, ...quorumFields],
      run: call("buildCooperativeScript"),
    },
    {
      name: "buildExitScript",
      signature: "buildExitScript({ userPubkey, csvBlocks })",
      fields: [userPubkeyField, csvField],
      run: call("buildExitScript"),
    },
    {
      name: "describeTapscript",
      signature: "describeTapscript(script)",
      description: "Disassemble a leaf script into ASM.",
      fields: [{ name: "script", type: "textarea", required: true, placeholder: "script hex (e.g. buildExitScript → script)" }],
      run: call("describeTapscript"),
    },
    {
      name: "toSelfDelayForBalance",
      signature: "toSelfDelayForBalance(balanceSats)",
      description: "Daemon CSV tiers: <1 BTC → 144, <10 → 432, <100 → 1008, else 2016. Pick once at open.",
      fields: [{ name: "balanceSats", type: "bigint", defaultValue: "100000", required: true }],
      run: call("toSelfDelayForBalance"),
    },
    {
      name: "buildToLocalScript",
      signature: "buildToLocalScript({ nodePubkeys, threshold, userDelayedPubkey, toSelfDelay })",
      description: "OP_IF quorum-threshold penalty OP_ELSE CSV + your key OP_ENDIF.",
      fields: [
        { name: "userDelayedPubkey", required: true, prefill: "pubkey", defaultValue: xOnly },
        { name: "toSelfDelay", type: "number", defaultValue: "1008", required: true },
        ...quorumFields,
      ],
      run: call("buildToLocalScript"),
    },
    {
      name: "buildToLocalP2trOutput",
      signature: "buildToLocalP2trOutput({ network, … })",
      fields: [
        { name: "userDelayedPubkey", required: true, prefill: "pubkey", defaultValue: xOnly },
        { name: "toSelfDelay", type: "number", defaultValue: "1008", required: true },
        ...quorumFields,
      ],
      run: call("buildToLocalP2trOutput"),
      links: (r, _v, ctx) => addressLinks(field<string>(r, "address"), ctx),
    },
    {
      name: "dustThresholdSats",
      signature: "dustThresholdSats(script, dustRelayFeeSatsPerKvB?)",
      description: "Relay dust floor for a witness output (P2WPKH 294, P2TR 330 at default rate). Give an address or a scriptPubKey.",
      fields: [
        { name: "address", prefill: "address", defaultValue: address },
        { name: "scriptPubKey", placeholder: "or script hex" },
        { name: "dustRelayFeeSatsPerKvB", type: "bigint", placeholder: "3000" },
      ],
      run: call("dustThresholdSats"),
    },
    {
      name: "isWitnessProgramScript",
      signature: "isWitnessProgramScript(script)",
      description: "True for v0/v1 witness programs, the only outputs refunds/exits accept.",
      fields: [
        { name: "address", prefill: "address", defaultValue: address },
        { name: "scriptPubKey", placeholder: "or script hex" },
      ],
      run: call("isWitnessProgramScript"),
    },
    {
      name: "parsePubkeyHex",
      signature: "parsePubkeyHex(hex)",
      fields: [{ name: "hex", required: true, defaultValue: userKey }],
      run: call("parsePubkeyHex"),
    },
    {
      name: "hexToXOnly",
      signature: "hexToXOnly(hex)",
      fields: [{ name: "hex", required: true, defaultValue: userKey }],
      run: call("hexToXOnly"),
    },
    {
      name: "normalizeCompressed",
      signature: "normalizeCompressed(hex)",
      description: "Rejects x-only input: the parity byte is needed for the daemon’s quorum sort.",
      fields: [{ name: "hex", required: true, defaultValue: userKey }],
      run: call("normalizeCompressed"),
    },
    {
      name: "resolveBitcoinNetwork",
      signature: "resolveBitcoinNetwork(name)",
      fields: [
        {
          name: "network",
          type: "select",
          defaultValue: "signet",
          options: [{ value: "mainnet" }, { value: "testnet" }, { value: "signet" }, { value: "regtest" }],
        },
      ],
      run: call("resolveBitcoinNetwork"),
    },
    {
      name: "resolveWalletNetwork",
      signature: "resolveWalletNetwork(chain)",
      description: "Wallet-chain config incl. hosted JSON-RPC and Esplora endpoints.",
      fields: [{ name: "walletChain", type: "select", defaultValue: "signet", options: [{ value: "signet" }, { value: "regtest" }] }],
      run: call("resolveWalletNetwork"),
    },
  ];

  const payloads: MethodSpec[] = [
    {
      name: "vaultOpenPayloadFromVault",
      signature: "vaultOpenPayloadFromVault(vault, { fundingTxid, fundingVout }, { name })",
      description: "The TxVaultOpen payload for a funded vault (also returned encoded). Txid in display order; converted with spendTxidFromDisplay.",
      fields: [
        ...vaultFields,
        { name: "fundingTxid", required: true, defaultValue: DUMMY_TXID, help: "Display order, as the explorer shows it." },
        { name: "fundingVout", type: "number", defaultValue: "0", required: true },
        { name: "name", placeholder: "optional label (printable ASCII, ≤64)" },
      ],
      run: call("vaultOpenPayloadFromVault"),
    },
    {
      name: "encodeVaultOpenPayload",
      signature: "encodeVaultOpenPayload(payload)",
      description: "FundingTxid(32, internal order) ‖ vout(4) ‖ userKey(33) ‖ csv(4) [‖ len ‖ name].",
      fields: [
        { name: "fundingTxid", required: true, defaultValue: DUMMY_TXID, help: "Internal byte order." },
        { name: "fundingVout", type: "number", defaultValue: "0", required: true },
        { name: "userKey", required: true, defaultValue: userKey, help: "33-byte compressed." },
        { name: "csvDelay", type: "number", defaultValue: "1008", required: true },
        { name: "name" },
      ],
      run: call("encodeVaultOpenPayload"),
    },
    {
      name: "decodeVaultOpenPayload",
      signature: "decodeVaultOpenPayload(data)",
      fields: [{ name: "data", type: "textarea", required: true, placeholder: "hex" }],
      run: call("decodeVaultOpenPayload"),
    },
    {
      name: "validateVaultName",
      signature: "validateVaultName(name)",
      description: "1–64 bytes printable ASCII, no leading/trailing space.",
      fields: [{ name: "name", required: true, defaultValue: "cold storage" }],
      run: call("validateVaultName"),
    },
    {
      name: "deriveVaultId",
      signature: "deriveVaultId(fundingTxid, fundingVout)",
      description: "sha256(fundingTxid ‖ vout_be32). Txid in internal byte order.",
      fields: [
        { name: "fundingTxid", required: true, defaultValue: DUMMY_TXID },
        { name: "fundingVout", type: "number", defaultValue: "0", required: true },
      ],
      run: call("deriveVaultId"),
    },
    {
      name: "spendTxidFromDisplay",
      signature: "spendTxidFromDisplay(displayHex)",
      description: "Display-order txid (explorer) → internal byte order.",
      fields: [{ name: "displayHex", required: true, placeholder: "64-hex txid" }],
      run: call("spendTxidFromDisplay"),
    },
    {
      name: "encodeVaultClosePayload",
      signature: "encodeVaultClosePayload({ vaultId, spendTxid })",
      fields: [
        { name: "vaultId", required: true, placeholder: "32-byte hex" },
        { name: "spendTxid", required: true, placeholder: "32-byte hex, internal order" },
      ],
      run: call("encodeVaultClosePayload"),
    },
    {
      name: "decodeVaultClosePayload",
      signature: "decodeVaultClosePayload(data)",
      fields: [{ name: "data", type: "textarea", required: true, placeholder: "64-byte hex" }],
      run: call("decodeVaultClosePayload"),
    },
    {
      name: "encodeLockConsentPayload",
      signature: "encodeLockConsentPayload({ vaultId, ownerSig? })",
      description: "vaultId alone when the owner locks their own VTXOs; plus the owner’s 64-byte BIP-340 consent otherwise.",
      fields: [
        { name: "vaultId", required: true, placeholder: "32-byte hex" },
        { name: "ownerSig", placeholder: "optional 64-byte hex" },
      ],
      run: call("encodeLockConsentPayload"),
    },
    {
      name: "decodeLockConsentPayload",
      signature: "decodeLockConsentPayload(data)",
      fields: [{ name: "data", type: "textarea", required: true, placeholder: "hex" }],
      run: call("decodeLockConsentPayload"),
    },
  ];

  const gossip: MethodSpec[] = [
    {
      name: "deriveStateObfuscator",
      signature: "deriveStateObfuscator(userKey, quorumAggKey)",
      description: "sha256(userKey ‖ quorumAggKey)[26:32]. Empty quorumAggKey = quorumAggregateKey(live quorum).",
      fields: [
        { name: "userKey", required: true, defaultValue: userKey, help: "33-byte compressed." },
        { name: "quorumAggKey", type: "textarea", placeholder: "optional hex (multiple of 33 bytes)" },
      ],
      run: call("deriveStateObfuscator"),
    },
    {
      name: "encodeStateHint",
      signature: "encodeStateHint(stateNum, obfuscator)",
      fields: [
        { name: "stateNum", type: "bigint", defaultValue: "7", required: true, help: "0 … 2^48−1" },
        { name: "obfuscator", required: true, placeholder: "6-byte hex from deriveStateObfuscator" },
      ],
      run: call("encodeStateHint"),
    },
    {
      name: "decodeStateHint",
      signature: "decodeStateHint(sequence, locktime, obfuscator)",
      fields: [
        { name: "sequence", type: "number", required: true },
        { name: "locktime", type: "number", required: true },
        { name: "obfuscator", required: true, placeholder: "6-byte hex" },
      ],
      run: call("decodeStateHint"),
    },
    {
      name: "readStateHintFromPsbt",
      signature: "readStateHintFromPsbt(psbt, obfuscator)",
      fields: [psbtField, { name: "obfuscator", required: true, placeholder: "6-byte hex" }],
      run: call("readStateHintFromPsbt"),
    },
    {
      name: "encodeVaultCosignAnnouncement",
      signature: "encodeVaultCosignAnnouncement(ann)",
      description: "JSON wire form on tachi/vault/v1: fixed arrays as number lists, slices as base64 (Go encoding/json).",
      fields: [
        { name: "vaultId", required: true, defaultValue: "01".repeat(32) },
        { name: "stateNum", type: "bigint", defaultValue: "7", required: true },
        { name: "sighash", required: true, defaultValue: "02".repeat(32) },
        { name: "signerPub", required: true, prefill: "pubkey", defaultValue: xOnly, help: "32-byte x-only." },
        { name: "signature", required: true, defaultValue: "03".repeat(64), help: "64-byte BIP-340 (not verified here)." },
      ],
      run: call("encodeVaultCosignAnnouncement"),
    },
    {
      name: "decodeVaultCosignAnnouncement",
      signature: "decodeVaultCosignAnnouncement(input)",
      fields: [{ name: "input", type: "json", required: true, placeholder: "paste encodeVaultCosignAnnouncement output (string or object)" }],
      run: call("decodeVaultCosignAnnouncement"),
    },
  ];

  const exit: MethodSpec[] = [
    {
      name: "buildUnilateralExitPsbt",
      signature: "buildUnilateralExitPsbt({ vault, funding, outputs, feeSats })",
      description: "nSequence is set to the exit CSV. Outputs must be SegWit.",
      fields: [
        ...vaultFields,
        fundingField("Vault funding UTXO: { txid (display), vout, valueSats, scriptPubKey? } — scriptPubKey defaults to the vault output."),
        { name: "outputs", type: "json", required: true, defaultValue: destOutputs },
        feeField,
      ],
      run: call("buildUnilateralExitPsbt"),
      renderResult: psbtResult,
    },
    {
      name: "verifyUnilateralExitPsbt",
      signature: "verifyUnilateralExitPsbt(psbt, vault, { maxFeeSats, expectedUserKey, minCsvBlocks })",
      description: "expectedUserKey is the vault’s own user key; minCsvBlocks defaults to the vault CSV.",
      fields: [psbtField, ...vaultFields, ...maxFeeFields, { name: "minCsvBlocks", type: "number", placeholder: "vault csv" }],
      run: call("verifyUnilateralExitPsbt"),
    },
    {
      name: "signUnilateralExitPsbtAsUser",
      signature: "signUnilateralExitPsbtAsUser(psbt, signer, vault, opts)",
      description: "Signs with your playground key (must match userPubkey).",
      writes: true,
      fields: [psbtField, ...vaultFields, ...maxFeeFields],
      run: withKey("signUnilateralExitPsbtAsUser"),
      renderResult: psbtResult,
    },
    {
      name: "finalizeUnilateralExitPsbt",
      signature: "finalizeUnilateralExitPsbt(psbt, vault, opts)",
      description: "Witness = [userSig, exitScript, controlBlock]. Valid on-chain only after the CSV matures.",
      fields: [psbtField, ...vaultFields, ...maxFeeFields],
      run: call("finalizeUnilateralExitPsbt"),
      renderResult: txHexResult,
    },
    {
      name: "estimateFinalizedVsize",
      signature: "estimateFinalizedVsize(psbt, witnessItemLengths)",
      description: "Exact vsize once finalized. Exit leaf witness: [64 sig, 39 script, 65 control block].",
      fields: [psbtField, { name: "witnessItemLengths", type: "json", required: true, defaultValue: "[[64, 39, 65]]" }],
      run: call("estimateFinalizedVsize"),
    },
  ];

  const transfer: MethodSpec[] = [
    {
      name: "buildVtxoPsbt",
      signature: "buildVtxoPsbt({ vault, inputs, outputs, feeSats })",
      fields: [
        ...vaultFields,
        {
          name: "inputs",
          type: "json",
          required: true,
          defaultValue: JSON.stringify([{ txid: DUMMY_TXID, vout: 0, valueSats: "100000" }]),
          help: "Vault UTXOs; scriptPubKey defaults to the vault output.",
        },
        { name: "outputs", type: "json", required: true, defaultValue: destOutputs },
        feeField,
      ],
      run: call("buildVtxoPsbt"),
      renderResult: psbtResult,
    },
    {
      name: "verifyVtxoPsbt",
      signature: "verifyVtxoPsbt(psbt, vault, { maxFeeSats })",
      fields: [psbtField, ...vaultFields, ...maxFeeFields],
      run: call("verifyVtxoPsbt"),
    },
    {
      name: "signVtxoPsbtAsUser",
      signature: "signVtxoPsbtAsUser(psbt, signer, vault, opts)",
      writes: true,
      fields: [psbtField, ...vaultFields, ...maxFeeFields],
      run: withKey("signVtxoPsbtAsUser"),
      renderResult: psbtResult,
    },
    {
      name: "transferTxToWire",
      signature: "transferTxToWire(psbt, vault)",
      description: "The daemon’s JSON projection for /tachi_signTransfer. Needs your signature on the PSBT.",
      fields: [psbtField, ...vaultFields],
      run: call("transferTxToWire"),
    },
    {
      name: "cosignTransfer",
      signature: "POST /tachi_signTransfer",
      description: "Asks the quorum for its partials. Requires a vault registered on-ledger (else HTTP 400 “no vault opened for the funding outpoint”).",
      writes: true,
      fields: [psbtField, ...vaultFields],
      run: call("cosignTransfer"),
      renderResult: psbtResult,
    },
    {
      name: "finalizeVtxoPsbt",
      signature: "finalizeVtxoPsbt(psbt, vault, opts)",
      description: "Needs your signature plus ≥ threshold node signatures.",
      fields: [psbtField, ...vaultFields, ...maxFeeFields],
      run: call("finalizeVtxoPsbt"),
      renderResult: txHexResult,
    },
  ];

  const refundValue: FieldSpec = {
    name: "userValueSats",
    type: "bigint",
    defaultValue: "99000",
    required: true,
    help: "Paid into the to_local commitment (output 0).",
  };
  const refund: MethodSpec[] = [
    {
      name: "buildRefundPsbt",
      signature: "buildRefundPsbt({ vault, funding, toLocal, userValueSats, feeSats })",
      description: "toLocal is derived from the vault: same quorum and threshold, your key, the vault CSV.",
      fields: [
        ...vaultFields,
        fundingField("Vault funding UTXO: { txid (display), vout, valueSats, scriptPubKey? }."),
        refundValue,
        feeField,
        { name: "extraOutputs", type: "json", placeholder: '[{"address":"tb1q…","valueSats":"1000"}]' },
      ],
      run: call("buildRefundPsbt"),
      renderResult: psbtResult,
    },
    {
      name: "verifyRefundPsbt",
      signature: "verifyRefundPsbt(psbt, vault, { maxFeeSats, toLocal, expectedUserValueSats, expectedDelayedPubkey })",
      fields: [psbtField, ...vaultFields, refundValue, ...maxFeeFields],
      run: call("verifyRefundPsbt"),
    },
    {
      name: "signRefundPsbtAsUser",
      signature: "signRefundPsbtAsUser(psbt, signer, vault, opts)",
      writes: true,
      fields: [psbtField, ...vaultFields, refundValue, ...maxFeeFields],
      run: withKey("signRefundPsbtAsUser"),
      renderResult: psbtResult,
    },
    {
      name: "refundTxToWire",
      signature: "refundTxToWire(psbt, vault)",
      description: "Runs the daemon’s gates locally and projects to its RefundTx JSON. Needs your signature on the PSBT.",
      fields: [psbtField, ...vaultFields],
      run: call("refundTxToWire"),
    },
    {
      name: "cosignRefund",
      signature: "POST /tachi_signTransaction",
      description: "Quorum co-sign round trip (up to 90 s). Requires a vault registered on-ledger.",
      writes: true,
      fields: [psbtField, ...vaultFields],
      run: call("cosignRefund"),
      renderResult: psbtResult,
    },
    {
      name: "finalizeRefundPsbt",
      signature: "finalizeRefundPsbt(psbt, vault, opts)",
      fields: [psbtField, ...vaultFields, refundValue, ...maxFeeFields],
      run: call("finalizeRefundPsbt"),
      renderResult: txHexResult,
    },
  ];

  const toLocal: MethodSpec[] = [
    {
      name: "buildToLocalSelfExitPsbt",
      signature: "buildToLocalSelfExitPsbt({ toLocal, funding, outputs, feeSats })",
      description: "toLocal derived from the vault fields. Funding = the refund tx’s output 0.",
      fields: [
        ...vaultFields,
        fundingField("to_local UTXO: { txid (display), vout, valueSats, scriptPubKey? } — scriptPubKey defaults to the to_local output."),
        { name: "outputs", type: "json", required: true, defaultValue: JSON.stringify([{ address: address || "tb1q…", valueSats: "98000" }]) },
        { ...feeField, defaultValue: "2000" },
      ],
      run: call("buildToLocalSelfExitPsbt"),
      renderResult: psbtResult,
    },
    {
      name: "verifyToLocalSelfExitPsbt",
      signature: "verifyToLocalSelfExitPsbt(psbt, toLocal, opts)",
      fields: [psbtField, ...vaultFields, ...maxFeeFields],
      run: call("verifyToLocalSelfExitPsbt"),
    },
    {
      name: "signToLocalSelfExitPsbtAsUser",
      signature: "signToLocalSelfExitPsbtAsUser(psbt, signer, toLocal, opts)",
      writes: true,
      fields: [psbtField, ...vaultFields, ...maxFeeFields],
      run: withKey("signToLocalSelfExitPsbtAsUser"),
      renderResult: psbtResult,
    },
    {
      name: "finalizeToLocalSelfExitPsbt",
      signature: "finalizeToLocalSelfExitPsbt(psbt, toLocal, opts)",
      fields: [psbtField, ...vaultFields, ...maxFeeFields],
      run: call("finalizeToLocalSelfExitPsbt"),
      renderResult: txHexResult,
    },
  ];

  const lifecycle: MethodSpec[] = [
    {
      name: "registerVault",
      signature: "registerVault({ vault, outpoint, userSigner, inputs, outputs, feeSats, broadcast, confirm })",
      description:
        "Builds, signs (playground key) and broadcasts a TxVaultOpen, then waits for commit. Needs a confirmed L1 funding outpoint for this vault and a ledger VTXO you own as the fee input.",
      writes: true,
      fields: [
        ...vaultFields,
        { name: "fundingTxid", required: true, placeholder: "display-order L1 txid" },
        { name: "fundingVout", type: "number", defaultValue: "0", required: true },
        {
          name: "inputs",
          type: "json",
          required: true,
          placeholder: '[{"vtxoId":"<64-hex id from getAddressVtxos>"}]',
          help: "Ledger VTXOs consumed for the fee.",
        },
        {
          name: "outputs",
          type: "json",
          required: true,
          placeholder: `[{"owner":"${xOnly || "<x-only>"}","amount":"<input amount − fee>"}]`,
          help: "Change VTXOs; owner is 32-byte x-only. sum(inputs) − sum(outputs) = feeSats.",
        },
        { name: "feeSats", type: "bigint", defaultValue: "1", required: true, help: "See getFeeEstimate." },
        { name: "name", placeholder: "optional vault label" },
      ],
      run: withKey("registerVault"),
    },
    {
      name: "discoverVaults",
      signature: "discoverVaults({ network, userPubkey | userWallet, query })",
      description: "Rebuilds every registered vault of an owner key from the daemon alone. Records that fail to rebuild are listed in failures.",
      fields: [
        { ...userPubkeyField, required: false },
        csvField,
        ...quorumFields,
        { name: "fromMnemonic", type: "bool", help: "Gap-scan the Test mnemonic’s receive keys instead." },
        { name: "gapLimit", type: "number", placeholder: "3", help: "Mnemonic mode: stop after this many empty indices (≤ 100)." },
        { name: "maxIndex", type: "number", placeholder: "100", help: "Mnemonic mode: highest index scanned (≤ 1000)." },
      ],
      run: (values, ctx) => {
        const { fromMnemonic, ...rest } = values;
        if (!fromMnemonic) return vaultCall("discoverVaults", ctx, rest);
        return withMnemonic("discoverVaults")({ ...rest, userPubkey: undefined }, ctx);
      },
    },
    {
      name: "recoverVault",
      signature: "recoverVault({ mnemonic, recordedUserKey, network, … })",
      description: "Find which m/84' (then legacy m/44') derivation of the mnemonic produced a recorded key and rebuild its vault.",
      fields: [
        { name: "recordedUserKey", required: true, placeholder: "02… or x-only" },
        csvField,
        ...quorumFields,
        { name: "count", type: "number", placeholder: "20", help: "Indices searched per chain (≤ 1000)." },
        { name: "includeLegacy", type: "bool", defaultValue: "true" },
      ],
      run: withMnemonic("recoverVault"),
    },
    {
      name: "identifyUserKey",
      signature: "identifyUserKey({ mnemonic, recordedUserKey, walletChain })",
      description: "Same search, no rebuild. null = this mnemonic did not produce the key.",
      fields: [
        { name: "recordedUserKey", required: true, placeholder: "02… or x-only" },
        { name: "count", type: "number", placeholder: "20", help: "Indices searched per chain (≤ 1000)." },
        { name: "includeLegacy", type: "bool", defaultValue: "true" },
      ],
      run: withMnemonic("identifyUserKey"),
    },
    {
      name: "importUserWallet",
      signature: "importUserWallet({ mnemonic, network, rpcConfig })",
      description:
        "Open the mnemonic’s P2WPKH account against the hosted signet node and scan its L1 UTXOs. The node runs one scantxoutset at a time: “Scan already in progress” means retry in a few seconds.",
      fields: [
        { name: "account", type: "number", placeholder: "0" },
        { name: "autoSync", type: "bool", defaultValue: "true" },
      ],
      run: withMnemonic("importUserWallet"),
    },
    {
      name: "syncUserWallet",
      signature: "syncUserWallet(wallet)",
      description: "Re-scan the wallet’s UTXOs (opens it first without syncing).",
      fields: [{ name: "account", type: "number", placeholder: "0" }],
      run: withMnemonic("syncUserWallet"),
    },
    {
      name: "depositToVault",
      signature: "depositToVault({ vault, userWallet, rpc, amountSats, feeRateSatVb })",
      description:
        "Funds a vault from the Test mnemonic’s L1 signet UTXOs (coin selection → PSBT → sign → broadcast). Fails with the library’s insufficient-funds error until that wallet holds signet BTC (send some to importUserWallet → receiveAddress; retry on “Scan already in progress”).",
      writes: true,
      fields: [
        {
          ...userPubkeyField,
          required: false,
          help: "Vault owner. Defaults to your playground key so registerVault can sign for it. Clear it to use the mnemonic’s own key at userKeyIndex.",
        },
        { name: "amountSats", type: "bigint", defaultValue: "10000", required: true },
        { name: "feeRateSatVb", type: "number", defaultValue: "2", required: true, help: "sat/vB. See estimateFeeRate." },
        { name: "userKeyIndex", type: "number", placeholder: "0", help: "Only used when userPubkey is empty." },
        csvField,
        ...quorumFields,
      ],
      run: withMnemonic("depositToVault"),
    },
  ];

  const chainField: FieldSpec = {
    name: "walletChain",
    type: "select",
    defaultValue: "signet",
    options: [{ value: "signet" }, { value: "regtest" }],
  };
  const wallet: MethodSpec[] = [
    {
      name: "generateMnemonic",
      signature: "generateMnemonic(strength)",
      description: "A fresh BIP-39 mnemonic (shown in the result and the call log; testnet use only).",
      fields: [
        {
          name: "strength",
          type: "select",
          defaultValue: "128",
          options: ["128", "160", "192", "224", "256"].map((v) => ({ value: v, label: `${v} bits` })),
        },
      ],
      run: (values, ctx) => vaultCall("generateMnemonic", ctx, { strength: Number(values.strength) }),
    },
    { name: "validateMnemonic", signature: "validateMnemonic(mnemonic)", description: "Uses the Test mnemonic card.", run: withMnemonic("validateMnemonic") },
    {
      name: "normalizeMnemonic",
      signature: "normalizeMnemonic(mnemonic)",
      description: "Reports word count and whether normalization changed it; the mnemonic itself is not echoed.",
      run: withMnemonic("normalizeMnemonic"),
    },
    {
      name: "deriveUserKey",
      signature: "deriveUserKey(mnemonic, network, { account, index, change })",
      description: "The m/84' user-key record to persist with a vault (public data only).",
      fields: [chainField, { name: "account", type: "number", placeholder: "0" }, { name: "index", type: "number", placeholder: "0" }, { name: "change", type: "bool" }],
      run: withMnemonic("deriveUserKey"),
    },
    {
      name: "resolveUserKey",
      signature: "resolveUserKey(mnemonic, network, publicKey, opts)",
      fields: [
        chainField,
        { name: "publicKey", required: true, placeholder: "02… or x-only" },
        { name: "count", type: "number", placeholder: "20", help: "Indices searched per chain (≤ 1000)." },
        { name: "includeLegacy", type: "bool", defaultValue: "true" },
      ],
      run: withMnemonic("resolveUserKey"),
    },
    {
      name: "buildAccountPath",
      signature: "buildAccountPath('p2wpkh', coinType, account)",
      fields: [
        { name: "coinType", type: "number", defaultValue: "1", required: true, help: "1 for signet/regtest." },
        { name: "account", type: "number", defaultValue: "0", required: true },
      ],
      run: call("buildAccountPath"),
    },
    {
      name: "buildAddressPath",
      signature: "buildAddressPath('p2wpkh', coinType, account, change, index)",
      fields: [
        { name: "coinType", type: "number", defaultValue: "1", required: true },
        { name: "account", type: "number", defaultValue: "0", required: true },
        { name: "change", type: "bool" },
        { name: "index", type: "number", defaultValue: "0", required: true },
      ],
      run: call("buildAddressPath"),
    },
    {
      name: "buildDescriptor",
      signature: "buildDescriptor('p2wpkh', fingerprint, accountPath, accountXpub, change)",
      description: "Take fingerprint/xpub from importUserWallet → info.",
      fields: [
        { name: "fingerprint", required: true, defaultValue: "73c5da0a" },
        { name: "accountPath", required: true, defaultValue: "m/84'/1'/0'" },
        { name: "accountXpub", required: true, placeholder: "tpub…" },
        { name: "change", type: "bool" },
      ],
      run: call("buildDescriptor"),
    },
    { name: "btcToSats", signature: "btcToSats(btc)", fields: [{ name: "btc", defaultValue: "0.001", required: true }], run: call("btcToSats") },
    { name: "satsToBtc", signature: "satsToBtc(sats)", fields: [{ name: "sats", type: "bigint", defaultValue: "100000", required: true }], run: call("satsToBtc") },
    {
      name: "coerceSats",
      signature: "coerceSats(value)",
      description: "Accepts an integer number or decimal string of sats.",
      fields: [{ name: "value", defaultValue: "12345", required: true }],
      run: call("coerceSats"),
    },
    {
      name: "estimateVsize",
      signature: "estimateVsize('p2wpkh', outputTypes, nInputs)",
      fields: [
        { name: "nInputs", type: "number", defaultValue: "1", required: true },
        { name: "nOutputs", type: "number", defaultValue: "2", required: true, help: "All p2wpkh." },
      ],
      run: call("estimateVsize"),
    },
    {
      name: "selectCoins",
      signature: "selectCoins({ utxos, amountSats, feeRate, … })",
      description: "Coin selection over JSON UTXOs (use importUserWallet → utxos).",
      fields: [
        {
          name: "utxos",
          type: "json",
          required: true,
          defaultValue: JSON.stringify([
            { txid: DUMMY_TXID, vout: 0, valueSats: "50000" },
            { txid: "22".repeat(32), vout: 1, valueSats: "30000" },
          ]),
        },
        { name: "amountSats", type: "bigint", defaultValue: "60000", required: true },
        { name: "feeRate", type: "number", defaultValue: "2", required: true, help: "sat/vB" },
        { name: "sweep", type: "bool" },
      ],
      run: call("selectCoins"),
    },
    {
      name: "verifyBip322Signature",
      signature: "verifyBip322Signature(address, message, signatureBase64, expectedNetwork?)",
      description: "BIP-322 simple verification for P2WPKH / P2TR (e.g. a signature from the TAURUS extension).",
      fields: [
        { name: "address", required: true, prefill: "address", defaultValue: address },
        { name: "message", required: true, defaultValue: "hello tachi" },
        { name: "signature", required: true, placeholder: "base64 witness" },
        { name: "expectedNetwork", defaultValue: "signet" },
      ],
      run: call("verifyBip322Signature"),
    },
    { name: "listNetworks", signature: "listNetworks()", run: call("listNetworks") },
    { name: "getWalletNetwork", signature: "getWalletNetwork(name)", fields: [chainField], run: call("getWalletNetwork") },
    {
      name: "isAddressOnNetwork",
      signature: "isAddressOnNetwork(address, name)",
      fields: [
        { name: "address", required: true, prefill: "address", defaultValue: address },
        { name: "networkName", defaultValue: "signet", required: true },
      ],
      run: call("isAddressOnNetwork"),
    },
    {
      name: "validateAddress",
      signature: "validateAddress(address, name)",
      fields: [
        { name: "address", required: true, prefill: "address", defaultValue: address },
        { name: "networkName", defaultValue: "signet", required: true },
      ],
      run: call("validateAddress"),
    },
    {
      name: "getUtxos",
      signature: "getUtxos(network, address)",
      description: "L1 UTXOs via the signet Esplora indexer, falling back to the hosted node’s scantxoutset.",
      fields: [chainField, { name: "address", required: true, prefill: "address", defaultValue: address }, { name: "preferEsplora", type: "bool", defaultValue: "true" }],
      run: call("getUtxos"),
    },
    {
      name: "estimateFeeRate",
      signature: "estimateFeeRate(rpc, targetBlocks)",
      description: "L1 sat/vB from the hosted node’s estimatesmartfee (signet values can be unrealistic).",
      fields: [chainField, { name: "targetBlocks", type: "number", defaultValue: "6" }],
      run: call("estimateFeeRate"),
    },
    {
      name: "estimateFeeRateTagged",
      signature: "estimateFeeRateTagged(rpc, targetBlocks)",
      description: "Same, plus whether the node answered or the fallback was used.",
      fields: [chainField, { name: "targetBlocks", type: "number", defaultValue: "6" }],
      run: call("estimateFeeRateTagged"),
    },
    { name: "getBlockchainInfo", signature: "getBlockchainInfo(rpc)", description: "Bitcoin signet L1 tip from the hosted node.", fields: [chainField], run: call("getBlockchainInfo") },
    { name: "getMempoolInfo", signature: "getMempoolInfo(rpc)", fields: [chainField], run: call("getMempoolInfo") },
  ];

  return { daemon, queries, scripts, payloads, gossip, exit, transfer, refund, toLocal, lifecycle, wallet };
}

