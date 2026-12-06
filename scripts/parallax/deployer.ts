/**
 * Deploys pUSD, the AgentRegistry and ResearchMarket routers (with their facets) and ReportAccess
 * over any ChainClient, wires the registry's callers and verifies the wiring. Shared by
 * scripts/parallax/deploy.ts (writes src/lib/parallax/deployments/<network>.json) and the local E2E
 * (keeps the deployment in memory). Node only: reads bytecode from contracts/out.
 *
 * Constructor arguments are resolved by name (`token_`, `registry_`, `writeFacet_`, or
 * `address[N] facets` filled in the order the router's constructor assigns them); each dependency
 * is deployed first, and the routers' facet getters are checked afterwards.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { encodeDeployData, encodeFunctionData, type Abi, type Address, type Hex } from "viem";
import { accessAbi, marketAbi, registryAbi } from "../../src/lib/parallax/abi";
import { latestHeight } from "../../src/lib/parallax/events";
import type { ChainClient, Deployment, TxResult } from "../../src/lib/parallax/types";

export const REPO_ROOT = path.resolve(__dirname, "../..");
const OUT_DIR = path.join(REPO_ROOT, "contracts/out");

/** The four contracts a Deployment records; everything else is deployed as their dependency. */
export const PARALLAX_ROOTS = ["PUSD", "AgentRegistry", "ResearchMarket", "ReportAccess"] as const;

// Tachi caps every tx at 1,000,000 gas and CREATE charges 200 gas per runtime byte,
// so a contract much above ~4 KB of runtime code cannot be deployed there.
const TACHI_MAX_GAS = 1_000_000;
const CODE_DEPOSIT_GAS_PER_BYTE = 200;
const CREATE_BASE_GAS = 53_000;

/** Constructor parameters naming a top-level contract. */
const BASE_PROVIDERS: Record<string, string> = { token: "PUSD", registry: "AgentRegistry", market: "ResearchMarket" };
/** Routers whose `<x>Facet` parameters / fields are served by `<Prefix><X>Facet` artifacts. */
const FACET_PREFIX: Record<string, string> = { AgentRegistry: "Registry", ResearchMarket: "Market" };

/** The artifact that provides constructor field `field` of `owner` (e.g. ResearchMarket.createFacet → MarketCreateFacet). */
function providerFor(owner: string, field: string): string {
  const base = BASE_PROVIDERS[field];
  if (base) return base;
  const prefix = FACET_PREFIX[owner];
  if (prefix && field.endsWith("Facet")) return `${prefix}${field[0].toUpperCase()}${field.slice(1)}`;
  throw new Error(`Don't know which contract provides constructor field "${field}" of ${owner}`);
}

interface Artifact {
  name: string;
  abi: Abi;
  bytecode: Hex;
  runtimeSize: number;
  /** Source file relative to contracts/ (from the compiler metadata). */
  source?: string;
}

function findArtifactFile(name: string): string | null {
  const direct = path.join(OUT_DIR, `${name}.sol`, `${name}.json`);
  if (existsSync(direct)) return direct;
  if (!existsSync(OUT_DIR)) return null;
  for (const dir of readdirSync(OUT_DIR)) {
    const candidate = path.join(OUT_DIR, dir, `${name}.json`);
    if (dir !== "build-info" && statSync(path.join(OUT_DIR, dir)).isDirectory() && existsSync(candidate)) return candidate;
  }
  return null;
}

const artifactCache = new Map<string, Artifact>();
function loadArtifact(name: string): Artifact {
  const cached = artifactCache.get(name);
  if (cached) return cached;
  const file = findArtifactFile(name);
  if (!file) throw new Error(`Missing artifact for ${name} in contracts/out: run npm run contracts:build`);
  const json = JSON.parse(readFileSync(file, "utf8")) as {
    abi: Abi;
    bytecode: { object: Hex };
    deployedBytecode: { object: Hex };
    metadata?: { settings?: { compilationTarget?: Record<string, string> } };
  };
  if (!json.bytecode?.object || json.bytecode.object === "0x") throw new Error(`${name} has no bytecode (abstract or an interface?)`);
  const artifact: Artifact = {
    name,
    abi: json.abi,
    bytecode: json.bytecode.object,
    runtimeSize: (json.deployedBytecode.object.length - 2) / 2,
    source: Object.keys(json.metadata?.settings?.compilationTarget ?? {})[0],
  };
  artifactCache.set(name, artifact);
  return artifact;
}

/**
 * One entry per constructor parameter: the artifact names that fill it. A plain address parameter
 * (`token_`) has one provider; an address array (`address[9] facets`) is filled in the order the
 * constructor body assigns it (`createFacet = facets[0];` …), read from the contract's source.
 */
interface CtorParam {
  name: string;
  type: string;
  providers: string[];
}

function constructorParams(artifact: Artifact): CtorParam[] {
  const ctor = artifact.abi.find((item) => item.type === "constructor");
  if (!ctor || ctor.type !== "constructor") return [];
  return ctor.inputs.map((input) => {
    const name = input.name ?? "";
    if (input.type === "address") return { name, type: input.type, providers: [providerFor(artifact.name, name.replace(/^_+|_+$/g, ""))] };
    const array = /^address\[(\d*)\]$/.exec(input.type);
    if (!array) throw new Error(`${artifact.name}: unsupported constructor parameter ${input.type} ${name}`);
    if (!artifact.source) throw new Error(`${artifact.name}: no source path in metadata to read the ${name} order from`);
    const sourceText = readFileSync(path.join(REPO_ROOT, "contracts", artifact.source), "utf8");
    const fields: string[] = [];
    for (const m of sourceText.matchAll(new RegExp(`(\\w+)\\s*=\\s*${name}\\s*\\[\\s*(\\d+)\\s*\\]`, "g"))) fields[Number(m[2])] = m[1];
    const expected = array[1] ? Number(array[1]) : fields.length;
    if (fields.length !== expected || fields.some((f) => !f)) {
      throw new Error(`${artifact.name}: could not read all ${expected} entries of ${name} from ${artifact.source}`);
    }
    return { name, type: input.type, providers: fields.map((field) => providerFor(artifact.name, field)) };
  });
}

/** Router getters like `createFacet()` that should return the address deployed for that field. */
function facetGetterChecks(artifact: Artifact): { getter: string; provider: string }[] {
  const getters = artifact.abi.filter(
    (item): item is Extract<Abi[number], { type: "function" }> =>
      item.type === "function" && item.inputs.length === 0 && item.outputs.length === 1 && item.outputs[0].type === "address" && item.name.endsWith("Facet"),
  );
  return getters.map((g) => ({ getter: g.name, provider: providerFor(artifact.name, g.name) }));
}

/** Every contract the roots need, dependencies first. */
export function deployOrder(roots: readonly string[] = PARALLAX_ROOTS): string[] {
  const order: string[] = [];
  const visiting = new Set<string>();
  const visit = (name: string) => {
    if (order.includes(name)) return;
    if (visiting.has(name)) throw new Error(`Constructor dependency cycle at ${name}`);
    visiting.add(name);
    for (const param of constructorParams(loadArtifact(name))) param.providers.forEach(visit);
    visiting.delete(name);
    order.push(name);
  };
  roots.forEach(visit);
  return order;
}

export function assertDeployableOnTachi(names: string[]): void {
  const problems: string[] = [];
  for (const name of names) {
    const a = loadArtifact(name);
    const initBytes = (a.bytecode.length - 2) / 2;
    const lowerBound = CREATE_BASE_GAS + a.runtimeSize * CODE_DEPOSIT_GAS_PER_BYTE + initBytes * 4;
    if (lowerBound > TACHI_MAX_GAS) problems.push(`${name}: ${a.runtimeSize} bytes of runtime code needs > ${lowerBound.toLocaleString()} gas to deploy`);
  }
  if (problems.length) {
    throw new Error(
      `These contracts cannot be deployed on Tachi (1,000,000 gas per tx, 200 gas per deployed byte):\n  ${problems.join("\n  ")}\n` +
        "Split them into contracts of at most ~4 KB runtime each.",
    );
  }
}

async function deployContract(chain: ChainClient, name: string, deployed: Map<string, Address>, log: (line: string) => void): Promise<TxResult> {
  const artifact = loadArtifact(name);
  const args = constructorParams(artifact).map((param) => {
    const addresses = param.providers.map((provider) => deployed.get(provider)!);
    return param.type === "address" ? addresses[0] : addresses;
  });
  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args } as never);
  const tx = await chain.send(undefined, data);
  if (tx.status !== "success" || !tx.contractAddress) throw new Error(`${name} deploy failed: ${tx.error ?? "no contract address"} (${tx.hash})`);
  log(`deployed ${name} at ${tx.contractAddress}  tx ${tx.hash}  gas ${tx.gasUsed}`);
  deployed.set(name, tx.contractAddress);
  return tx;
}

function sameAddress(word: Hex, address: Address): boolean {
  return word.toLowerCase().endsWith(address.slice(2).toLowerCase());
}

export interface DeployOptions {
  /** Progress lines (one per deploy tx); defaults to console.log. */
  log?: (line: string) => void;
}

/** Deploy and wire every Parallax contract from `chain`'s key; returns the Deployment record (not written anywhere). */
export async function deployParallax(chain: ChainClient, opts: DeployOptions = {}): Promise<Deployment> {
  const log = opts.log ?? ((line: string) => console.log(line));
  if (!chain.address) throw new Error("Deploying needs a signing chain client");
  const order = deployOrder();
  if (chain.network === "signet") assertDeployableOnTachi(order);

  // Event scans (src/lib/parallax/events.ts) start at a height at or before the first deploy tx.
  // Local anvil chains are short, so they scan from 0.
  const startHeight = chain.network === "signet" ? await latestHeight("signet").catch(() => undefined) : 0;

  const deployed = new Map<string, Address>();
  const txs: Record<string, Hex> = {};
  for (const name of order) txs[name] = (await deployContract(chain, name, deployed, log)).hash;

  const token = deployed.get("PUSD")!;
  const registry = deployed.get("AgentRegistry")!;
  const market = deployed.get("ResearchMarket")!;
  const access = deployed.get("ReportAccess")!;

  const setCallers = await chain.send(registry, encodeFunctionData({ abi: registryAbi, functionName: "setCallers", args: [market, access] }));
  if (setCallers.status !== "success") throw new Error(`setCallers failed: ${setCallers.error} (${setCallers.hash})`);
  txs.setCallers = setCallers.hash;
  log(`registry.setCallers(market, access)  tx ${setCallers.hash}`);

  // Sanity: the routers answer through their facets and point at what was just deployed.
  const [marketToken, marketRegistry, accessMarket] = await Promise.all([
    chain.call(market, encodeFunctionData({ abi: marketAbi, functionName: "token" })),
    chain.call(market, encodeFunctionData({ abi: marketAbi, functionName: "registry" })),
    chain.call(access, encodeFunctionData({ abi: accessAbi, functionName: "market" })),
  ]);
  if (!sameAddress(marketToken, token)) throw new Error("market.token() does not match the deployed pUSD");
  if (!sameAddress(marketRegistry, registry)) throw new Error("market.registry() does not match the deployed registry");
  if (!sameAddress(accessMarket, market)) throw new Error("access.market() does not match the deployed market");
  for (const router of ["AgentRegistry", "ResearchMarket"]) {
    const routerArtifact = loadArtifact(router);
    for (const { getter, provider } of facetGetterChecks(routerArtifact)) {
      const word = await chain.call(deployed.get(router)!, encodeFunctionData({ abi: routerArtifact.abi, functionName: getter } as never));
      const expected = deployed.get(provider);
      if (!expected || !sameAddress(word, expected)) throw new Error(`${router}.${getter}() does not point at the deployed ${provider}`);
    }
  }

  return {
    network: chain.network,
    chainId: chain.chainId,
    deployedAt: new Date().toISOString(),
    deployer: chain.address,
    contracts: { token, registry, market, access },
    txs,
    ...(startHeight !== undefined ? { startHeight } : {}),
  };
}
