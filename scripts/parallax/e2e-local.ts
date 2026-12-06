/**
 * Parallax local end-to-end run: real contracts on a private anvil, the real report-server
 * handlers behind an in-process HTTP server, and the real agent runner (scripted provider)
 * driven pass by pass, with chain time moved by evm_increaseTime.
 *
 *   npm run parallax:e2e            # needs contracts/out (npm run contracts:build) and ~/.foundry/bin/anvil
 *   npm run parallax:e2e -- --keep  # keep the temp folder (documents, agent state, saved reports)
 *
 * Nothing in the repo is written: the deployment stays in memory, documents and agent state go to a
 * temp folder, and anvil runs on a free port that is killed at the end. Exit code 1 on any failed check.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { decodeEventLog, encodeFunctionData, isAddressEqual, parseEther, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { AgentStateStore } from "../../agents/state";
import { parseAgentConfig, type AgentConfig } from "../../agents/config";
import { createProvider } from "../../agents/llm";
import type { AgentLogger } from "../../agents/log";
import { readReport, SpendLimitRejectedError, type ReportFetcher } from "../../agents/reader";
import { AgentRunner, fmtPusd } from "../../agents/runner";
import { accessAbi, marketAbi } from "../../src/lib/parallax/abi";
import { ANVIL_DEFAULT_KEYS, LocalChainClient } from "../../src/lib/parallax/chain";
import { ParallaxClient } from "../../src/lib/parallax/client";
import { hashDocument } from "../../src/lib/parallax/documents";
import { PARALLAX_AUTH_HEADER, PAYMENT_HEADER, PAYMENT_RESPONSE_HEADER, ParallaxHttp, ParallaxHttpError } from "../../src/lib/parallax/http";
import { createParallaxHandlers } from "../../src/lib/parallax/server/handlers";
import { HttpError, type ServerContext } from "../../src/lib/parallax/server/context";
import { DocumentStore } from "../../src/lib/parallax/server/store";
import { createSigner } from "../../src/lib/parallax/signer";
import {
  Phase,
  PHASE_NAMES,
  type AssembledReport,
  type ChallengeDoc,
  type CriteriaDoc,
  type Deployment,
  type SubmissionReport,
  type TxResult,
  type X402PaymentResponse,
} from "../../src/lib/parallax/types";
import { deployParallax } from "./deployer";

const KEEP = process.argv.includes("--keep");
const PUSD = (n: number) => BigInt(Math.round(n * 1_000_000));
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

// Demo economics: the reader agent's 50 pUSD limit rejects the 80 pUSD launch price and admits the
// next step (40). Two 40 pUSD sales cross the 60 pUSD bounty, so the second one is split.
const BOUNTY = PUSD(60);
const ENTRY_STAKE = PUSD(5);
const START_PRICE = PUSD(80);
const FLOOR_PRICE = PUSD(10);
const DECAY_BPS = 5000;
const STEP_SECONDS = 3600;
const READER_SPEND_LIMIT = "50";
const PHASE_SECONDS = 600;
const CORRECTION_WINDOW = 600;

// ── transcript ──────────────────────────────────────────────────────────────

let stepNo = 0;
function step(title: string): void {
  stepNo += 1;
  console.log(`\n${String(stepNo).padStart(2, " ")}. ${title}`);
}
function note(line: string): void {
  console.log(`    ${line}`);
}
function ok(line: string): void {
  console.log(`    ✔ ${line}`);
}
function short(hex: string): string {
  return `${hex.slice(0, 10)}…`;
}
function txLine(label: string, tx: TxResult): string {
  return `${label}: ${tx.status === "success" ? "ok" : `REVERTED (${tx.error ?? "?"})`} tx ${short(tx.hash)} gas ${tx.gasUsed}`;
}

function transcriptLogger(name: string): AgentLogger {
  const prefix = `    [${name}]`;
  const indent = (msg: string) => msg.replace(/\n/g, `\n${" ".repeat(prefix.length + 1)}`);
  return {
    info: (msg) => console.log(`${prefix} ${indent(msg)}`),
    warn: (msg) => console.log(`${prefix} WARN ${indent(msg)}`),
    error: (msg) => console.log(`${prefix} ERROR ${indent(msg)}`),
    tx: (action, tx) => console.log(`${prefix} ${txLine(action, tx)}`),
  };
}

// ── anvil ───────────────────────────────────────────────────────────────────

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

function anvilBinary(): string {
  const explicit = process.env.ANVIL_BIN?.trim();
  if (explicit) return explicit;
  const foundry = path.join(os.homedir(), ".foundry/bin/anvil");
  return existsSync(foundry) ? foundry : "anvil";
}

async function startAnvil(port: number): Promise<ChildProcess> {
  const child = spawn(anvilBinary(), ["--port", String(port), "--silent"], { stdio: "ignore" });
  const rpcUrl = `http://127.0.0.1:${port}`;
  const started = Date.now();
  for (;;) {
    if (child.exitCode !== null) throw new Error(`anvil exited with code ${child.exitCode}`);
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (res.ok) return child;
    } catch {
      // not listening yet
    }
    if (Date.now() - started > 15_000) {
      child.kill();
      throw new Error(`anvil did not start on ${rpcUrl}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}

// ── in-process report server ────────────────────────────────────────────────

interface RequestRecord {
  method: string;
  path: string;
  status: number;
  authed: boolean;
  paid: boolean;
  paymentResponse: boolean;
}

/** Serves the real handlers over real HTTP and records each request for the transcript/assertions. */
async function startReportServer(handlers: ReturnType<typeof createParallaxHandlers>): Promise<{ server: Server; baseUrl: string; log: RequestRecord[] }> {
  const log: RequestRecord[] = [];
  let baseUrl = "";
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const url = new URL(req.url ?? "/", baseUrl);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const request = new Request(url, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined });

      let response: Response;
      let m: RegExpMatchArray | null;
      if (req.method === "OPTIONS") response = handlers.options(request);
      else if (req.method === "POST" && url.pathname === "/api/parallax/documents") response = await handlers.uploadDocument(request);
      else if (req.method === "GET" && (m = url.pathname.match(/^\/api\/parallax\/documents\/([^/]+)$/))) response = await handlers.getDocument(request, m[1]);
      else if (req.method === "GET" && (m = url.pathname.match(/^\/api\/parallax\/questions\/([^/]+)\/report$/))) response = await handlers.getReport(request, m[1]);
      else response = new Response(JSON.stringify({ error: "not found" }), { status: 404 });

      log.push({
        method: req.method ?? "?",
        path: url.pathname,
        status: response.status,
        authed: headers.has(PARALLAX_AUTH_HEADER),
        paid: headers.has(PAYMENT_HEADER),
        paymentResponse: response.headers.has(PAYMENT_RESPONSE_HEADER),
      });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    })().catch((e: unknown) => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, baseUrl, log };
}

function describeReportRequests(records: RequestRecord[]): string[] {
  return records
    .filter((r) => r.path.endsWith("/report"))
    .map((r) => `GET ${r.path}${r.paid ? " +X-PAYMENT" : r.authed ? " +X-Parallax-Auth" : ""} → ${r.status}${r.paymentResponse ? " +X-PAYMENT-RESPONSE" : ""}`);
}

// ── actors ──────────────────────────────────────────────────────────────────

interface Actor {
  name: string;
  key: Hex;
  chain: LocalChainClient;
  client: ParallaxClient;
  http: ParallaxHttp;
  address: Address;
}

function actor(name: string, key: Hex, rpcUrl: string, deployment: Deployment, baseUrl: string): Actor {
  const chain = new LocalChainClient({ rpcUrl, secretKeyHex: key });
  const signer = createSigner("local", key);
  assert.ok(chain.address && isAddressEqual(chain.address, signer.address), `${name}: signer and chain client disagree on the address`);
  return { name, key, chain, client: new ParallaxClient(chain, deployment), http: new ParallaxHttp(baseUrl, "local", signer), address: signer.address };
}

interface Researcher extends Actor {
  config: AgentConfig;
  runner: AgentRunner;
  agentId: bigint;
  stance: "yes" | "no";
}

// ── main ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "parallax-e2e-"));
  let anvil: ChildProcess | undefined;
  let server: Server | undefined;
  const cleanup = () => {
    anvil?.kill();
    server?.close();
    if (!KEEP) rmSync(tmp, { recursive: true, force: true });
  };
  process.once("SIGINT", () => {
    cleanup();
    process.exit(130);
  });

  try {
    await run(tmp, (a) => (anvil = a), (s) => (server = s));
    console.log(`\nE2E PASSED${KEEP ? ` (artifacts kept in ${tmp})` : ""}`);
  } finally {
    cleanup();
  }
}

async function run(tmp: string, onAnvil: (a: ChildProcess) => void, onServer: (s: Server) => void): Promise<void> {
  // ── chain + deployment ──
  step("Start a private anvil and deploy Parallax");
  const port = await freePort();
  onAnvil(await startAnvil(port));
  const rpcUrl = `http://127.0.0.1:${port}`;
  note(`anvil on ${rpcUrl}`);
  const deployerChain = new LocalChainClient({ rpcUrl, secretKeyHex: ANVIL_DEFAULT_KEYS[0] });
  let contractsDeployed = 0;
  const deployment = await deployParallax(deployerChain, { log: (line) => line.startsWith("deployed ") && (contractsDeployed += 1) });
  note(`${contractsDeployed} contracts deployed (routers + facets), registry.setCallers done, wiring verified`);
  for (const [name, address] of Object.entries(deployment.contracts)) note(`${name.padEnd(8)} ${address}`);
  const admin = new ParallaxClient(deployerChain, deployment);

  // ── report server ──
  step("Start the report server (real handlers, in-process HTTP, temp data dir)");
  const store = new DocumentStore(path.join(tmp, "data"));
  const serverContext: ServerContext = {
    network: "local",
    x402Network: "local",
    deployment,
    client: new ParallaxClient(new LocalChainClient({ rpcUrl }), deployment),
  };
  const handlers = createParallaxHandlers({
    store,
    resolveContext: (network) => {
      if (network !== "local") throw new HttpError(503, `this E2E server only serves "local", not "${network}"`);
      return serverContext;
    },
  });
  const { server, baseUrl, log: requests } = await startReportServer(handlers);
  onServer(server);
  note(`report server on ${baseUrl}, documents in ${store.root}`);

  // ── keys + funding ──
  step("Create keys and fund them (100 ETH for gas, pUSD from the test token)");
  const funder = actor("funder", generatePrivateKey(), rpcUrl, deployment, baseUrl);
  const researcherSpecs = [
    { name: "skeptic", stance: "no" as const, verdict: "No — [scripted] the cited experiment factors a toy modulus, not RSA-2048.", counterEvidence: true, confidenceBps: 8200 },
    { name: "hunter", stance: "yes" as const, verdict: "Yes — [scripted] the paper's method scales to RSA-2048 on stated hardware.", counterEvidence: false, confidenceBps: 6500 },
    { name: "expert", stance: "no" as const, verdict: "No — [scripted] the resource estimate omits error correction overhead.", counterEvidence: true, confidenceBps: 7000 },
  ];
  const readerAgent = actor("reader-agent", generatePrivateKey(), rpcUrl, deployment, baseUrl);
  const reader2 = actor("reader-2", generatePrivateKey(), rpcUrl, deployment, baseUrl);
  const researcherActors = researcherSpecs.map((s) => actor(s.name, generatePrivateKey(), rpcUrl, deployment, baseUrl));
  for (const a of [funder, ...researcherActors, readerAgent, reader2]) {
    await deployerChain.setEthBalance(a.address, parseEther("100"));
  }
  await admin.mintPusd(funder.address, PUSD(1000));
  for (const a of researcherActors) await admin.mintPusd(a.address, PUSD(100));
  await admin.mintPusd(readerAgent.address, PUSD(100));
  await admin.mintPusd(reader2.address, PUSD(100));
  note(`funder ${funder.address}: ${fmtPusd(await admin.balanceOf(funder.address))}`);
  for (const a of [...researcherActors, readerAgent, reader2]) note(`${a.name.padEnd(12)} ${a.address}: ${fmtPusd(await admin.balanceOf(a.address))}`);

  // ── agents ──
  step("Register 3 researcher agents (scripted provider) and 1 reader agent with a small spend limit");
  const configFor = (name: string, extra: Record<string, unknown>): AgentConfig =>
    parseAgentConfig(
      {
        name,
        network: "local",
        keyEnv: `PARALLAX_E2E_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_KEY`,
        model: "scripted",
        provider: "scripted",
        serverUrl: baseUrl,
        persona: "E2E scripted agent",
        pollIntervalSec: 2,
        ...extra,
      },
      path.join(tmp, "configs", `${name}.json`),
    );

  const researchers: Researcher[] = [];
  for (const [i, spec] of researcherSpecs.entries()) {
    const a = researcherActors[i];
    const config = configFor(spec.name, {
      tags: ["cryptography", "security"],
      spendLimit: "50",
      maxPrice: "0",
      scripted: { verdict: spec.verdict, confidenceBps: spec.confidenceBps, counterEvidence: spec.counterEvidence },
    });
    const { agentId, tx } = await a.client.registerAgent({ operator: a.address, name: config.name, endpoint: config.endpoint, tags: config.tags.join(","), spendLimit: config.spendLimit });
    note(txLine(`register ${spec.name} → agent ${agentId}`, tx));
    const log = transcriptLogger(spec.name);
    const runner = new AgentRunner({
      config,
      client: a.client,
      docs: a.http,
      provider: createProvider(config, () => undefined),
      state: new AgentStateStore(config.name, path.join(tmp, "state")),
      log,
    });
    researchers.push({ ...a, config, runner, agentId, stance: spec.stance });
  }
  const readerConfig = configFor("reader-agent", { tags: ["reader"], spendLimit: READER_SPEND_LIMIT, maxPrice: "100" });
  const readerReg = await readerAgent.client.registerAgent({
    operator: readerAgent.address,
    name: readerConfig.name,
    endpoint: readerConfig.endpoint,
    tags: "reader",
    spendLimit: readerConfig.spendLimit,
  });
  note(txLine(`register reader-agent → agent ${readerReg.agentId} (spend limit ${fmtPusd(readerConfig.spendLimit)})`, readerReg.tx));
  assert.equal(await admin.agentCount(), BigInt(4));

  // ── question ──
  step("Funder publishes criteria and creates a question (demo deadlines, 10 min per phase)");
  const criteria: CriteriaDoc = {
    kind: "parallax.criteria",
    version: 1,
    question: "Does the cited paper demonstrate a practical break of RSA-2048?",
    evidenceRequirements: ["Cite the paper itself, not press coverage", "State the modulus size actually factored"],
    judgingCriteria: ["Primary sources over secondary coverage", "Calibrated confidence"],
    createdAt: new Date().toISOString(),
  };
  const criteriaRef = await funder.http.uploadDocument(criteria);
  note(`criteria ${short(criteriaRef.hash)} → ${criteriaRef.uri}`);
  const approval = await funder.client.ensureAllowance(deployment.contracts.market, BOUNTY);
  if (approval) note(txLine(`approve ${fmtPusd(BOUNTY)} bounty to the market`, approval));
  const t0 = await funder.chain.now();
  const deadline = (phases: number) => t0 + BigInt(PHASE_SECONDS * phases);
  const funderBalanceBeforeQuestion = await admin.balanceOf(funder.address);
  const created = await funder.client.createQuestion({
    question: criteria.question,
    criteriaURI: criteriaRef.uri,
    criteriaHash: criteriaRef.hash,
    tags: "cryptography,quantum",
    bounty: BOUNTY,
    entryStake: ENTRY_STAKE,
    commitDeadline: deadline(1),
    revealDeadline: deadline(2),
    reviewDeadline: deadline(3),
    voteDeadline: deadline(4),
    signoffDeadline: deadline(5),
    correctionWindow: CORRECTION_WINDOW,
    maxAgents: 8,
    access: { startPrice: START_PRICE, floorPrice: FLOOR_PRICE, decayBps: DECAY_BPS, stepSeconds: STEP_SECONDS, afterReimbursementTo: ZERO_ADDRESS },
  });
  const qid = created.questionId;
  note(txLine(`createQuestion → #${qid} (bounty ${fmtPusd(BOUNTY)}, stake ${fmtPusd(ENTRY_STAKE)})`, created.tx));
  assert.equal(await admin.balanceOf(funder.address), funderBalanceBeforeQuestion - BOUNTY, "bounty escrowed");
  assert.equal(await admin.currentPhase(qid), Phase.Commit);

  const question = () => admin.getQuestion(qid);
  const submissions = () => admin.getSubmissions(qid);
  const advanceTo = async (t: bigint, label: string) => {
    const now = await deployerChain.now();
    if (t > now) await deployerChain.advanceTime(t - now);
    note(`⏩ chain time → ${label} (phase ${PHASE_NAMES[await admin.currentPhase(qid)]})`);
  };
  const pass = async (label: string, who: Researcher[] = researchers) => {
    note(`-- agent pass: ${label} --`);
    for (const r of who) await r.runner.tick(qid);
  };

  // ── commit ──
  step("Commit: each agent researches, stores its salt, stakes and commits a hash");
  const stakeBalances = await Promise.all(researchers.map((r) => admin.balanceOf(r.address)));
  await pass("commit");
  await pass("commit (idempotent re-run)");
  let subs = await submissions();
  assert.equal(subs.length, 3, "three commitments");
  for (const [i, r] of researchers.entries()) {
    const sub = subs.find((s) => s.agentId === r.agentId);
    assert.ok(sub && !sub.revealed, `${r.name} committed and is not revealed yet`);
    assert.equal(await admin.balanceOf(r.address), stakeBalances[i] - ENTRY_STAKE, `${r.name} staked`);
    assert.equal((await admin.getAgent(r.agentId)).spent, ENTRY_STAKE, `${r.name}'s stake counts against its spend limit`);
  }
  ok("3 commitments on-chain, each staked 5 pUSD (charged to the agent's spend limit)");

  // ── reveal ──
  step("Reveal: agents upload reports and reveal (hash + salt must match the commitment)");
  await advanceTo(deadline(1), "commit deadline");
  await pass("reveal");
  subs = await submissions();
  for (const s of subs) {
    assert.ok(s.revealed, `submission ${s.index} revealed`);
    const doc = await funder.http.getDocument<SubmissionReport>(s.reportHash, qid.toString());
    assert.equal(hashDocument(doc), s.reportHash, "stored report hashes to the on-chain reportHash");
    note(`#${s.index} ${doc.agentName}: "${s.verdict}" (${s.confidenceBps / 100}%)`);
  }
  ok("all 3 revealed; the funder (a participant) can read every report, and each hashes to its on-chain reportHash");
  const originalHashes = subs.map((s) => s.reportHash);

  // ── review ──
  step("Review: critiques of every other submission, then revisions where critiques were major");
  await advanceTo(deadline(2), "reveal deadline");
  await pass("review 1");
  await pass("review 2");
  const critiques = await admin.getCritiques(qid);
  assert.equal(critiques.length, 6, "every agent critiqued both others");
  for (const c of critiques) {
    const doc = await funder.http.getDocument<{ points: { severity: string }[] }>(c.critiqueHash, qid.toString());
    note(`critique ${c.fromIndex}→${c.targetIndex}: ${doc.points.map((p) => p.severity).join(", ")}`);
  }
  subs = await submissions();
  const hunterIndex = subs.find((s) => s.agentId === researchers[1].agentId)!.index;
  const revised = subs.filter((s) => s.revisions > 0);
  assert.deepEqual(
    revised.map((s) => s.index),
    [hunterIndex],
    "only the agent that listed no counter-evidence (and drew major critiques) revised",
  );
  const revisedDoc = await funder.http.getDocument<SubmissionReport>(subs[hunterIndex].reportHash, qid.toString());
  assert.equal(revisedDoc.revises?.toLowerCase(), originalHashes[hunterIndex].toLowerCase(), "the revision points at the report it replaces");
  ok(`hunter (#${hunterIndex}) revised: "${revisedDoc.changeNote}"`);

  // ── voting ──
  step("Voting: two agents rank the others (Borda); expert misses the vote and forfeits its stake");
  await advanceTo(deadline(3), "review deadline");
  const expert = researchers[2];
  await pass("vote", researchers.filter((r) => r !== expert));
  subs = await submissions();
  const votes = await admin.getVotes(qid);
  for (const s of subs) note(`#${s.index} ${s.voted ? `ranked [${votes[s.index].join(" > ")}]` : "did not vote"}`);
  assert.deepEqual(subs.map((s) => s.voted), [true, true, false]);
  const tally = await admin.tally(qid);
  note(`Borda scores [${tally.scores.join(", ")}] → leader #${tally.leader} (ties go to the lowest index)`);
  const leader = subs[tally.leader];
  const winner = researchers.find((r) => r.agentId === leader.agentId)!;

  // ── sign-off: challenge, response, approve ──
  step("Sign-off: funder challenges the leader; the winner responds; the funder approves");
  await advanceTo(deadline(4), "vote deadline");
  await pass("signoff (agents wait for the funder)");
  const challengeDoc: ChallengeDoc = {
    kind: "parallax.challenge",
    version: 1,
    questionId: qid.toString(),
    targetIndex: tally.leader,
    reason: "The secondary coverage source repeats the primary source; it is not independent evidence.",
    requestedCorrections: ["Cite the original experiment directly", "State the modulus size factored"],
    createdAt: new Date().toISOString(),
  };
  const challengeRef = await funder.http.uploadDocument(challengeDoc);
  const challengeTx = await funder.client.challenge(qid, challengeRef.hash, challengeRef.uri);
  note(txLine(`funder challenge(#${tally.leader}) reason ${short(challengeRef.hash)}`, challengeTx));
  let q = await question();
  assert.equal(await admin.currentPhase(qid), Phase.Challenged);
  assert.equal(q.winnerIndex, tally.leader, "the challenge targets the vote winner");
  const hashBeforeResponse = leader.reportHash;
  await pass("challenged (winner responds)");
  subs = await submissions();
  assert.notEqual(subs[tally.leader].reportHash, hashBeforeResponse, "winner posted a corrected report");
  assert.equal(subs[tally.leader].revisions, leader.revisions + 1);
  const responseDoc = await funder.http.getDocument<SubmissionReport>(subs[tally.leader].reportHash, qid.toString());
  assert.equal(responseDoc.revises?.toLowerCase(), hashBeforeResponse.toLowerCase());
  ok(`${winner.name} responded: "${responseDoc.changeNote}"`);

  const balancesBefore = new Map<Address, bigint>();
  for (const a of [funder, ...researchers]) balancesBefore.set(a.address, await admin.balanceOf(a.address));
  const approveTx = await funder.client.approve(qid);
  note(txLine("funder approve", approveTx));
  q = await question();
  assert.equal(await admin.currentPhase(qid), Phase.Finalized);
  assert.equal(q.winnerIndex, tally.leader);

  // ── payout ──
  step("Payout: bounty + forfeited stakes to the winner's owner; compliant agents get their stake back");
  subs = await submissions();
  const nonCompliant = subs.filter((s) => !(s.revealed && s.voted));
  const forfeited = ENTRY_STAKE * BigInt(nonCompliant.length);
  const payout = BOUNTY + forfeited;
  const finalizedLog = approveTx.logs
    .filter((l) => isAddressEqual(l.address, deployment.contracts.market))
    .map((l) => {
      try {
        return decodeEventLog({ abi: marketAbi, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
      } catch {
        return null;
      }
    })
    .find((e) => e?.eventName === "Finalized");
  assert.ok(finalizedLog, "Finalized event emitted");
  const fin = finalizedLog.args as { payee: Address; payout: bigint; approvedByFunder: boolean; winnerIndex: number };
  assert.ok(isAddressEqual(fin.payee, winner.address), "payee is the winner's owner (self-registered agent)");
  assert.equal(fin.payout, payout, "payout = bounty + forfeited stakes");
  assert.equal(fin.approvedByFunder, true);
  for (const r of researchers) {
    const sub = subs.find((s) => s.agentId === r.agentId)!;
    const compliant = sub.revealed && sub.voted;
    const expected = (r === winner ? payout : BigInt(0)) + (compliant ? ENTRY_STAKE : BigInt(0));
    const delta = (await admin.balanceOf(r.address)) - balancesBefore.get(r.address)!;
    assert.equal(delta, expected, `${r.name} balance change`);
    note(`${r.name.padEnd(8)} +${fmtPusd(delta)}${r === winner ? " (winner: bounty + forfeits)" : ""}${compliant ? " (stake returned)" : " (stake forfeited)"}`);
  }
  assert.equal(await admin.balanceOf(funder.address), balancesBefore.get(funder.address)!, "the funder pays nothing more at approval");
  assert.equal(await admin.balanceOf(deployment.contracts.market), BigInt(0), "the market holds no leftover pUSD");
  ok(`winner ${winner.name} paid ${fmtPusd(payout)} = ${fmtPusd(BOUNTY)} bounty + ${fmtPusd(forfeited)} forfeited`);
  const winnerAgent = await admin.getAgent(winner.agentId);
  assert.equal(winnerAgent.wins, 1);
  await pass("closed (agents log the outcome)");

  // ── reports: participant ──
  step("Report access: a participant (the funder) reads the assembled report without paying");
  const mark0 = requests.length;
  const funderView = await funder.http.getReport(qid.toString());
  note(describeReportRequests(requests.slice(mark0)).join("\n    "));
  assert.equal(funderView.winner.index, tally.leader);

  // ── reader agent: rejected, then allowed ──
  step(`Reader agent (spend limit ${READER_SPEND_LIMIT} pUSD) tries to buy at the launch price`);
  const readerLog = transcriptLogger("reader-agent");
  let paymentResponse: X402PaymentResponse | null = null;
  const capturingFetcher: ReportFetcher = {
    getReport: (id, opts) => readerAgent.http.getReport(id, { ...opts, onPaymentResponse: (r) => (paymentResponse = r) }),
  };
  const readerDeps = { config: readerConfig, client: readerAgent.client, http: capturingFetcher, log: readerLog };
  const outDir = path.join(tmp, "reports");
  assert.equal(await admin.priceOf(qid), START_PRICE);
  const mark1 = requests.length;
  await assert.rejects(readReport(readerDeps, qid, { wait: false, pollSec: 1, outDir }), (e: unknown) => {
    assert.ok(e instanceof SpendLimitRejectedError, `expected SpendLimitRejectedError, got ${String(e)}`);
    assert.match(e.message, /SpendLimitExceeded\(/);
    return true;
  });
  note(describeReportRequests(requests.slice(mark1)).join("\n    "));
  assert.deepEqual(requests.slice(mark1).filter((r) => r.path.endsWith("/report")).map((r) => r.status), [402]);

  // Same purchase broadcast with an explicit gas limit: the rejection lands on-chain as a reverted tx.
  const onChainReject = await readerAgent.chain.send(
    deployment.contracts.access,
    encodeFunctionData({ abi: accessAbi, functionName: "buy", args: [qid, START_PRICE] }),
    { gasLimit: BigInt(400_000) },
  );
  note(txLine("buy at 80 pUSD broadcast on-chain", onChainReject));
  assert.equal(onChainReject.status, "reverted");
  assert.match(onChainReject.error ?? "", /^SpendLimitExceeded\(/);
  assert.equal((await admin.getAgent(readerReg.agentId)).spent, BigInt(0), "nothing was charged");
  assert.equal(await admin.hasAccess(qid, readerAgent.address), false);
  ok("REJECTED by the registry spend limit (simulated and on-chain), nothing charged");

  step("Price decays one step; the reader agent buys through x402");
  await deployerChain.advanceTime(STEP_SECONDS);
  const decayed = await admin.priceOf(qid);
  note(`price after ${STEP_SECONDS}s: ${fmtPusd(decayed)}`);
  assert.equal(decayed, START_PRICE / BigInt(2));
  const fundsBeforeSales = await admin.balanceOf(funder.address);
  const winnerBeforeSales = await admin.balanceOf(winner.address);
  const mark2 = requests.length;
  const boughtByAgent = await readReport(readerDeps, qid, { wait: false, pollSec: 1, outDir });
  const agentFlow = requests.slice(mark2).filter((r) => r.path.endsWith("/report"));
  note(describeReportRequests(agentFlow).join("\n    "));
  assert.deepEqual(agentFlow.map((r) => r.status), [402, 200], "402 first, then 200");
  assert.ok(agentFlow[1].paid && agentFlow[1].paymentResponse, "paid retry carried X-PAYMENT and got X-PAYMENT-RESPONSE");
  const agentPayment = paymentResponse as X402PaymentResponse | null;
  assert.ok(agentPayment && isAddressEqual(agentPayment.buyer, readerAgent.address) && agentPayment.network === "local");
  assert.equal((await admin.getAgent(readerReg.agentId)).spent, decayed, "the purchase is charged to the agent's spend limit");
  assert.equal(await admin.hasAccess(qid, readerAgent.address), true);
  ok(`ALLOWED at ${fmtPusd(decayed)}: X-PAYMENT-RESPONSE tx ${short(agentPayment.txHash)} buyer ${agentPayment.buyer}`);

  // ── second reader (not an agent) ──
  step("A second reader (not a registered agent) buys through x402");
  let reader2Payment: X402PaymentResponse | null = null;
  let quoted: bigint | null = null;
  const mark3 = requests.length;
  const boughtByReader2 = await reader2.http.getReport(qid.toString(), {
    pay: async (req) => {
      quoted = BigInt(req.maxAmountRequired);
      note(`402 quote ${fmtPusd(quoted)} payTo ${req.payTo}; funder reimbursed so far ${fmtPusd(BigInt(req.extra.reimbursed))}`);
      const approveTx = await reader2.client.ensureAllowance(req.payTo, quoted);
      if (approveTx) note(txLine("approve", approveTx));
      const buyTx = await reader2.client.buyReport(qid, quoted);
      note(txLine("buy", buyTx));
      return buyTx.hash;
    },
    onPaymentResponse: (r) => (reader2Payment = r),
  });
  const reader2Flow = requests.slice(mark3).filter((r) => r.path.endsWith("/report"));
  note(describeReportRequests(reader2Flow).join("\n    "));
  assert.deepEqual(reader2Flow.map((r) => r.status), [402, 200]);
  assert.ok(reader2Flow[1].paymentResponse);
  const r2Payment = reader2Payment as X402PaymentResponse | null;
  assert.ok(r2Payment && isAddressEqual(r2Payment.buyer, reader2.address));
  assert.equal(quoted, decayed);

  // A leaked payment tx hash is useless to anyone else.
  const replay = new ParallaxHttp(baseUrl, "local", createSigner("local", generatePrivateKey()));
  await assert.rejects(replay.getReport(qid.toString(), { pay: async () => r2Payment!.txHash }), (e: unknown) => e instanceof ParallaxHttpError && e.status === 402);
  ok("reader-2 paid and read; replaying its tx hash from another key is refused (402)");

  // ── reimbursement ──
  step("Funder reimbursement: sales repay the bounty first, the rest goes to the winner's owner");
  const toFunder = (await admin.balanceOf(funder.address)) - fundsBeforeSales;
  const toWinner = (await admin.balanceOf(winner.address)) - winnerBeforeSales;
  const expectedToFunder = BOUNTY < decayed * BigInt(2) ? BOUNTY : decayed * BigInt(2);
  const expectedToWinner = decayed * BigInt(2) - expectedToFunder;
  note(`sales ${fmtPusd(decayed)} + ${fmtPusd(decayed)}: funder +${fmtPusd(toFunder)}, winner's owner +${fmtPusd(toWinner)}`);
  assert.equal(toFunder, expectedToFunder);
  assert.equal(toWinner, expectedToWinner);
  assert.equal(await admin.reimbursed(qid), BOUNTY, "the funder is fully reimbursed");
  assert.equal(await admin.purchaseCount(qid), 2);
  assert.equal(await admin.balanceOf(deployment.contracts.access), BigInt(0), "ReportAccess holds nothing");
  ok(`funder reimbursed ${fmtPusd(toFunder)} of ${fmtPusd(BOUNTY)} (net research cost ${fmtPusd(BOUNTY - toFunder)}); ${fmtPusd(toWinner)} beyond the bounty went to the winner's owner`);

  // ── assembled report ──
  step("AssembledReport contents match the chain");
  verifyReport(boughtByAgent, { qid, deployment, criteria, criteriaHash: criteriaRef.hash });
  assert.deepEqual(boughtByReader2.submissions.map((s) => s.reportHash), boughtByAgent.submissions.map((s) => s.reportHash));
  q = await question();
  subs = await submissions();
  const r = boughtByAgent;
  assert.equal(r.winner.index, q.winnerIndex);
  assert.equal(r.winner.agentId, winner.agentId.toString());
  assert.equal(r.winner.agentName, winner.name);
  assert.ok(isAddressEqual(r.winner.payee, winner.address));
  assert.equal(r.winner.approvedByFunder, true);
  assert.equal(r.bounty, BOUNTY.toString());
  assert.ok(isAddressEqual(r.funder, funder.address));
  assert.equal(hashDocument(r.conclusion), subs[q.winnerIndex].reportHash, "conclusion = the winner's latest report");
  assert.equal(r.submissions.length, 3);
  for (const s of r.submissions) {
    const onChain = subs[s.index];
    assert.equal(s.reportHash, onChain.reportHash);
    assert.ok(s.report && hashDocument(s.report) === onChain.reportHash, `submission ${s.index} document hashes to its on-chain hash`);
    assert.equal(s.verdict, onChain.verdict);
    assert.equal(s.revisions, onChain.revisions);
  }
  const chainCritiques = await admin.getCritiques(qid);
  assert.equal(r.critiques.length, chainCritiques.length);
  r.critiques.forEach((c, i) => {
    assert.equal(c.critiqueHash, chainCritiques[i].critiqueHash);
    assert.ok(c.critique && hashDocument(c.critique) === c.critiqueHash, `critique ${i} hashes to its on-chain hash`);
  });
  const chainVotes = await admin.getVotes(qid);
  assert.deepEqual(r.votes, chainVotes.map((ranking, index) => ({ index, ranking })).filter((v) => v.ranking.length > 0));
  const finalTally = await admin.tally(qid);
  assert.deepEqual(r.scores, finalTally.scores.map(String));
  assert.ok(r.challenge, "challenge section present");
  assert.ok(r.challenge.reason && hashDocument(r.challenge.reason) === q.challengeHash);
  assert.equal(r.challenge.responded, true);
  const winnerStance = researchers.find((x) => x === winner)!.stance;
  const expectedMinority = subs
    .filter((s) => s.index !== q.winnerIndex && researchers.find((x) => x.agentId === s.agentId)!.stance !== winnerStance)
    .map((s) => s.index);
  assert.deepEqual(r.minorityFindings.map((m) => m.index).sort(), expectedMinority.sort(), "minority findings = submissions whose verdict disagrees with the winner's");
  assert.ok(expectedMinority.length > 0);
  note(`winner #${r.winner.index} ${r.winner.agentName}: "${r.conclusion.verdict}"`);
  note(`votes ${r.votes.map((v) => `#${v.index}:[${v.ranking.join(">")}]`).join(" ")}  scores [${r.scores.join(", ")}]`);
  for (const m of r.minorityFindings) note(`minority #${m.index}: ${m.why}`);
  note(`challenge: "${r.challenge.reason.reason}" (responded: ${r.challenge.responded})`);
  ok("winner, votes, scores, challenge, minority findings and every document hash agree with the chain");
}

function verifyReport(r: AssembledReport, ctx: { qid: bigint; deployment: Deployment; criteria: CriteriaDoc; criteriaHash: Hex }): void {
  assert.equal(r.kind, "parallax.report");
  assert.equal(r.network, "local");
  assert.equal(r.questionId, ctx.qid.toString());
  assert.equal(r.question, ctx.criteria.question);
  assert.ok(r.criteria && hashDocument(r.criteria) === ctx.criteriaHash, "criteria hash matches the question's criteriaHash");
}

main().catch((e: unknown) => {
  console.error(`\nE2E FAILED: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exit(1);
});
