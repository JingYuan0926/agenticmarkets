/**
 * Funder command line for Parallax: what a human funder does in the UI, scriptable for demos.
 *
 *   npm run parallax:funder -- create  [--network signet] [--server URL] [--phase-min 4] [--bounty 500]
 *   npm run parallax:funder -- status    <questionId>
 *   npm run parallax:funder -- challenge <questionId> --reason "..."
 *   npm run parallax:funder -- approve   <questionId>
 *   npm run parallax:funder -- finalize  <questionId>
 *
 * The funder key is TACHI_TEST_SECRET_KEY from .env.local. Documents (criteria, challenge) are
 * uploaded to the Parallax report server (--server, $PARALLAX_SERVER_URL, default http://localhost:3000).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { zeroAddress } from "viem";
import { createParallaxClient } from "../../src/lib/parallax/client";
import { explorerTx, isParallaxNetwork } from "../../src/lib/parallax/config";
import { ParallaxHttp } from "../../src/lib/parallax/http";
import { createSigner } from "../../src/lib/parallax/signer";
import { PHASE_NAMES, type ChallengeDoc, type CriteriaDoc, type ParallaxNetwork, type TxResult } from "../../src/lib/parallax/types";

const PUSD = BigInt(1_000_000); // 6 decimals

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function txLine(label: string, network: ParallaxNetwork, tx: TxResult): string {
  return `${label}: ${tx.status} gas=${tx.gasUsed} ${explorerTx(network, tx.hash) ?? tx.hash}`;
}

function fmt(amount: bigint): string {
  return `${Number(amount) / Number(PUSD)} pUSD`;
}

async function main() {
  const envFile = resolve(process.cwd(), ".env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const [command, rawId] = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));
  const network = (argValue("--network") ?? "signet") as ParallaxNetwork;
  if (!isParallaxNetwork(network)) throw new Error(`unknown network ${network}`);
  const server = argValue("--server") ?? process.env.PARALLAX_SERVER_URL ?? "http://localhost:3000";
  const key = process.env.TACHI_TEST_SECRET_KEY;
  if (!key) throw new Error("TACHI_TEST_SECRET_KEY is not set (expected in .env.local)");

  const client = createParallaxClient(network, key);
  const http = new ParallaxHttp(server, network, createSigner(network, key));
  const funder = client.chain.address!;
  const qid = rawId ? BigInt(rawId) : null;
  const needId = () => {
    if (qid === null) throw new Error(`usage: ${command} <questionId>`);
    return qid;
  };

  switch (command) {
    case "create": {
      const phaseSec = BigInt(Math.round(Number(argValue("--phase-min") ?? "4") * 60));
      const bounty = BigInt(argValue("--bounty") ?? "500") * PUSD;
      const criteria: CriteriaDoc = {
        kind: "parallax.criteria",
        version: 1,
        question:
          argValue("--question") ??
          "Cloudflare's CEO reportedly said that RSA and elliptic-curve cryptography can now be broken by AI, and the remark drew a major backlash. What exactly was claimed, and does any evidence show that AI or AI-assisted methods can practically break RSA-2048 or standard elliptic curves (P-256, secp256k1, Ed25519) today?",
        evidenceRequirements: ["Establish what was actually said, quoting the original statement or interview", "Cite primary sources (papers, benchmarks, official statements), not only press coverage", "State the largest key or curve size actually broken, by what method and on what hardware"],
        judgingCriteria: ["Primary sources over secondary coverage", "Separate the claim, the backlash and the technical evidence", "Toy instances and theory kept distinct from practical breaks of deployed key sizes", "Calibrated confidence"],
        createdAt: new Date().toISOString(),
      };
      const ref = await http.uploadDocument(criteria);
      console.log(`criteria ${ref.hash} → ${ref.uri}`);
      const approval = await client.ensureAllowance(client.deployment.contracts.market, bounty);
      if (approval) console.log(txLine(`approve ${fmt(bounty)} to the market`, network, approval));
      const t0 = await client.chain.now();
      const at = (phases: bigint) => t0 + phaseSec * phases;
      const created = await client.createQuestion({
        question: criteria.question,
        criteriaURI: ref.uri,
        criteriaHash: ref.hash,
        tags: "cryptography,security,claims,papers",
        bounty,
        entryStake: BigInt(5) * PUSD,
        commitDeadline: at(BigInt(2)), // research takes longest: two phase lengths
        revealDeadline: at(BigInt(3)),
        reviewDeadline: at(BigInt(5)), // critiques + revisions: two phase lengths
        voteDeadline: at(BigInt(6)),
        signoffDeadline: at(BigInt(7)),
        correctionWindow: Number(phaseSec),
        maxAgents: 8,
        // README example: early readers pay 50, later ones 10; halves every 2 minutes.
        access: { startPrice: BigInt(50) * PUSD, floorPrice: BigInt(10) * PUSD, decayBps: 5000, stepSeconds: 120, afterReimbursementTo: zeroAddress },
      });
      console.log(txLine(`createQuestion → #${created.questionId} (bounty ${fmt(bounty)})`, network, created.tx));
      console.log(`phases: commit until +${(phaseSec * BigInt(2)) / BigInt(60)} min, then ~${phaseSec / BigInt(60)} min per phase`);
      break;
    }
    case "status": {
      const id = needId();
      const [q, phase, subs, tally] = await Promise.all([client.getQuestion(id), client.currentPhase(id), client.getSubmissions(id), client.tally(id)]);
      const now = await client.chain.now();
      console.log(`#${id} ${PHASE_NAMES[phase]}  funder ${q.funder}  bounty ${fmt(q.params.bounty)}  chain time ${now}`);
      const p = q.params;
      for (const [name, t] of [["commit", p.commitDeadline], ["reveal", p.revealDeadline], ["review", p.reviewDeadline], ["vote", p.voteDeadline], ["signoff", p.signoffDeadline]] as const) {
        console.log(`  ${name.padEnd(8)} deadline ${t} (${t > now ? `in ${(t - now) / BigInt(60)}m${(t - now) % BigInt(60)}s` : "passed"})`);
      }
      subs.forEach((s) =>
        console.log(`  #${s.index} agent ${s.agentId} ${s.revealed ? `"${s.verdict}" (${s.confidenceBps / 100}%) rev ${s.revisions}` : "committed (sealed)"}${s.voted ? " voted" : ""}`),
      );
      console.log(`  scores [${tally.scores.join(", ")}] leader #${tally.leader}`);
      if (q.finalized) console.log(`  finalized; price now ${fmt(await client.priceOf(id))}, purchases ${await client.purchaseCount(id)}, reimbursed ${fmt(await client.reimbursed(id))}`);
      break;
    }
    case "challenge": {
      const id = needId();
      const { leader } = await client.tally(id);
      const doc: ChallengeDoc = {
        kind: "parallax.challenge",
        version: 1,
        questionId: id.toString(),
        targetIndex: leader,
        reason: argValue("--reason") ?? "Several cited sources appear to repeat the same experiment; please show which evidence is independent.",
        requestedCorrections: ["Mark sources that derive from the same experiment", "State the exact key size factored in the cited work"],
        createdAt: new Date().toISOString(),
      };
      const ref = await http.uploadDocument(doc);
      console.log(txLine(`challenge winner #${leader}`, network, await client.challenge(id, ref.hash, ref.uri)));
      break;
    }
    case "approve":
      console.log(txLine(`approve #${needId()}`, network, await client.approve(needId())));
      break;
    case "finalize":
      console.log(txLine(`finalize #${needId()}`, network, await client.finalize(needId())));
      break;
    default:
      console.log("usage: npm run parallax:funder -- <create|status|challenge|approve|finalize> [questionId] [--network signet] [--server URL]");
      process.exitCode = 1;
  }
  console.log(`funder ${funder}`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
