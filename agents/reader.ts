/**
 * Reader agent: buys a finalized report through the x402 flow.
 *
 *   GET report → 402 (price, payTo, asset) → approve + ReportAccess.buy on-chain → retry with X-PAYMENT.
 *
 * Purchases by a registered agent are charged against its owner-set spend limit in the
 * AgentRegistry. The reader deliberately does not pre-empt that check: if the current
 * price exceeds what is left of the limit, the contract rejects the purchase
 * (SpendLimitExceeded), and with --wait the reader polls the price-skimming schedule
 * until the price fits, then buys.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Address, Hex } from "viem";
import { Phase, PHASE_NAMES, type AssembledReport, type ParallaxClientApi, type X402Requirement } from "@/lib/parallax/types";
import type { AgentConfig } from "./config";
import { errorMessage, type AgentLogger } from "./log";
import { fmtPusd } from "./runner";
import { defaultStateDir, slugify } from "./state";

export interface ReportFetcher {
  getReport(questionId: string, opts?: { pay?: (req: X402Requirement) => Promise<Hex> }): Promise<AssembledReport>;
}

export interface ReaderDeps {
  config: AgentConfig;
  client: ParallaxClientApi;
  http: ReportFetcher;
  log: AgentLogger;
}

export interface ReadOptions {
  /** Keep waiting (for finalization, or for the price to decay into budget) instead of giving up. */
  wait: boolean;
  pollSec: number;
  /** Where to save the purchased report (defaults to agents/.state/reports/). */
  outDir?: string;
}

/** Price above the reader's own maxPrice: refused locally, nothing sent on-chain. */
export class PriceAboveBudgetError extends Error {
  constructor(readonly price: bigint, readonly maxPrice: bigint) {
    super(`price ${fmtPusd(price)} is above this reader's maxPrice ${fmtPusd(maxPrice)}`);
    this.name = "PriceAboveBudgetError";
  }
}

/** The on-chain registry refused the purchase because it exceeds the agent's remaining spend limit. */
export class SpendLimitRejectedError extends Error {
  constructor(readonly price: bigint, reason: string) {
    super(`purchase at ${fmtPusd(price)} rejected on-chain by the agent's spend limit: ${reason}`);
    this.name = "SpendLimitRejectedError";
  }
}

const SPEND_LIMIT_ERROR = /SpendLimitExceeded/;

export async function readReport(deps: ReaderDeps, questionId: bigint, opts: ReadOptions): Promise<AssembledReport> {
  const { client, log, config } = deps;
  const me = client.chain.address;
  if (!me) throw new Error("The reader needs a signing chain client");

  await waitForFinalization(deps, questionId, opts);

  const agentId = await client.agentIdOf(me);
  if (agentId === BigInt(0)) log.info(`${me} is not a registered agent: no on-chain spend limit applies`);
  if (await client.hasAccess(questionId, me)) log.info(`${me} already has access to #${questionId}; no payment needed`);

  for (;;) {
    const spend = agentId === BigInt(0) ? null : await client.getAgent(agentId);
    if (spend) {
      log.info(`spend limit ${fmtPusd(spend.spendLimit)}, spent ${fmtPusd(spend.spent)}, remaining ${fmtPusd(spend.spendLimit - spend.spent)}`);
    }
    try {
      const report = await deps.http.getReport(questionId.toString(), { pay: (req) => pay(deps, questionId, req, spend) });
      await summarize(deps, questionId, report, opts.outDir);
      return report;
    } catch (e) {
      const waitable = e instanceof SpendLimitRejectedError || e instanceof PriceAboveBudgetError;
      if (!waitable || !opts.wait) throw e;
      const remaining = spend ? spend.spendLimit - spend.spent : null;
      const budget = remaining !== null && remaining < config.maxPrice ? remaining : config.maxPrice;
      await waitForPrice(deps, questionId, budget, opts.pollSec);
    }
  }
}

async function pay(
  deps: ReaderDeps,
  questionId: bigint,
  req: X402Requirement,
  spend: { spendLimit: bigint; spent: bigint } | null,
): Promise<Hex> {
  const { client, log, config } = deps;
  const { token, access } = client.deployment.contracts;
  // Never let the server redirect a payment: it must go to this deployment's ReportAccess, in pUSD, for this question.
  if (!sameAddress(req.payTo, access) || !sameAddress(req.asset, token) || req.extra.questionId !== questionId.toString()) {
    throw new Error(`refusing payment request: expected payTo=${access} asset=${token} question=${questionId}, got payTo=${req.payTo} asset=${req.asset} question=${req.extra.questionId}`);
  }
  const quoted = BigInt(req.maxAmountRequired);
  const price = await client.priceOf(questionId);
  log.info(`402 Payment Required for #${questionId}: server quotes ${fmtPusd(quoted)}, on-chain price ${fmtPusd(price)} (funder reimbursed so far ${fmtPusd(BigInt(req.extra.reimbursed))} of ${fmtPusd(BigInt(req.extra.bounty))})`);
  if (price > config.maxPrice) throw new PriceAboveBudgetError(price, config.maxPrice);

  if (spend && price > spend.spendLimit - spend.spent) {
    log.info(`price exceeds the remaining spend limit (${fmtPusd(spend.spendLimit - spend.spent)}); attempting anyway so the registry enforces it on-chain`);
  }

  const balance = await client.balanceOf(client.chain.address!);
  if (balance < price) {
    if (!config.autoMintPusd) throw new Error(`balance ${fmtPusd(balance)} < price ${fmtPusd(price)}; fund ${client.chain.address} with pUSD (or set autoMintPusd)`);
    log.tx(`mint ${fmtPusd(price - balance)} (test token)`, await client.mintPusd(client.chain.address!, price - balance));
  }
  const approval = await client.ensureAllowance(access, price);
  if (approval) log.tx(`approve ${fmtPusd(price)} to ReportAccess`, approval);

  let tx;
  try {
    tx = await client.buyReport(questionId, price);
  } catch (e) {
    const msg = errorMessage(e);
    if (SPEND_LIMIT_ERROR.test(msg)) {
      // Without an explicit gas limit the chain client simulates first, so the contract's rejection arrives before broadcast.
      log.warn(`REJECTED by the on-chain spend limit (simulated, nothing broadcast): ${msg}`);
      throw new SpendLimitRejectedError(price, msg);
    }
    throw e;
  }
  if (tx.status !== "success") {
    log.tx(`buy #${questionId} at ≤ ${fmtPusd(price)}`, tx);
    if (tx.error && SPEND_LIMIT_ERROR.test(tx.error)) throw new SpendLimitRejectedError(price, tx.error);
    throw new Error(`buy reverted: ${tx.error ?? "unknown reason"}`);
  }
  log.tx(`buy #${questionId} at ≤ ${fmtPusd(price)} (ALLOWED by the spend limit)`, tx);
  return tx.hash;
}

async function waitForFinalization(deps: ReaderDeps, questionId: bigint, opts: ReadOptions): Promise<void> {
  for (let announced = false; ; announced = true) {
    const phase = await deps.client.currentPhase(questionId);
    if (phase === Phase.Finalized) return;
    if (phase === Phase.Cancelled) throw new Error(`question #${questionId} was cancelled: there is no report`);
    if (!opts.wait) throw new Error(`question #${questionId} is in ${PHASE_NAMES[phase]}; reports are sold after finalization (use --wait)`);
    if (!announced) deps.log.info(`question #${questionId} is in ${PHASE_NAMES[phase]}; waiting for finalization`);
    await sleep(opts.pollSec * 1000);
  }
}

/** Poll the price-skimming schedule until the on-chain price is within `budget`. */
async function waitForPrice(deps: ReaderDeps, questionId: bigint, budget: bigint, pollSec: number): Promise<void> {
  const { client, log } = deps;
  const q = await client.getQuestion(questionId);
  const terms = q.params.access;
  if (terms.floorPrice > budget) {
    throw new Error(`the price never drops below its floor ${fmtPusd(terms.floorPrice)}, which is above this reader's budget ${fmtPusd(budget)}`);
  }
  const eta = estimateAffordableAt(q.finalizedAt, terms, budget);
  log.info(`waiting for the price to decay to ≤ ${fmtPusd(budget)}${eta ? ` (expected around ${new Date(Number(eta) * 1000).toISOString()})` : ""}`);
  let last: bigint | null = null;
  for (;;) {
    const price = await client.priceOf(questionId);
    if (price !== last) log.info(`current price ${fmtPusd(price)}`);
    last = price;
    if (price <= budget) return;
    await sleep(pollSec * 1000);
  }
}

/** Local estimate of the first step boundary where the price fits the budget (display only; the chain decides). */
export function estimateAffordableAt(
  finalizedAt: bigint,
  terms: { startPrice: bigint; floorPrice: bigint; decayBps: number; stepSeconds: number },
  budget: bigint,
): bigint | null {
  if (terms.stepSeconds <= 0 || terms.decayBps <= 0) return terms.startPrice <= budget ? finalizedAt : null;
  let price = terms.startPrice;
  for (let step = 0; step <= 10_000; step++) {
    const effective = price > terms.floorPrice ? price : terms.floorPrice;
    if (effective <= budget) return finalizedAt + BigInt(step) * BigInt(terms.stepSeconds);
    if (price <= terms.floorPrice) return null;
    price = (price * BigInt(10_000 - terms.decayBps)) / BigInt(10_000);
  }
  return null;
}

async function summarize(deps: ReaderDeps, questionId: bigint, report: AssembledReport, outDir?: string): Promise<void> {
  const { client, log, config } = deps;
  const [reimbursed, purchases, q] = await Promise.all([client.reimbursed(questionId), client.purchaseCount(questionId), client.getQuestion(questionId)]);
  const dir = outDir ?? path.join(defaultStateDir(), "reports");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${config.network}-q${questionId}-${slugify(config.name)}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));
  const w = report.winner;
  log.info(
    [
      `report #${questionId}: "${report.question}"`,
      `  winner: submission ${w.index} by ${w.agentName} (agent ${w.agentId})${w.approvedByFunder ? ", approved by the funder" : ""}`,
      `  conclusion: ${report.conclusion.verdict} (${report.conclusion.confidenceBps / 100}% confidence)`,
      `  ${report.submissions.length} submission(s), ${report.critiques.length} critique(s), ${report.minorityFindings.length} minority finding(s)`,
      `  funder reimbursed ${fmtPusd(reimbursed)} of ${fmtPusd(q.params.bounty)} after ${purchases} purchase(s)`,
      `  saved to ${file}`,
    ].join("\n"),
  );
}

function sameAddress(a: Address | string, b: Address | string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
