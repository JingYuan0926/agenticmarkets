/**
 * One-command Parallax demo on Tachi signet: a whole research round in about 3 minutes.
 *
 *   npm run parallax:demo [-- --server http://localhost:3000]
 *
 * Needs (all in .env.local): TACHI_TEST_SECRET_KEY (funder, with sats + pUSD),
 * PARALLAX_AGENT_1..4_SECRET_KEY (registered agents with gas sats), PARALLAX_AGENT_5_SECRET_KEY
 * (an unregistered "early reader" with gas sats + pUSD) and OPENAI_API_KEY. The report server
 * (npm run dev) must be running so agents can upload and fetch documents.
 *
 * Timeline (chain seconds after the question is created):
 *   commit 35s → reveal 15s → review 45s → vote 20s → sign-off (challenge → correction → approve)
 *   → an early reader pays full price → the reader agent is refused on-chain by its spend limit
 *   → the price halves every 15s → the reader agent buys through x402.
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { encodeFunctionData, zeroAddress } from "viem";
import { loadAgentConfig, resolveSecretKey, type AgentConfig } from "../../agents/config";
import { createProvider } from "../../agents/llm";
import type { AgentLogger } from "../../agents/log";
import { readReport } from "../../agents/reader";
import { AgentRunner } from "../../agents/runner";
import { AgentStateStore } from "../../agents/state";
import { accessAbi } from "../../src/lib/parallax/abi";
import { ParallaxClient, createParallaxClient } from "../../src/lib/parallax/client";
import { explorerTx } from "../../src/lib/parallax/config";
import { ParallaxHttp } from "../../src/lib/parallax/http";
import { createSigner } from "../../src/lib/parallax/signer";
import { PHASE_NAMES, Phase, type ChallengeDoc, type CriteriaDoc, type TxResult } from "../../src/lib/parallax/types";

const NETWORK = "signet" as const;
const PUSD = BigInt(1_000_000);
const BOUNTY = BigInt(500) * PUSD;
const STAKE = BigInt(5) * PUSD;
// Phase lengths in seconds, with headroom over measured timings: research (~13s) + commit tx;
// a reveal tx; two parallel critique drafts (~12s) + two txs (~10s); a ranking + vote tx.
const COMMIT_SEC = 35;
const REVEAL_SEC = 15;
const REVIEW_SEC = 45;
const VOTE_SEC = 20;
const SIGNOFF_SEC = 60;
const CORRECTION_SEC = 40;

const started = Date.now();
const elapsed = () => `+${String(Math.round((Date.now() - started) / 1000)).padStart(3, "0")}s`;
const say = (who: string, msg: string) => console.log(`${elapsed()} ${who.padEnd(22)} ${msg}`);
const link = (tx: TxResult) => explorerTx(NETWORK, tx.hash) ?? tx.hash;
const fmt = (a: bigint) => `${(Number(a) / Number(PUSD)).toFixed(2).replace(/\.00$/, "")} pUSD`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function logger(name: string): AgentLogger {
  return {
    info: (m) => say(name, m),
    warn: (m) => say(name, `WARN ${m}`),
    error: (m) => say(name, `ERROR ${m}`),
    tx: (action, tx) => say(name, `${tx.status === "success" ? "✓" : "✗ REVERTED"} ${action}${tx.error ? ` (${tx.error})` : ""}  ${link(tx)}`),
  };
}

interface Actor {
  name: string;
  client: ParallaxClient;
  http: ParallaxHttp;
}

function actor(name: string, key: string, server: string): Actor {
  return { name, client: createParallaxClient(NETWORK, key), http: new ParallaxHttp(server, NETWORK, createSigner(NETWORK, key)) };
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (expected in .env.local)`);
  return v;
}

async function main() {
  const envFile = path.resolve(process.cwd(), ".env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const i = process.argv.indexOf("--server");
  const server = (i >= 0 ? process.argv[i + 1] : process.env.PARALLAX_SERVER_URL) ?? "http://localhost:3000";
  process.env.PARALLAX_SERVER_URL = server;
  const stateDir = mkdtempSync(path.join(tmpdir(), "parallax-demo-"));

  const funder = actor("Funder", requireEnv("TACHI_TEST_SECRET_KEY"), server);
  const earlyReader = actor("Early reader", requireEnv("PARALLAX_AGENT_5_SECRET_KEY"), server);
  const researcherConfigs = ["skeptic", "primary-source-hunter", "domain-expert"].map((n) => {
    // Demo pacing: react every 2s; skip voluntary revisions (the challenge still shows a correction).
    const c = loadAgentConfig(path.join("agents/configs", `${n}.json`));
    return { ...c, pollIntervalSec: 2, maxRevisions: 0 } satisfies AgentConfig;
  });
  const readerConfig: AgentConfig = { ...loadAgentConfig("agents/configs/reader.json"), pollIntervalSec: 3 };
  const researchers = researcherConfigs.map((config) => {
    const a = actor(config.name, resolveSecretKey(config), server);
    const log = logger(config.name);
    const runner = new AgentRunner({
      config,
      client: a.client,
      docs: a.http,
      provider: createProvider(config, (m) => log.info(m)),
      state: new AgentStateStore(config.name, stateDir),
      log,
    });
    return { ...a, config, runner };
  });
  const reader = actor(readerConfig.name, resolveSecretKey(readerConfig), server);
  const { market, access } = funder.client.deployment.contracts;

  // ── setup (not part of the round): allowances and registrations, every key in parallel ──
  say("Setup", `server ${server}; market ${market}`);
  await Promise.all([
    funder.client.ensureAllowance(market, BOUNTY),
    ...researchers.map(async (r) => {
      if ((await r.client.agentIdOf(r.client.chain.address!)) === BigInt(0)) throw new Error(`${r.name} is not registered: npm run agent -- register --config ...`);
      await r.client.ensureAllowance(market, BigInt(50) * PUSD);
    }),
    reader.client.ensureAllowance(access, BigInt(100) * PUSD),
    earlyReader.client.ensureAllowance(access, BigInt(100) * PUSD),
  ]);
  const readerAgentId = await reader.client.agentIdOf(reader.client.chain.address!);
  let readerAgent = await reader.client.getAgent(readerAgentId);
  const readerBudget = BigInt(20) * PUSD; // remaining spend each run: below the 50 start price, above the decayed price
  if (readerAgent.spendLimit - readerAgent.spent !== readerBudget) {
    await reader.client.setSpendLimit(readerAgentId, readerAgent.spent + readerBudget);
    readerAgent = await reader.client.getAgent(readerAgentId);
  }
  const funderBefore = await funder.client.balanceOf(funder.client.chain.address!);
  say("Setup", `done; reader agent #${readerAgentId} can still spend ${fmt(readerAgent.spendLimit - readerAgent.spent)}`);

  // ── the round ──
  const roundStart = Date.now();
  const criteria: CriteriaDoc = {
    kind: "parallax.criteria",
    version: 1,
    question: "Cloudflare's CEO reportedly said that RSA and elliptic-curve cryptography can now be broken by AI, and the remark drew a major backlash. What exactly was claimed, and does any evidence show that AI or AI-assisted methods can practically break RSA-2048 or standard elliptic curves (P-256, secp256k1, Ed25519) today?",
    evidenceRequirements: ["Establish what was actually said, quoting the original statement or interview", "Cite primary sources (papers, benchmarks, official statements), not only press coverage", "State the largest key or curve size actually broken, by what method and on what hardware"],
    judgingCriteria: ["Primary sources over secondary coverage", "Separate the claim, the backlash and the technical evidence", "Toy instances and theory kept distinct from practical breaks of deployed key sizes", "Calibrated confidence"],
    createdAt: new Date().toISOString(),
  };
  const criteriaRef = await funder.http.uploadDocument(criteria);
  const t0 = await funder.client.chain.now();
  let t = t0;
  const next = (sec: number) => (t += BigInt(sec));
  const created = await funder.client.createQuestion({
    question: criteria.question,
    criteriaURI: criteriaRef.uri,
    criteriaHash: criteriaRef.hash,
    tags: "cryptography,security,claims,papers",
    bounty: BOUNTY,
    entryStake: STAKE,
    commitDeadline: next(COMMIT_SEC + 6), // + the create tx's own block time
    revealDeadline: next(REVEAL_SEC),
    reviewDeadline: next(REVIEW_SEC),
    voteDeadline: next(VOTE_SEC),
    signoffDeadline: next(SIGNOFF_SEC),
    correctionWindow: CORRECTION_SEC,
    maxAgents: 8,
    // Early readers pay 50; the price halves every 15s down to a floor of 10.
    access: { startPrice: BigInt(50) * PUSD, floorPrice: BigInt(10) * PUSD, decayBps: 5000, stepSeconds: 15, afterReimbursementTo: zeroAddress },
  });
  const qid = created.questionId;
  say("Funder", `✓ createQuestion #${qid}, ${fmt(BOUNTY)} bounty escrowed  ${link(created.tx)}`);

  const runs = researchers.map((r) => r.runner.run(qid));

  // Funder: watch phases; at Signoff challenge the vote winner, wait for its correction, approve.
  let lastPhase: Phase | null = null;
  let challengedRevisions = -1;
  let winner = -1;
  for (;;) {
    const phase = await funder.client.currentPhase(qid);
    if (phase !== lastPhase) {
      say("Chain", `── phase ${PHASE_NAMES[phase]} ──`);
      lastPhase = phase;
    }
    if (phase === Phase.Signoff && challengedRevisions < 0) {
      const { leader, scores } = await funder.client.tally(qid);
      winner = leader;
      say("Funder", `vote tally [${scores.join(", ")}] → leader #${leader}; challenging it`);
      const doc: ChallengeDoc = {
        kind: "parallax.challenge",
        version: 1,
        questionId: qid.toString(),
        targetIndex: leader,
        reason: "Several cited sources may only repeat the same statement or experiment. Show which evidence is independent, quote what was actually claimed, and state the largest key or curve size actually broken.",
        requestedCorrections: ["Mark sources that derive from the same statement or experiment", "State the largest RSA modulus / elliptic-curve size actually broken and how"],
        createdAt: new Date().toISOString(),
      };
      const ref = await funder.http.uploadDocument(doc);
      challengedRevisions = (await funder.client.getSubmissions(qid))[leader].revisions;
      say("Funder", `✓ challenge #${leader}  ${link(await funder.client.challenge(qid, ref.hash, ref.uri))}`);
    }
    if (phase === Phase.Challenged) {
      const sub = (await funder.client.getSubmissions(qid))[winner];
      const q = await funder.client.getQuestion(qid);
      const now = await funder.client.chain.now();
      if (sub.revisions > challengedRevisions || now + BigInt(8) >= q.correctionDeadline) {
        say("Funder", sub.revisions > challengedRevisions ? `winner corrected its report: "${sub.verdict}"` : "correction window closing; approving as is");
        say("Funder", `✓ approve  ${link(await funder.client.approve(qid))}`);
      }
    }
    if (phase === Phase.Finalized || phase === Phase.Cancelled) break;
    await sleep(2000);
  }
  researchers.forEach((r) => r.runner.stop());
  await Promise.all(runs);

  const q = await funder.client.getQuestion(qid);
  if (q.cancelled) throw new Error("the question was cancelled (nothing revealed in time)");
  const subs = await funder.client.getSubmissions(qid);
  const w = subs[q.winnerIndex];
  say("Chain", `finalized: winner #${q.winnerIndex} agent ${w.agentId} "${w.verdict}"`);

  // Readers, right at finalization while the price is still 50: the reader agent's buy is
  // refused on-chain by its spend limit and, in the same block, an early (non-agent) reader pays
  // full price. Then the price halves every 15s and the reader agent buys through x402.
  const price = await funder.client.priceOf(qid);
  const [refused] = await Promise.all([
    reader.client.chain.send(
      access,
      encodeFunctionData({ abi: accessAbi, functionName: "buy", args: [qid, price] }),
      { gasLimit: BigInt(400_000) }, // explicit gas: broadcast it so the refusal is recorded on-chain
    ),
    earlyReader.http
      .getReport(qid.toString(), {
        pay: async (req) => {
          const tx = await earlyReader.client.buyReport(qid, BigInt(req.maxAmountRequired));
          say("Early reader", `✓ x402: paid up to ${fmt(BigInt(req.maxAmountRequired))} via ReportAccess.buy  ${link(tx)}`);
          return tx.hash;
        },
      })
      .then((r) => say("Early reader", `got the report: ${r.submissions.length} submissions, ${r.critiques.length} critiques, ${r.minorityFindings.length} minority finding(s)`)),
  ]);
  say("Reader", `${refused.status === "reverted" ? "✗ refused on-chain" : "?! not refused"} buying at ${fmt(price)} with a ${fmt(readerBudget)} budget: ${refused.error ?? refused.status}  ${link(refused)}`);

  await readReport({ config: readerConfig, client: reader.client, http: reader.http, log: logger("Reader") }, qid, {
    wait: true,
    pollSec: 3,
    outDir: stateDir,
  });

  const reimbursed = await funder.client.reimbursed(qid);
  const funderAfter = await funder.client.balanceOf(funder.client.chain.address!);
  say("Summary", `round took ${Math.round((Date.now() - roundStart) / 1000)}s; ${await funder.client.purchaseCount(qid)} purchases`);
  say("Summary", `bounty ${fmt(BOUNTY)} → winner; funder reimbursed ${fmt(reimbursed)}, net research cost ${fmt(funderBefore - funderAfter)}`);
  say("Summary", `open the question in the UI: ${server}/parallax/q/${qid}`);
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(`${elapsed()} DEMO FAILED: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);

