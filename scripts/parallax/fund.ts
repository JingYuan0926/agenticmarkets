/**
 * Fund the funder and agent keys.
 *
 *   npm run parallax:fund -- --network signet [--sats 20000] [--pusd 1000] [--funder-pusd 10000]
 *     Sends each PARALLAX_AGENT_<i>_SECRET_KEY account `--sats` signet sats for gas with a Tachi
 *     ledger transfer from TACHI_TEST_SECRET_KEY, then mints pUSD to the funder and every agent
 *     (the funder pays the mint gas). Requires a signet deployment.
 *
 *   npm run parallax:fund -- --network local [--pusd 1000] [--funder-pusd 10000]
 *     Gives the funder (TACHI_TEST_SECRET_KEY, used as an anvil key) and every agent 100 ETH and pUSD.
 *
 * Node only (taurus-vault-core uses Node crypto/Buffer).
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  broadcastTachiTx,
  buildTachiTxLedgerTransfer,
  signTachiTx,
  tachiTxHash,
  type TaprootSigner,
} from "@tachibtc/taurus-vault-core";
import { parseEther, type Address } from "viem";
import { ANVIL_DEFAULT_KEYS, LocalChainClient, TachiChainClient, selectVtxos } from "../../src/lib/parallax/chain";
import { ParallaxClient } from "../../src/lib/parallax/client";
import { NETWORKS, getDeployment, isParallaxNetwork } from "../../src/lib/parallax/config";
import { createSigner, parseSecretKey, tachiAddressFromXOnly, xOnlyPublicKey } from "../../src/lib/parallax/signer";
import { PUSD_DECIMALS } from "../../src/lib/parallax/types";

const ROOT = path.resolve(__dirname, "../..");
const PUSD_UNIT = BigInt(10) ** BigInt(PUSD_DECIMALS);
const MINT_CAP = BigInt(100_000) * PUSD_UNIT; // PUSD.MINT_CAP per call
const LEDGER_FEE_SATS = BigInt(1);
const POLL_MS = 2_000;
const LEDGER_TIMEOUT_MS = 120_000;

function loadEnvLocal() {
  const file = path.join(ROOT, ".env.local");
  if (existsSync(file)) process.loadEnvFile(file);
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  if (i !== -1) return process.argv[i + 1];
  return process.argv.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function agentKeys(prefix: string): { name: string; secret: string }[] {
  const keys: { name: string; secret: string }[] = [];
  for (let i = 1; ; i++) {
    const name = `${prefix}_${i}_SECRET_KEY`;
    const secret = process.env[name];
    if (!secret) break;
    keys.push({ name, secret });
  }
  return keys;
}

async function mintTo(client: ParallaxClient, to: Address, amount: bigint) {
  let remaining = amount;
  while (remaining > BigInt(0)) {
    const chunk = remaining > MINT_CAP ? MINT_CAP : remaining;
    const tx = await client.mintPusd(to, chunk);
    remaining -= chunk;
    console.log(`  minted ${chunk / PUSD_UNIT} pUSD to ${to}  tx ${tx.hash}`);
  }
}

/** Ledger-transfer `amount` sats from the funder to `toXOnly`, waiting until the recipient sees them. */
async function ledgerTransfer(funder: TachiChainClient, funderSecret: Uint8Array, toXOnly: string, amount: bigint) {
  const rpc = funder.rpc;
  const vtxos = await funder.spendableVtxos();
  const inputs = selectVtxos(vtxos, amount + LEDGER_FEE_SATS);
  if (!inputs) {
    const have = vtxos.reduce((sum, v) => sum + v.amount, BigInt(0));
    throw new Error(`Funder has ${have} spendable sats, needs ${amount + LEDGER_FEE_SATS}. Fund ${funder.tachiAddress} from the faucet.`);
  }
  const recipientBefore = BigInt((await rpc.getBalance(toXOnly)).balance_sat);

  const senderXOnly = Buffer.from(funder.pubKey!, "hex");
  const signer: TaprootSigner = {
    publicKey: senderXOnly,
    sign: () => {
      throw new Error("ECDSA signing is not used for Tachi ledger transfers");
    },
    signSchnorr: (hash: Uint8Array) => Buffer.from(schnorr.sign(hash, funderSecret)),
  };
  const unsigned = buildTachiTxLedgerTransfer({
    senderXOnly,
    inputs: inputs.map((v) => ({ vtxoId: Buffer.from(v.id, "hex"), valueSats: v.amount })),
    to: Buffer.from(toXOnly, "hex"),
    amountSats: amount,
    feeSats: LEDGER_FEE_SATS,
    nonce: BigInt(0), // not checked for ledger transfers; the spent inputs give replay protection
  });
  const signed = await signTachiTx(unsigned, signer);
  const result = await broadcastTachiTx(signed, { url: `${NETWORKS.signet.rpcUrl}/tachi_txBroadcastSync` });
  console.log(`  ledger transfer ${amount} sats → ${tachiAddressFromXOnly(toXOnly)}  tx ${tachiTxHash(signed).toString("hex")} (${result.tendermintTxHash})`);

  const spentIds = new Set(inputs.map((v) => v.id));
  const deadline = Date.now() + LEDGER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const [recipient, funderVtxos] = await Promise.all([rpc.getBalance(toXOnly), rpc.getAddressVtxos(funder.pubKey!)]);
    const inputsGone = !funderVtxos.vtxos.some((v) => !v.spent && spentIds.has(v.id.toLowerCase()));
    if (BigInt(recipient.balance_sat) >= recipientBefore + amount && inputsGone) return;
    await sleep(POLL_MS);
  }
  throw new Error(`Ledger transfer to ${toXOnly} not visible after ${LEDGER_TIMEOUT_MS / 1000}s`);
}

async function fundSignet(funderSecretHex: string, agents: { name: string; secret: string }[], sats: bigint, agentPusd: bigint, funderPusd: bigint) {
  const funderSecret = parseSecretKey(funderSecretHex);
  const funder = new TachiChainClient({ secretKeyHex: funderSecretHex });
  console.log(`funder ${funder.address} (${funder.tachiAddress}): ${await funder.balanceSats()} spendable sats`);

  for (const agent of agents) {
    const xOnly = xOnlyPublicKey(parseSecretKey(agent.secret));
    const balance = BigInt((await funder.rpc.getBalance(xOnly)).balance_sat);
    console.log(`${agent.name}: ${tachiAddressFromXOnly(xOnly)} has ${balance} sats`);
    if (balance >= sats) continue;
    await ledgerTransfer(funder, funderSecret, xOnly, sats - balance);
  }

  const deployment = getDeployment("signet");
  if (!deployment) {
    console.log("no signet deployment yet: skipping pUSD mints (run npm run parallax:deploy -- --network signet)");
    return;
  }
  const client = new ParallaxClient(funder, deployment);
  await topUpPusd(client, funder.address!, funderPusd);
  for (const agent of agents) await topUpPusd(client, createSigner("signet", agent.secret).address, agentPusd);
}

async function topUpPusd(client: ParallaxClient, to: Address, target: bigint) {
  const balance = await client.balanceOf(to);
  if (balance >= target) {
    console.log(`  ${to} already has ${balance / PUSD_UNIT} pUSD`);
    return;
  }
  await mintTo(client, to, target - balance);
}

async function fundLocal(funderSecretHex: string | undefined, agents: { name: string; secret: string }[], agentPusd: bigint, funderPusd: bigint) {
  const deployment = getDeployment("local");
  if (!deployment) throw new Error("No local deployment: run npm run parallax:deploy -- --network local");
  const rpcUrl = argValue("--rpc") ?? NETWORKS.local.rpcUrl;
  const minter = new LocalChainClient({ rpcUrl, secretKeyHex: ANVIL_DEFAULT_KEYS[0] });
  const client = new ParallaxClient(minter, deployment);

  const recipients: { label: string; address: Address; pusd: bigint }[] = [];
  if (funderSecretHex) recipients.push({ label: "funder", address: createSigner("local", funderSecretHex).address, pusd: funderPusd });
  for (const agent of agents) recipients.push({ label: agent.name, address: createSigner("local", agent.secret).address, pusd: agentPusd });

  for (const r of recipients) {
    await minter.setEthBalance(r.address, parseEther("100"));
    console.log(`${r.label}: ${r.address} set to 100 ETH`);
    await topUpPusd(client, r.address, r.pusd);
  }
}

async function main() {
  loadEnvLocal();
  const network = argValue("--network") ?? "local";
  if (!isParallaxNetwork(network)) throw new Error(`--network must be local or signet (got ${network})`);
  const prefix = argValue("--prefix") ?? "PARALLAX_AGENT";
  const sats = BigInt(argValue("--sats") ?? "20000");
  const agentPusd = BigInt(argValue("--pusd") ?? "1000") * PUSD_UNIT;
  const funderPusd = BigInt(argValue("--funder-pusd") ?? "10000") * PUSD_UNIT;
  const agents = agentKeys(prefix);
  if (agents.length === 0) console.log(`no ${prefix}_<i>_SECRET_KEY entries found (run npm run parallax:keys)`);

  const funderSecret = process.env.TACHI_TEST_SECRET_KEY;
  if (network === "signet") {
    if (!funderSecret) throw new Error("TACHI_TEST_SECRET_KEY is not set (expected in .env.local)");
    await fundSignet(funderSecret, agents, sats, agentPusd, funderPusd);
  } else {
    await fundLocal(funderSecret, agents, agentPusd, funderPusd);
  }
  console.log("done");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
