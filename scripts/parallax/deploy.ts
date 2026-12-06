/**
 * Deploy pUSD, the AgentRegistry and ResearchMarket routers (with their facets) and ReportAccess,
 * wire the registry's callers and record the addresses in src/lib/parallax/deployments/<network>.json.
 *
 *   npm run parallax:deploy -- --network local    # anvil (first default key unless PARALLAX_LOCAL_DEPLOYER_KEY)
 *   npm run parallax:deploy -- --network signet   # Tachi signet, key = TACHI_TEST_SECRET_KEY from .env.local
 *
 * Reads bytecode from contracts/out (run `npm run contracts:build` first). The deploy itself lives in
 * ./deployer.ts so the local E2E can reuse it without writing the deployment file.
 */
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ANVIL_DEFAULT_KEYS, LocalChainClient, TachiChainClient } from "../../src/lib/parallax/chain";
import { NETWORKS, explorerContract, isParallaxNetwork } from "../../src/lib/parallax/config";
import type { ChainClient } from "../../src/lib/parallax/types";
import { REPO_ROOT, assertDeployableOnTachi, deployOrder, deployParallax } from "./deployer";

function loadEnvLocal() {
  const file = path.join(REPO_ROOT, ".env.local");
  if (existsSync(file)) process.loadEnvFile(file);
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  if (i !== -1) return process.argv[i + 1];
  return process.argv.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
}

async function main() {
  loadEnvLocal();
  const network = argValue("--network") ?? "local";
  if (!isParallaxNetwork(network)) throw new Error(`--network must be local or signet (got ${network})`);

  const order = deployOrder();
  let chain: ChainClient;
  if (network === "signet") {
    // Fail on oversized contracts before touching the key or the network.
    assertDeployableOnTachi(order);
    const key = process.env.TACHI_TEST_SECRET_KEY;
    if (!key) throw new Error("TACHI_TEST_SECRET_KEY is not set (expected in .env.local)");
    const tachi = new TachiChainClient({ secretKeyHex: key });
    const balance = await tachi.balanceSats();
    console.log(`deployer ${tachi.address} (${tachi.tachiAddress}), ${balance} spendable sats`);
    // Each deploy reserves up to 1,000 sats of gas (1M gas at 1 msat/gas) and refunds the unused part.
    const minimum = BigInt(1_000 * (order.length + 1));
    if (balance < minimum) throw new Error(`Deployer needs about ${minimum} sats. Fund ${tachi.tachiAddress} at https://faucet.tachibtc.com/signet`);
    chain = tachi;
  } else {
    const rpcUrl = argValue("--rpc") ?? NETWORKS.local.rpcUrl;
    chain = new LocalChainClient({ rpcUrl, secretKeyHex: process.env.PARALLAX_LOCAL_DEPLOYER_KEY ?? ANVIL_DEFAULT_KEYS[0] });
    console.log(`deployer ${chain.address} on ${rpcUrl}`);
  }

  const deployment = await deployParallax(chain);
  const outFile = path.join(REPO_ROOT, "src/lib/parallax/deployments", `${network}.json`);
  writeFileSync(outFile, `${JSON.stringify(deployment, null, 2)}\n`);
  console.log(`wrote ${path.relative(REPO_ROOT, outFile)}`);
  if (network === "signet") {
    for (const [name, address] of Object.entries(deployment.contracts)) console.log(`  ${name}: ${explorerContract("signet", address)}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
