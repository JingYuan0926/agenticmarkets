/**
 * Event log reader: every Parallax event with the transaction that emitted it, so the UIs can link
 * each on-chain step to the explorer. Browser-safe (plain fetch + viem decoding).
 *
 * Signet: the Tachi daemon's `GET /tachi_evmLogs?address=&from_height=&to_height=` (CORS open), paged
 * in windows of at most 2000 blocks from `deployment.startHeight` to `tachi_nodeInfo.latest_block_height`.
 * Local anvil: viem `getLogs` over the same three contracts.
 *
 * One incremental scan per deployment is cached in memory: a later call rescans only the blocks after
 * the last scanned height, so polling is cheap. Block times (`time`) are read once per height.
 *
 * Nothing is invented: a step with no matching log has no hash. Reverted transactions emit no logs;
 * `fetchRefusedPurchases` finds refused report purchases through the daemon's per-address tx listing.
 */
import { createPublicClient, decodeErrorResult, decodeEventLog, decodeFunctionData, formatUnits, http, type Abi, type Address, type Hex } from "viem";
import { accessAbi, marketAbi, parallaxAbis, registryAbi } from "./abi";
import { NETWORKS } from "./config";
import { PUSD_DECIMALS, type Deployment, type ParallaxNetwork } from "./types";

export type ContractRole = "market" | "access" | "registry";

export type ParallaxEventKind =
  | "QuestionCreated"
  | "Committed"
  | "Revealed"
  | "Revised"
  | "Critiqued"
  | "Voted"
  | "Challenged"
  | "ChallengeResponded"
  | "Finalized"
  | "Cancelled"
  | "StakeReturned"
  | "AccessPurchased"
  | "AgentRegistered"
  | "AgentUpdated"
  | "SpendLimitSet"
  | "AgentSpent"
  | "CallersSet";

export interface ParallaxEvent {
  kind: ParallaxEventKind;
  contract: ContractRole;
  questionId?: string;
  /** Submission index (Committed/Revealed/Revised/Voted/StakeReturned/ChallengeResponded; winner for Challenged/Finalized). */
  index?: number;
  /** Critiqued: critic and target submission indexes. */
  from?: number;
  target?: number;
  agentId?: string;
  buyer?: Address;
  funder?: Address;
  owner?: Address;
  operator?: Address;
  payee?: Address;
  /** pUSD base units: AccessPurchased price, Finalized payout, QuestionCreated bounty, StakeReturned/Cancelled amount, SpendLimitSet limit. */
  amount?: bigint;
  toFunder?: bigint;
  approvedByFunder?: boolean;
  ranking?: number[];
  verdict?: string;
  confidenceBps?: number;
  /** commitment / reportHash / critiqueHash / reasonHash. */
  hash?: Hex;
  uri?: string;
  name?: string;
  text?: string;
  /** 0x-prefixed lower-case tx hash. */
  txHash: Hex;
  height: number;
  txIndex: number;
  logIndex: number;
  /** Block time in unix seconds; set by fetchQuestionEvents (undefined when the header could not be read). */
  time?: number;
}

/** A report purchase the contracts refused (reverted tx: it emitted no log). */
export interface RefusedPurchase {
  questionId: string;
  buyer: Address;
  txHash: Hex;
  height: number;
  time?: number;
  /** Decoded custom error name, e.g. "SpendLimitExceeded". */
  error: string;
  agentId?: string;
  price?: bigint;
  limit?: bigint;
}

const WINDOW = 2000;
const POOL = 4;
const MIN_RESCAN_MS = 2_500;

const ABI_OF: Record<ContractRole, Abi> = { market: marketAbi as Abi, access: accessAbi as Abi, registry: registryAbi as Abi };

const hex0x = (h: string) => (h.startsWith("0x") || h.startsWith("0X") ? `0x${h.slice(2)}` : `0x${h}`).toLowerCase() as Hex;
const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v));
const num = (v: unknown) => (v === undefined || v === null ? undefined : Number(v));

interface RawLog {
  address: string;
  topics: string[];
  data: string;
  txHash: string;
  height: number;
  txIndex: number;
  logIndex: number;
}

function toEvent(role: ContractRole, log: RawLog): ParallaxEvent | null {
  let decoded: { eventName: string; args: Record<string, unknown> };
  try {
    decoded = decodeEventLog({ abi: ABI_OF[role], data: hex0x(log.data), topics: log.topics.map(hex0x) as [Hex, ...Hex[]] }) as never;
  } catch {
    return null; // not one of ours (or an unknown version): skip rather than guess
  }
  const a = decoded.args ?? {};
  const base = { kind: decoded.eventName as ParallaxEventKind, contract: role, txHash: hex0x(log.txHash), height: log.height, txIndex: log.txIndex, logIndex: log.logIndex };
  const q = str(a.questionId);
  switch (decoded.eventName) {
    case "QuestionCreated":
      return { ...base, questionId: q, funder: a.funder as Address, amount: a.bounty as bigint, text: a.question as string };
    case "Committed":
      return { ...base, questionId: q, index: num(a.index), agentId: str(a.agentId), hash: a.commitment as Hex };
    case "Revealed":
    case "Revised":
      return { ...base, questionId: q, index: num(a.index), hash: a.reportHash as Hex, uri: a.reportURI as string, verdict: a.verdict as string, confidenceBps: num(a.confidenceBps) };
    case "Critiqued":
      return { ...base, questionId: q, from: num(a.fromIndex), target: num(a.targetIndex), hash: a.critiqueHash as Hex, uri: a.critiqueURI as string };
    case "Voted":
      return { ...base, questionId: q, index: num(a.index), ranking: ((a.ranking as readonly number[]) ?? []).map(Number) };
    case "Challenged":
      return { ...base, questionId: q, index: num(a.winnerIndex), hash: a.reasonHash as Hex, uri: a.reasonURI as string };
    case "ChallengeResponded":
      return { ...base, questionId: q, index: num(a.index), hash: a.reportHash as Hex, uri: a.reportURI as string, verdict: a.verdict as string };
    case "Finalized":
      return { ...base, questionId: q, index: num(a.winnerIndex), agentId: str(a.winnerAgentId), payee: a.payee as Address, amount: a.payout as bigint, approvedByFunder: a.approvedByFunder as boolean };
    case "Cancelled":
      return { ...base, questionId: q, amount: a.refunded as bigint };
    case "StakeReturned":
      return { ...base, questionId: q, index: num(a.index), amount: a.amount as bigint };
    case "AccessPurchased":
      return { ...base, questionId: q, buyer: a.buyer as Address, agentId: str(a.agentId), amount: a.price as bigint, toFunder: a.toFunder as bigint };
    case "AgentRegistered":
      return { ...base, agentId: str(a.agentId), owner: a.owner as Address, operator: a.operator as Address, name: a.name as string, text: a.tags as string };
    case "AgentUpdated":
      return { ...base, agentId: str(a.agentId), text: a.tags as string };
    case "SpendLimitSet":
      return { ...base, agentId: str(a.agentId), amount: a.limit as bigint };
    case "AgentSpent":
      return { ...base, agentId: str(a.agentId), amount: a.amount as bigint };
    case "CallersSet":
      return base;
    default:
      return null;
  }
}

const byChainOrder = (x: ParallaxEvent, y: ParallaxEvent) => x.height - y.height || x.txIndex - y.txIndex || x.logIndex - y.logIndex;

// ── transport ─────────────────────────────────────────────────────────────────

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 160)}`);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(text.slice(0, 160) || "invalid JSON");
  }
}

const signetUrl = (path: string) => `${NETWORKS.signet.rpcUrl.replace(/\/$/, "")}/${path}`;

const localClients = new Map<string, ReturnType<typeof createPublicClient>>();
function localClient() {
  const url = NETWORKS.local.rpcUrl;
  let c = localClients.get(url);
  if (!c) {
    c = createPublicClient({ transport: http(url) });
    localClients.set(url, c);
  }
  return c;
}

/** Latest block height of `network` (signet: tachi_nodeInfo; local: eth_blockNumber). */
export async function latestHeight(network: ParallaxNetwork): Promise<number> {
  if (network === "local") return Number(await localClient().getBlockNumber());
  const info = await getJson<{ latest_block_height: number }>(signetUrl("tachi_nodeInfo"));
  return Number(info.latest_block_height);
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

interface DaemonLog {
  log_index: number;
  address: string;
  topics: string[];
  data: string;
  tx_hash: string;
  height: number;
  tx_index: number;
}

/** All logs of `address` in [from, to] (inclusive), following `truncated`/`scanned_to` inside each window. */
async function signetLogs(address: Address, from: number, to: number): Promise<RawLog[]> {
  const windows: [number, number][] = [];
  for (let start = from; start <= to; start += WINDOW) windows.push([start, Math.min(to, start + WINDOW - 1)]);
  const chunks = await pool(windows, POOL, async ([start, end]) => {
    const out: RawLog[] = [];
    let cursor = start;
    while (cursor <= end) {
      const url = signetUrl(`tachi_evmLogs?address=${address}&from_height=${cursor}&to_height=${end}`);
      const res = await getJson<{ logs: DaemonLog[]; scanned_to: number; truncated: boolean }>(url);
      for (const l of res.logs ?? []) {
        out.push({ address: l.address, topics: l.topics, data: l.data, txHash: l.tx_hash, height: l.height, txIndex: l.tx_index, logIndex: l.log_index });
      }
      if (!res.truncated) break;
      const scanned = Number(res.scanned_to);
      if (!(scanned >= cursor)) throw new Error(`tachi_evmLogs made no progress at height ${cursor}`);
      cursor = scanned + 1;
    }
    return out;
  });
  return chunks.flat();
}

async function localLogs(addresses: Address[], from: number, to: number): Promise<{ address: string; log: RawLog }[]> {
  const logs = await localClient().getLogs({ address: addresses, fromBlock: BigInt(from), toBlock: BigInt(to) });
  return logs.map((l) => ({
    address: l.address,
    log: {
      address: l.address,
      topics: l.topics as string[],
      data: l.data,
      txHash: l.transactionHash ?? "0x",
      height: Number(l.blockNumber ?? 0),
      txIndex: Number(l.transactionIndex ?? 0),
      logIndex: Number(l.logIndex ?? 0),
    },
  }));
}

// ── deployment scan (cached) ──────────────────────────────────────────────────

interface Scan {
  scannedTo: number;
  events: ParallaxEvent[];
  at: number;
  inflight: Promise<ParallaxEvent[]> | null;
}
const scans = new Map<string, Scan>();
const scanKey = (d: Deployment) => `${d.network}:${d.contracts.market.toLowerCase()}`;

function rolesOf(d: Deployment): [ContractRole, Address][] {
  return [
    ["market", d.contracts.market],
    ["access", d.contracts.access],
    ["registry", d.contracts.registry],
  ];
}

async function scanRange(d: Deployment, from: number, to: number): Promise<ParallaxEvent[]> {
  const roles = rolesOf(d);
  if (d.network === "local") {
    const roleOf = new Map(roles.map(([r, a]) => [a.toLowerCase(), r]));
    const logs = await localLogs(roles.map(([, a]) => a), from, to);
    return logs.flatMap(({ address, log }) => {
      const role = roleOf.get(address.toLowerCase());
      const e = role ? toEvent(role, log) : null;
      return e ? [e] : [];
    });
  }
  const perRole = await Promise.all(roles.map(async ([role, address]) => (await signetLogs(address, from, to)).map((l) => toEvent(role, l))));
  return perRole.flat().filter((e): e is ParallaxEvent => e !== null);
}

/**
 * Every event of the deployment's market, access and registry contracts, in chain order.
 * Cached: concurrent callers share one scan, and later calls only scan blocks after the last one.
 * Throws when the node cannot be read (the cached events are kept for the next attempt).
 */
export async function fetchDeploymentEvents(deployment: Deployment): Promise<ParallaxEvent[]> {
  const key = scanKey(deployment);
  let s = scans.get(key);
  if (!s) {
    s = { scannedTo: Math.max(0, (deployment.startHeight ?? 0) - 1), events: [], at: 0, inflight: null };
    scans.set(key, s);
  }
  const scan = s;
  if (scan.inflight) return scan.inflight;
  if (Date.now() - scan.at < MIN_RESCAN_MS) return scan.events;
  scan.inflight = (async () => {
    try {
      const latest = await latestHeight(deployment.network);
      if (latest > scan.scannedTo) {
        const found = await scanRange(deployment, scan.scannedTo + 1, latest);
        const seen = new Set(scan.events.map((e) => `${e.txHash}:${e.logIndex}`));
        const fresh = found.filter((e) => !seen.has(`${e.txHash}:${e.logIndex}`));
        scan.events = fresh.length ? [...scan.events, ...fresh].sort(byChainOrder) : scan.events;
        scan.scannedTo = latest;
      }
      scan.at = Date.now();
      return scan.events;
    } finally {
      scan.inflight = null;
    }
  })();
  return scan.inflight;
}

// ── block times ───────────────────────────────────────────────────────────────

const blockTimes = new Map<string, number>();

async function blockTime(network: ParallaxNetwork, height: number): Promise<number | undefined> {
  const key = `${network}:${height}`;
  const cached = blockTimes.get(key);
  if (cached !== undefined) return cached;
  try {
    const t =
      network === "local"
        ? Number((await localClient().getBlock({ blockNumber: BigInt(height) })).timestamp)
        : Number((await getJson<{ time: number }>(signetUrl(`tachi_getBlockHeader?height=${height}`))).time);
    if (Number.isFinite(t) && t > 0) blockTimes.set(key, t);
    return Number.isFinite(t) && t > 0 ? t : undefined;
  } catch {
    return undefined;
  }
}

async function withTimes<T extends { height: number; time?: number }>(network: ParallaxNetwork, items: T[]): Promise<T[]> {
  const heights = [...new Set(items.map((e) => e.height))];
  await pool(heights, 6, (h) => blockTime(network, h));
  return items.map((e) => ({ ...e, time: blockTimes.get(`${network}:${e.height}`) ?? e.time }));
}

/** The events of one question (market + access), in chain order, with block times. */
export async function fetchQuestionEvents(deployment: Deployment, questionId: bigint | string | number): Promise<ParallaxEvent[]> {
  const id = String(questionId);
  const all = await fetchDeploymentEvents(deployment);
  return withTimes(deployment.network, all.filter((e) => e.questionId === id));
}

/** agentId → its AgentRegistered event (name, owner, operator and the registration tx). */
export function registrations(events: ParallaxEvent[]): Map<string, ParallaxEvent> {
  const out = new Map<string, ParallaxEvent>();
  for (const e of events) if (e.kind === "AgentRegistered" && e.agentId) out.set(e.agentId, e);
  return out;
}

// ── refused purchases (signet only) ───────────────────────────────────────────

interface Receipt {
  tx_hash: string;
  height: number;
  block_time?: number;
  from?: string;
  bitcoin_address?: string;
  to?: string;
  status: number;
  return_data?: string;
}

const receipts = new Map<string, Receipt | null>();
async function receipt(hash: string): Promise<Receipt | null> {
  const h = hash.replace(/^0x/i, "").toLowerCase();
  if (receipts.has(h)) return receipts.get(h) ?? null;
  try {
    const r = await getJson<Receipt>(signetUrl(`tachi_evmReceipt?hash=${h}`));
    receipts.set(h, r);
    return r;
  } catch {
    return null; // not cached: retried next time
  }
}

const rawTxs = new Map<string, string | null>();
async function rawTxHex(hash: string): Promise<string | null> {
  const h = hash.replace(/^0x/i, "").toLowerCase();
  if (rawTxs.has(h)) return rawTxs.get(h) ?? null;
  try {
    const t = await getJson<{ hex?: string }>(signetUrl(`tachi_tx?hash=${h}`));
    const hex = typeof t.hex === "string" ? t.hex.toLowerCase() : null;
    rawTxs.set(h, hex);
    return hex;
  } catch {
    return null;
  }
}

/**
 * The calldata of a TxCall to `to`: in the raw Tachi tx the call target (20 bytes) is followed by a
 * 4-byte length and the calldata. Returns null when the layout does not match.
 */
function calldataTo(rawHex: string, to: Address): Hex | null {
  const at = rawHex.indexOf(to.slice(2).toLowerCase());
  if (at < 0) return null;
  const lenAt = at + 40;
  const len = parseInt(rawHex.slice(lenAt, lenAt + 8), 16);
  if (!Number.isFinite(len) || len < 4 || len > 4096) return null;
  const data = rawHex.slice(lenAt + 8, lenAt + 8 + len * 2);
  return data.length === len * 2 ? (`0x${data}` as Hex) : null;
}

const refusedCache = new Map<string, { at: number; value: RefusedPurchase[]; inflight: Promise<RefusedPurchase[]> | null }>();
const REFUSED_TTL_MS = 30_000;

/**
 * Report purchases that reverted (e.g. an agent's SpendLimitExceeded), found honestly from the chain:
 * for each agent that bought a report from this deployment, list its Tachi transactions, keep the
 * reverted calls to ReportAccess.buy and decode their revert data and calldata. Best effort (signet
 * only, at most the daemon's first page of each buyer's transactions); errors give [].
 */
export async function fetchRefusedPurchases(deployment: Deployment): Promise<RefusedPurchase[]> {
  if (deployment.network !== "signet") return [];
  const key = scanKey(deployment);
  let c = refusedCache.get(key);
  if (!c) {
    c = { at: 0, value: [], inflight: null };
    refusedCache.set(key, c);
  }
  const cache = c;
  if (cache.inflight) return cache.inflight;
  if (Date.now() - cache.at < REFUSED_TTL_MS) return cache.value;
  cache.inflight = (async () => {
    try {
      const events = await fetchDeploymentEvents(deployment);
      const known = new Set(events.map((e) => e.txHash.slice(2)));
      const access = deployment.contracts.access.toLowerCase();
      const startHeight = deployment.startHeight ?? 0;
      // One purchase tx per agent buyer: its receipt carries the buyer's tb1p… address.
      const buyers = new Map<string, ParallaxEvent>();
      for (const e of events) if (e.kind === "AccessPurchased" && e.buyer && e.agentId && e.agentId !== "0") buyers.set(e.buyer.toLowerCase(), e);
      const found: RefusedPurchase[] = [];
      await pool([...buyers.values()], 2, async (purchase) => {
        const r = await receipt(purchase.txHash);
        if (!r?.bitcoin_address) return;
        const list = await getJson<{ transactions?: { tx_hash: string; type: string; height: number }[] }>(signetUrl(`tachi_addressTransactions?address=${r.bitcoin_address}`)).catch(() => null);
        const candidates = (list?.transactions ?? []).filter((t) => t.type === "evm_call" && t.height >= startHeight && !known.has(t.tx_hash.toLowerCase()));
        await pool(candidates, 3, async (t) => {
          const rc = await receipt(t.tx_hash);
          if (!rc || rc.status !== 0 || (rc.to ?? "").toLowerCase() !== access) return;
          const raw = await rawTxHex(t.tx_hash);
          const data = raw ? calldataTo(raw, deployment.contracts.access) : null;
          if (!data) return;
          let questionId: string;
          try {
            const call = decodeFunctionData({ abi: accessAbi, data });
            if (call.functionName !== "buy") return;
            questionId = String((call.args as readonly unknown[])[0]);
          } catch {
            return;
          }
          let error = "reverted";
          let agentId: string | undefined;
          let price: bigint | undefined;
          let limit: bigint | undefined;
          if (rc.return_data && rc.return_data !== "0x") {
            try {
              const err = decodeErrorResult({ abi: parallaxAbis, data: hex0x(rc.return_data) });
              error = err.errorName;
              const args = (err.args ?? []) as readonly unknown[];
              if (err.errorName === "SpendLimitExceeded") {
                agentId = String(args[0]);
                price = args[1] as bigint;
                limit = args[2] as bigint;
              } else if (err.errorName === "PriceAboveMax") {
                price = args[0] as bigint;
              }
            } catch {
              error = `reverted ${rc.return_data.slice(0, 10)}`;
            }
          }
          found.push({ questionId, buyer: (rc.from ?? purchase.buyer) as Address, txHash: hex0x(rc.tx_hash), height: rc.height, time: rc.block_time, error, agentId, price, limit });
        });
      });
      cache.value = found.sort((x, y) => x.height - y.height);
      cache.at = Date.now();
      return cache.value;
    } catch {
      cache.at = Date.now();
      return cache.value;
    } finally {
      cache.inflight = null;
    }
  })();
  return cache.inflight;
}

// ── display text (shared by both UIs) ─────────────────────────────────────────

const clipText = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const pusdText = (v: bigint | undefined) => `${formatUnits(v ?? BigInt(0), PUSD_DECIMALS)} pUSD`;

/**
 * One line describing an event. `nameOfIndex` names a submission index (via its Committed agentId),
 * `nameOfAgent` an agent id, `nameOfAddress` an address (e.g. "funder").
 */
export function describeEvent(
  e: ParallaxEvent,
  names: { index: (i: number | undefined) => string; agent: (id: string | undefined) => string; address?: (a: string | undefined) => string },
): string {
  const who = names.address ?? ((a: string | undefined) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "?"));
  const v = (text: string | undefined) => `“${clipText(text ?? "", 160)}”`;
  const conf = e.confidenceBps !== undefined ? ` (${(e.confidenceBps / 100).toFixed(0)}%)` : "";
  switch (e.kind) {
    case "QuestionCreated":
      return `Question created by ${who(e.funder)}; ${pusdText(e.amount)} bounty escrowed`;
    case "Committed":
      return `${names.agent(e.agentId)} committed a sealed answer and staked`;
    case "Revealed":
      return `${names.index(e.index)} revealed: ${v(e.verdict)}${conf}`;
    case "Revised":
      return `${names.index(e.index)} revised: ${v(e.verdict)}${conf}`;
    case "Critiqued":
      return `${names.index(e.from)} critiqued ${names.index(e.target)}`;
    case "Voted":
      return `${names.index(e.index)} voted: ${(e.ranking ?? []).map((i) => names.index(i)).join(" > ")}`;
    case "Challenged":
      return `Funder challenged the winner (${names.index(e.index)})`;
    case "ChallengeResponded":
      return `${names.index(e.index)} answered the challenge: ${v(e.verdict)}`;
    case "Finalized":
      return e.agentId && e.agentId !== "0"
        ? `${e.approvedByFunder ? "Funder approved; " : "Finalized; "}${pusdText(e.amount)} paid to ${names.agent(e.agentId)}’s owner`
        : `Finalized with no winner; ${pusdText(e.amount)} returned to ${who(e.payee)}`;
    case "Cancelled":
      return `Cancelled; ${pusdText(e.amount)} refunded`;
    case "StakeReturned":
      return `Stake of ${pusdText(e.amount)} returned to ${names.index(e.index)}`;
    case "AccessPurchased":
      return `${e.agentId && e.agentId !== "0" ? names.agent(e.agentId) : who(e.buyer)} bought the report for ${pusdText(e.amount)} (x402)`;
    case "AgentRegistered":
      return `Agent #${e.agentId} “${e.name ?? ""}” registered`;
    case "AgentUpdated":
      return `Agent #${e.agentId} updated`;
    case "SpendLimitSet":
      return `${names.agent(e.agentId)} spend limit set to ${pusdText(e.amount)}`;
    case "AgentSpent":
      return `${names.agent(e.agentId)} spent ${pusdText(e.amount)}`;
    case "CallersSet":
      return "Registry callers set";
  }
}
