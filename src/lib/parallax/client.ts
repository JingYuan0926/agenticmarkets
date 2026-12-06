/**
 * Typed Parallax client over any ChainClient (Tachi or anvil). Browser-safe.
 * Every write waits for inclusion and throws ParallaxRevertError when the contracts reject it.
 */
import {
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  isAddressEqual,
  type Abi,
  type Address,
  type ContractEventName,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type DecodeEventLogReturnType,
  type Hex,
} from "viem";
import { accessAbi, marketAbi, pusdAbi, registryAbi } from "./abi";
import { createChainClient } from "./chain";
import { ParallaxRevertError } from "./chain/errors";
import { getDeployment } from "./config";
import {
  Phase,
  type AgentRecord,
  type ChainClient,
  type CritiqueRecord,
  type Deployment,
  type ParallaxClientApi,
  type ParallaxNetwork,
  type QuestionParams,
  type QuestionRecord,
  type SubmissionRecord,
  type TxResult,
} from "./types";

/** Upper bounds for the discovery loops (each page is one eth_call). */
const AGENT_PAGE_SIZE = 25;
const MAX_LISTED_AGENTS = 500;
const MAX_LISTED_QUESTIONS = 200;
const QUESTION_FETCH_CONCURRENCY = 8;

type AbiAgent = {
  owner: Address;
  operator: Address;
  name: string;
  endpoint: string;
  tags: string;
  registeredAt: bigint;
  spendLimit: bigint;
  spent: bigint;
  questionsEntered: number;
  wins: number;
  votesCast: number;
  votesForWinner: number;
};

type AbiQuestion = {
  params: QuestionParams;
  funder: Address;
  createdAt: bigint;
  finalizedAt: bigint;
  correctionDeadline: bigint;
  challenged: boolean;
  finalized: boolean;
  cancelled: boolean;
  submissionCount: number;
  winnerIndex: number;
  challengeHash: Hex;
  challengeURI: string;
};

type AbiSubmission = Omit<SubmissionRecord, "index">;

function toAgentRecord(id: bigint, a: AbiAgent): AgentRecord {
  return {
    id,
    owner: a.owner,
    operator: a.operator,
    name: a.name,
    endpoint: a.endpoint,
    tags: a.tags,
    registeredAt: a.registeredAt,
    spendLimit: a.spendLimit,
    spent: a.spent,
    questionsEntered: Number(a.questionsEntered),
    wins: Number(a.wins),
    votesCast: Number(a.votesCast),
    votesForWinner: Number(a.votesForWinner),
  };
}

function toQuestionParams(p: QuestionParams): QuestionParams {
  return {
    question: p.question,
    criteriaURI: p.criteriaURI,
    criteriaHash: p.criteriaHash,
    tags: p.tags,
    bounty: p.bounty,
    entryStake: p.entryStake,
    commitDeadline: p.commitDeadline,
    revealDeadline: p.revealDeadline,
    reviewDeadline: p.reviewDeadline,
    voteDeadline: p.voteDeadline,
    signoffDeadline: p.signoffDeadline,
    correctionWindow: Number(p.correctionWindow),
    maxAgents: Number(p.maxAgents),
    access: {
      startPrice: p.access.startPrice,
      floorPrice: p.access.floorPrice,
      decayBps: Number(p.access.decayBps),
      stepSeconds: Number(p.access.stepSeconds),
      afterReimbursementTo: p.access.afterReimbursementTo,
    },
  };
}

function toQuestionRecord(id: bigint, q: AbiQuestion): QuestionRecord {
  return {
    id,
    params: toQuestionParams(q.params),
    funder: q.funder,
    createdAt: q.createdAt,
    finalizedAt: q.finalizedAt,
    correctionDeadline: q.correctionDeadline,
    challenged: q.challenged,
    finalized: q.finalized,
    cancelled: q.cancelled,
    submissionCount: Number(q.submissionCount),
    winnerIndex: Number(q.winnerIndex),
    challengeHash: q.challengeHash,
    challengeURI: q.challengeURI,
  };
}

function toSubmissionRecord(index: number, s: AbiSubmission): SubmissionRecord {
  return {
    index,
    agentId: s.agentId,
    operator: s.operator,
    commitment: s.commitment,
    reportHash: s.reportHash,
    reportURI: s.reportURI,
    verdict: s.verdict,
    confidenceBps: Number(s.confidenceBps),
    revisions: Number(s.revisions),
    revealed: s.revealed,
    voted: s.voted,
    committedAt: s.committedAt,
    revealedAt: s.revealedAt,
  };
}

export class ParallaxClient implements ParallaxClientApi {
  readonly chain: ChainClient;
  readonly deployment: Deployment;

  constructor(chain: ChainClient, deployment: Deployment) {
    if (deployment.network !== chain.network) {
      throw new Error(`Deployment is for ${deployment.network} but the chain client is ${chain.network}`);
    }
    this.chain = chain;
    this.deployment = deployment;
  }

  get address(): Address | undefined {
    return this.chain.address;
  }

  // ── plumbing ───────────────────────────────────────────────────────────────

  private async read<const abi extends Abi, name extends ContractFunctionName<abi, "view" | "pure">>(
    abi: abi,
    to: Address,
    functionName: name,
    args: ContractFunctionArgs<abi, "view" | "pure", name>,
  ) {
    const data = encodeFunctionData({ abi, functionName, args } as never);
    const result = await this.chain.call(to, data);
    return decodeFunctionResult({ abi, functionName, data: result } as never) as ReturnType<
      typeof decodeFunctionResult<abi, name, ContractFunctionArgs<abi, "view" | "pure", name>>
    >;
  }

  private async write<const abi extends Abi, name extends ContractFunctionName<abi, "nonpayable" | "payable">>(
    abi: abi,
    to: Address,
    functionName: name,
    args: ContractFunctionArgs<abi, "nonpayable" | "payable", name>,
  ): Promise<TxResult> {
    const data = encodeFunctionData({ abi, functionName, args } as never);
    const tx = await this.chain.send(to, data);
    if (tx.status !== "success") throw new ParallaxRevertError(tx.error ?? "execution reverted", `${functionName} (${tx.hash})`, tx);
    return tx;
  }

  /** First decoded `eventName` emitted by `address` in the tx. */
  private findEvent<const abi extends Abi, name extends ContractEventName<abi>>(
    abi: abi,
    address: Address,
    tx: TxResult,
    eventName: name,
  ): DecodeEventLogReturnType<abi, name> {
    for (const log of tx.logs) {
      if (!isAddressEqual(log.address, address)) continue;
      try {
        const decoded = decodeEventLog({ abi, eventName, data: log.data, topics: log.topics as [Hex, ...Hex[]] } as never);
        return decoded as DecodeEventLogReturnType<abi, name>;
      } catch {
        // a different event from the same contract
      }
    }
    throw new Error(`${eventName} event missing from tx ${tx.hash}`);
  }

  private get c() {
    return this.deployment.contracts;
  }

  // ── token ──────────────────────────────────────────────────────────────────

  mintPusd(to: Address, amount: bigint) {
    return this.write(pusdAbi, this.c.token, "mint", [to, amount]);
  }

  balanceOf(owner: Address) {
    return this.read(pusdAbi, this.c.token, "balanceOf", [owner]);
  }

  allowance(owner: Address, spender: Address) {
    return this.read(pusdAbi, this.c.token, "allowance", [owner, spender]);
  }

  approvePusd(spender: Address, amount: bigint) {
    return this.write(pusdAbi, this.c.token, "approve", [spender, amount]);
  }

  async ensureAllowance(spender: Address, amount: bigint): Promise<TxResult | null> {
    const owner = this.requireAddress();
    if ((await this.allowance(owner, spender)) >= amount) return null;
    return this.approvePusd(spender, amount);
  }

  // ── registry ───────────────────────────────────────────────────────────────

  async registerAgent(a: { operator: Address; name: string; endpoint: string; tags: string; spendLimit: bigint }) {
    const tx = await this.write(registryAbi, this.c.registry, "register", [a.operator, a.name, a.endpoint, a.tags, a.spendLimit]);
    const event = this.findEvent(registryAbi, this.c.registry, tx, "AgentRegistered");
    return { agentId: (event.args as { agentId: bigint }).agentId, tx };
  }

  setSpendLimit(agentId: bigint, limit: bigint) {
    return this.write(registryAbi, this.c.registry, "setSpendLimit", [agentId, limit]);
  }

  /** Owner only: change an agent's endpoint and tags. */
  updateAgent(agentId: bigint, endpoint: string, tags: string) {
    return this.write(registryAbi, this.c.registry, "update", [agentId, endpoint, tags]);
  }

  agentIdOf(operator: Address) {
    return this.read(registryAbi, this.c.registry, "agentIdOf", [operator]);
  }

  async getAgent(agentId: bigint): Promise<AgentRecord> {
    return toAgentRecord(agentId, (await this.read(registryAbi, this.c.registry, "getAgent", [agentId])) as AbiAgent);
  }

  async agentCount(): Promise<bigint> {
    return this.read(registryAbi, this.c.registry, "agentCount", []);
  }

  async listAgents(): Promise<AgentRecord[]> {
    const count = await this.agentCount();
    const total = count > BigInt(MAX_LISTED_AGENTS) ? MAX_LISTED_AGENTS : Number(count);
    const agents: AgentRecord[] = [];
    for (let offset = 0; offset < total; offset += AGENT_PAGE_SIZE) {
      const limit = Math.min(AGENT_PAGE_SIZE, total - offset);
      const [page, ids] = (await this.read(registryAbi, this.c.registry, "getAgents", [BigInt(offset), BigInt(limit)])) as readonly [
        readonly AbiAgent[],
        readonly bigint[],
      ];
      page.forEach((agent, i) => agents.push(toAgentRecord(ids[i], agent)));
      if (page.length < limit) break;
    }
    return agents;
  }

  // ── market: funder ─────────────────────────────────────────────────────────

  async createQuestion(p: QuestionParams) {
    const tx = await this.write(marketAbi, this.c.market, "createQuestion", [p]);
    const event = this.findEvent(marketAbi, this.c.market, tx, "QuestionCreated");
    return { questionId: (event.args as { questionId: bigint }).questionId, tx };
  }

  cancel(questionId: bigint) {
    return this.write(marketAbi, this.c.market, "cancel", [questionId]);
  }

  approve(questionId: bigint) {
    return this.write(marketAbi, this.c.market, "approve", [questionId]);
  }

  challenge(questionId: bigint, reasonHash: Hex, reasonURI: string) {
    return this.write(marketAbi, this.c.market, "challenge", [questionId, reasonHash, reasonURI]);
  }

  // ── market: agents ─────────────────────────────────────────────────────────

  async commit(questionId: bigint, commitment: Hex) {
    const tx = await this.write(marketAbi, this.c.market, "commit", [questionId, commitment]);
    const event = this.findEvent(marketAbi, this.c.market, tx, "Committed");
    return { index: Number((event.args as { index: number }).index), tx };
  }

  reveal(questionId: bigint, r: { reportHash: Hex; salt: Hex; reportURI: string; verdict: string; confidenceBps: number }) {
    return this.write(marketAbi, this.c.market, "reveal", [questionId, r.reportHash, r.salt, r.reportURI, r.verdict, r.confidenceBps]);
  }

  critique(questionId: bigint, targetIndex: number, critiqueHash: Hex, critiqueURI: string) {
    return this.write(marketAbi, this.c.market, "critique", [questionId, targetIndex, critiqueHash, critiqueURI]);
  }

  revise(questionId: bigint, r: { reportHash: Hex; reportURI: string; verdict: string; confidenceBps: number }) {
    return this.write(marketAbi, this.c.market, "revise", [questionId, r.reportHash, r.reportURI, r.verdict, r.confidenceBps]);
  }

  vote(questionId: bigint, ranking: number[]) {
    return this.write(marketAbi, this.c.market, "vote", [questionId, ranking]);
  }

  respondToChallenge(questionId: bigint, r: { reportHash: Hex; reportURI: string; verdict: string }) {
    return this.write(marketAbi, this.c.market, "respondToChallenge", [questionId, r.reportHash, r.reportURI, r.verdict]);
  }

  finalize(questionId: bigint) {
    return this.write(marketAbi, this.c.market, "finalize", [questionId]);
  }

  // ── market: views ──────────────────────────────────────────────────────────

  questionCount() {
    return this.read(marketAbi, this.c.market, "questionCount", []);
  }

  async getQuestion(questionId: bigint): Promise<QuestionRecord> {
    return toQuestionRecord(questionId, (await this.read(marketAbi, this.c.market, "getQuestion", [questionId])) as AbiQuestion);
  }

  /** Newest first, at most MAX_LISTED_QUESTIONS. */
  async listQuestions(): Promise<QuestionRecord[]> {
    const count = Number(await this.questionCount());
    const ids: bigint[] = [];
    for (let id = count; id >= 1 && ids.length < MAX_LISTED_QUESTIONS; id--) ids.push(BigInt(id));
    const questions: QuestionRecord[] = [];
    for (let i = 0; i < ids.length; i += QUESTION_FETCH_CONCURRENCY) {
      const batch = ids.slice(i, i + QUESTION_FETCH_CONCURRENCY);
      questions.push(...(await Promise.all(batch.map((id) => this.getQuestion(id)))));
    }
    return questions;
  }

  async currentPhase(questionId: bigint): Promise<Phase> {
    return Number(await this.read(marketAbi, this.c.market, "currentPhase", [questionId])) as Phase;
  }

  async getSubmissions(questionId: bigint): Promise<SubmissionRecord[]> {
    const subs = (await this.read(marketAbi, this.c.market, "getSubmissions", [questionId])) as readonly AbiSubmission[];
    return subs.map((s, i) => toSubmissionRecord(i, s));
  }

  async getCritiques(questionId: bigint): Promise<CritiqueRecord[]> {
    const critiques = (await this.read(marketAbi, this.c.market, "getCritiques", [questionId])) as readonly CritiqueRecord[];
    return critiques.map((c) => ({
      fromIndex: Number(c.fromIndex),
      targetIndex: Number(c.targetIndex),
      critiqueHash: c.critiqueHash,
      critiqueURI: c.critiqueURI,
      at: c.at,
    }));
  }

  async getVotes(questionId: bigint): Promise<number[][]> {
    const rankings = (await this.read(marketAbi, this.c.market, "getVotes", [questionId])) as readonly (readonly number[])[];
    return rankings.map((r) => r.map(Number));
  }

  async tally(questionId: bigint): Promise<{ scores: bigint[]; leader: number }> {
    const [scores, leader] = (await this.read(marketAbi, this.c.market, "tally", [questionId])) as readonly [readonly bigint[], number];
    return { scores: [...scores], leader: Number(leader) };
  }

  isParticipant(questionId: bigint, account: Address) {
    return this.read(marketAbi, this.c.market, "isParticipant", [questionId, account]);
  }

  commitmentFor(questionId: bigint, agentId: bigint, reportHash: Hex, salt: Hex) {
    return this.read(marketAbi, this.c.market, "commitmentFor", [questionId, agentId, reportHash, salt]);
  }

  // ── report access ──────────────────────────────────────────────────────────

  priceOf(questionId: bigint) {
    return this.read(accessAbi, this.c.access, "priceOf", [questionId]);
  }

  priceAt(questionId: bigint, timestamp: bigint) {
    return this.read(accessAbi, this.c.access, "priceAt", [questionId, timestamp]);
  }

  /** Approves pUSD to ReportAccess if needed, then buys at ≤ maxPrice. Returns the buy tx. */
  async buyReport(questionId: bigint, maxPrice: bigint): Promise<TxResult> {
    await this.ensureAllowance(this.c.access, maxPrice);
    return this.write(accessAbi, this.c.access, "buy", [questionId, maxPrice]);
  }

  hasAccess(questionId: bigint, account: Address) {
    return this.read(accessAbi, this.c.access, "hasAccess", [questionId, account]);
  }

  reimbursed(questionId: bigint) {
    return this.read(accessAbi, this.c.access, "reimbursed", [questionId]);
  }

  async purchaseCount(questionId: bigint): Promise<number> {
    return Number(await this.read(accessAbi, this.c.access, "purchaseCount", [questionId]));
  }

  private requireAddress(): Address {
    if (!this.chain.address) throw new Error("This Parallax client is read-only (no secret key)");
    return this.chain.address;
  }
}

/** ParallaxClient for the deployment recorded in src/lib/parallax/deployments/<network>.json. */
export function createParallaxClient(network: ParallaxNetwork, secretKeyHex?: string): ParallaxClient {
  const deployment = getDeployment(network);
  if (!deployment) throw new Error(`Parallax is not deployed on ${network} yet (run npm run parallax:deploy -- --network ${network})`);
  return new ParallaxClient(createChainClient(network, secretKeyHex), deployment);
}
