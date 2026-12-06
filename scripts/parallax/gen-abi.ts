/**
 * Builds the contracts and writes src/lib/parallax/abi.ts (`as const` ABIs for viem).
 *
 *   npm run parallax:abi              # forge build (retrying while sources are mid-edit), then generate
 *   npm run parallax:abi -- --no-build
 *
 * The registry and market are delegatecall routers over facets (Tachi's 1,000,000 gas cap also bounds
 * contract creation), so each exported ABI merges the *Admin interface, the router and its facets —
 * which also brings in every custom/OpenZeppelin error they can revert with. If nothing concrete has
 * been built, the IParallax interface artifact plus known admin fragments is used and the file says so.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { erc20Abi, type Abi } from "viem";

const ROOT = path.resolve(__dirname, "../..");
const CONTRACTS_DIR = path.join(ROOT, "contracts");
const OUT_DIR = path.join(CONTRACTS_DIR, "out");
const ABI_FILE = path.join(ROOT, "src/lib/parallax/abi.ts");

const BUILD_ATTEMPTS = 6;
const BUILD_RETRY_MS = 20_000;

type AbiItem = Abi[number];

interface Target {
  exportName: string;
  /**
   * Artifacts whose ABIs are merged (constructors dropped). The registry and the market are
   * delegatecall routers, so their served ABI is the *Admin interface plus every facet.
   */
  sources: (string | RegExp)[];
  /** Used when none of `sources` has been built yet. */
  fallback: { artifacts: string[]; extras: AbiItem[] };
}

const MINT_FRAGMENT: AbiItem = {
  type: "function",
  name: "mint",
  stateMutability: "nonpayable",
  inputs: [
    { name: "to", type: "address" },
    { name: "amount", type: "uint256" },
  ],
  outputs: [],
};

const SET_CALLERS_FRAGMENT: AbiItem = {
  type: "function",
  name: "setCallers",
  stateMutability: "nonpayable",
  inputs: [
    { name: "market", type: "address" },
    { name: "reportAccess", type: "address" },
  ],
  outputs: [],
};

const TARGETS: Target[] = [
  { exportName: "pusdAbi", sources: ["PUSD"], fallback: { artifacts: [], extras: [...(erc20Abi as readonly AbiItem[]), MINT_FRAGMENT] } },
  {
    exportName: "registryAbi",
    sources: ["IAgentRegistryAdmin", "AgentRegistry", /^Registry\w+Facet$/],
    fallback: { artifacts: ["IAgentRegistry"], extras: [SET_CALLERS_FRAGMENT] },
  },
  {
    exportName: "marketAbi",
    sources: ["IResearchMarketAdmin", "ResearchMarket", /^Market\w+Facet$/],
    fallback: { artifacts: ["IResearchMarket"], extras: [] },
  },
  { exportName: "accessAbi", sources: ["IReportAccess", "ReportAccess"], fallback: { artifacts: ["IReportAccess"], extras: [] } },
];

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function forgeBinary(): string {
  const local = path.join(homedir(), ".foundry/bin/forge");
  return existsSync(local) ? local : "forge";
}

async function buildContracts(): Promise<boolean> {
  for (let attempt = 1; attempt <= BUILD_ATTEMPTS; attempt++) {
    try {
      execFileSync(forgeBinary(), ["build"], { cwd: CONTRACTS_DIR, stdio: ["ignore", "pipe", "pipe"] });
      console.log(`forge build ok (attempt ${attempt})`);
      return true;
    } catch (err) {
      const e = err as { stdout?: Buffer; stderr?: Buffer };
      const output = `${e.stdout?.toString() ?? ""}${e.stderr?.toString() ?? ""}`.trim();
      console.warn(`forge build failed (attempt ${attempt}/${BUILD_ATTEMPTS}):\n${output.split("\n").slice(-15).join("\n")}`);
      if (attempt < BUILD_ATTEMPTS) await sleep(BUILD_RETRY_MS);
    }
  }
  return false;
}

/** Every forge artifact in contracts/out by contract name (out/<File>.sol/<Contract>.json). */
function indexArtifacts(): Map<string, { abi: AbiItem[] }> {
  const index = new Map<string, { abi: AbiItem[] }>();
  if (!existsSync(OUT_DIR)) return index;
  for (const dir of readdirSync(OUT_DIR)) {
    if (dir === "build-info") continue;
    const full = path.join(OUT_DIR, dir);
    if (!statSync(full).isDirectory()) continue;
    for (const file of readdirSync(full)) {
      if (!file.endsWith(".json")) continue;
      const name = file.slice(0, -".json".length);
      if (index.has(name)) continue;
      const artifact = JSON.parse(readFileSync(path.join(full, file), "utf8")) as {
        abi: AbiItem[];
        metadata?: { settings?: { compilationTarget?: Record<string, string> } };
      };
      // forge keeps artifacts of deleted sources; skip anything whose source file is gone.
      const source = Object.keys(artifact.metadata?.settings?.compilationTarget ?? {})[0];
      if (source && !existsSync(path.join(CONTRACTS_DIR, source)) && !existsSync(path.join(ROOT, "node_modules", source))) continue;
      index.set(name, artifact);
    }
  }
  return index;
}

function itemKey(item: AbiItem): string {
  if (item.type === "constructor" || item.type === "fallback" || item.type === "receive") return item.type;
  const inputs = "inputs" in item ? item.inputs.map((i) => i.type).join(",") : "";
  return `${item.type}:${item.name}(${inputs})`;
}

function mergeAbis(...abis: AbiItem[][]): AbiItem[] {
  const seen = new Set<string>();
  const merged: AbiItem[] = [];
  for (const abi of abis) {
    for (const item of abi) {
      // Constructors are irrelevant for calls (deploy.ts reads bytecode + constructor from the artifacts).
      if (item.type === "constructor") continue;
      const key = itemKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

async function main() {
  const skipBuild = process.argv.includes("--no-build");
  if (!skipBuild) {
    const built = await buildContracts();
    if (!built) console.warn("forge build never succeeded; generating from the artifacts already in contracts/out");
  }

  const artifacts = indexArtifacts();
  const notes: string[] = [];
  const sections: string[] = [];

  for (const target of TARGETS) {
    const names = [...artifacts.keys()].sort();
    const found = target.sources.flatMap((source) =>
      typeof source === "string" ? (artifacts.has(source) ? [source] : []) : names.filter((name) => source.test(name)),
    );
    let abi: AbiItem[];
    if (found.length) {
      abi = mergeAbis(...found.map((name) => artifacts.get(name)!.abi));
      notes.push(`${target.exportName}: ${found.join(" + ")}`);
      const missing = target.sources.filter((source) => typeof source === "string" && !artifacts.has(source));
      if (missing.length) notes.push(`  (not built: ${missing.join(", ")})`);
    } else {
      const fallback = target.fallback.artifacts.filter((name) => artifacts.has(name));
      if (fallback.length !== target.fallback.artifacts.length) {
        throw new Error(`No artifacts for ${target.exportName}: none of ${[...target.sources, ...target.fallback.artifacts].join(", ")} built`);
      }
      abi = mergeAbis(...fallback.map((name) => artifacts.get(name)!.abi), target.fallback.extras);
      notes.push(`${target.exportName}: FALLBACK ${fallback.join(" + ") || "viem erc20Abi"} + known admin fragments`);
    }
    sections.push(`export const ${target.exportName} = ${JSON.stringify(abi, null, 2)} as const;\n`);
  }

  const header = [
    "// Generated by scripts/parallax/gen-abi.ts from contracts/out. Do not edit by hand:",
    "// run `npm run parallax:abi` after changing the contracts.",
    "//",
    ...notes.map((n) => `// ${n}`),
    "",
  ].join("\n");

  const footer = [
    "/** Every Parallax ABI together, for decoding custom errors and events from any of the contracts. */",
    "export const parallaxAbis = [...pusdAbi, ...registryAbi, ...marketAbi, ...accessAbi] as const;",
    "",
  ].join("\n");

  writeFileSync(ABI_FILE, `${header}\n${sections.join("\n")}\n${footer}`);
  console.log(`wrote ${path.relative(ROOT, ABI_FILE)}`);
  for (const n of notes) console.log(`  ${n}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
