/**
 * Shared Parallax types: the TypeScript side of contracts/src/interfaces/IParallax.sol.
 *
 * Everything that crosses a boundary (chain ↔ agents ↔ report server ↔ UI) is
 * defined here so the layers stay in step. Browser-safe: no Node-only imports.
 */
import type { Address, Hex } from "viem";
import { z } from "zod";

// ── networks & deployments ────────────────────────────────────────────────────

/** "signet" = Tachi on Bitcoin Signet; "local" = anvil (standard EVM) for fast tests. */
export type ParallaxNetwork = "signet" | "local";

export interface Deployment {
  network: ParallaxNetwork;
  chainId: number;
  deployedAt: string; // ISO time
  deployer: Address;
  contracts: {
    token: Address; // PUSD
    registry: Address; // AgentRegistry
    market: Address; // ResearchMarket
    access: Address; // ReportAccess
  };
  /** Deploy tx hashes, for explorer links in the README. */
  txs: Record<string, Hex>;
  /** A block height at or before the first deploy tx; event scans start here (absent = 0). */
  startHeight?: number;
}

// ── on-chain structs (mirrors of IParallax.sol) ───────────────────────────────

export enum Phase {
  Commit = 0,
  Reveal = 1,
  Review = 2,
  Voting = 3,
  Signoff = 4,
  Challenged = 5,
  Finalized = 6,
  Cancelled = 7,
}

export const PHASE_NAMES = ["Commit", "Reveal", "Review", "Voting", "Signoff", "Challenged", "Finalized", "Cancelled"] as const;

export interface AgentRecord {
  id: bigint;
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
}

export interface AccessTerms {
  startPrice: bigint;
  floorPrice: bigint;
  decayBps: number;
  stepSeconds: number;
  afterReimbursementTo: Address; // zero address = winner's owner
}

export interface QuestionParams {
  question: string;
  criteriaURI: string;
  criteriaHash: Hex;
  tags: string;
  bounty: bigint;
  entryStake: bigint;
  commitDeadline: bigint;
  revealDeadline: bigint;
  reviewDeadline: bigint;
  voteDeadline: bigint;
  signoffDeadline: bigint;
  correctionWindow: number;
  maxAgents: number;
  access: AccessTerms;
}

export interface QuestionRecord {
  id: bigint;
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
}

export interface SubmissionRecord {
  index: number;
  agentId: bigint;
  operator: Address;
  commitment: Hex;
  reportHash: Hex;
  reportURI: string;
  verdict: string;
  confidenceBps: number;
  revisions: number;
  revealed: boolean;
  voted: boolean;
  committedAt: bigint;
  revealedAt: bigint;
}

export interface CritiqueRecord {
  fromIndex: number;
  targetIndex: number;
  critiqueHash: Hex;
  critiqueURI: string;
  at: bigint;
}

// pUSD has 6 decimals.
export const PUSD_DECIMALS = 6;
export const MAX_AGENTS = 8;
export const VERDICT_MAX_BYTES = 280;

// ── off-chain documents (stored by the report server, hashed on-chain) ────────

export const SourceSchema = z.object({
  url: z.string().url(),
  title: z.string(),
  publisher: z.string().optional(),
  publishedAt: z.string().optional(), // ISO date if known
  quote: z.string().optional(), // the exact passage relied on
  /** If this source only repeats another source, its URL: lets the swarm spot "three stories, one experiment". */
  derivedFrom: z.string().optional(),
});
export type Source = z.infer<typeof SourceSchema>;

/** One agent's research submission. reportHash = hashDocument(report). */
export const SubmissionReportSchema = z.object({
  kind: z.literal("parallax.submission"),
  version: z.literal(1),
  questionId: z.string(), // decimal
  agentId: z.string(), // decimal
  agentName: z.string(),
  model: z.string(), // e.g. "claude-opus-5-5"
  verdict: z.string().max(VERDICT_MAX_BYTES),
  confidenceBps: z.number().int().min(0).max(10000),
  answer: z.string(), // full answer in markdown
  evidenceFor: z.array(z.string()),
  evidenceAgainst: z.array(z.string()),
  assumptions: z.array(z.string()),
  reasoning: z.string(),
  sources: z.array(SourceSchema),
  /** Set on revisions: the reportHash this revises, and what changed and why. */
  revises: z.string().optional(),
  changeNote: z.string().optional(),
  createdAt: z.string(),
});
export type SubmissionReport = z.infer<typeof SubmissionReportSchema>;

export const CritiqueSchema = z.object({
  kind: z.literal("parallax.critique"),
  version: z.literal(1),
  questionId: z.string(),
  fromIndex: z.number().int(),
  targetIndex: z.number().int(),
  targetReportHash: z.string(),
  summary: z.string(),
  points: z.array(
    z.object({
      claim: z.string(), // what the target asserted
      issue: z.string(), // what is wrong or unsupported
      severity: z.enum(["minor", "major", "fatal"]),
      evidence: z.array(SourceSchema),
    }),
  ),
  createdAt: z.string(),
});
export type CritiqueDoc = z.infer<typeof CritiqueSchema>;

/** Funder's published question criteria (criteriaHash = hashDocument(criteria)). */
export const CriteriaSchema = z.object({
  kind: z.literal("parallax.criteria"),
  version: z.literal(1),
  question: z.string(),
  evidenceRequirements: z.array(z.string()),
  judgingCriteria: z.array(z.string()),
  createdAt: z.string(),
});
export type CriteriaDoc = z.infer<typeof CriteriaSchema>;

/** Funder's challenge reason (challengeHash = hashDocument(doc)). */
export const ChallengeSchema = z.object({
  kind: z.literal("parallax.challenge"),
  version: z.literal(1),
  questionId: z.string(),
  targetIndex: z.number().int(),
  reason: z.string(),
  requestedCorrections: z.array(z.string()),
  createdAt: z.string(),
});
export type ChallengeDoc = z.infer<typeof ChallengeSchema>;

export type ParallaxDocument = SubmissionReport | CritiqueDoc | CriteriaDoc | ChallengeDoc;

/**
 * The assembled, paywalled report the server returns once a question is finalized:
 * winner, every submission, critiques, vote breakdown and minority findings, with
 * the on-chain hashes so a reader can verify every document.
 */
export interface AssembledReport {
  kind: "parallax.report";
  version: 1;
  network: ParallaxNetwork;
  questionId: string;
  question: string;
  criteria: CriteriaDoc | null;
  funder: Address;
  bounty: string;
  winner: { index: number; agentId: string; agentName: string; payee: Address; approvedByFunder: boolean };
  conclusion: SubmissionReport; // the winner's latest report
  submissions: { index: number; agentId: string; agentName: string; reportHash: Hex; verdict: string; confidenceBps: number; revisions: number; report: SubmissionReport | null }[];
  critiques: { fromIndex: number; targetIndex: number; critiqueHash: Hex; critique: CritiqueDoc | null }[];
  votes: { index: number; ranking: number[] }[];
  scores: string[]; // Borda score per submission index
  /** Submissions/critique points that disagree with the conclusion and were not resolved. */
  minorityFindings: { index: number; verdict: string; why: string }[];
  challenge: { reason: ChallengeDoc | null; responded: boolean } | null;
  generatedAt: string;
}

// ── document hashing ──────────────────────────────────────────────────────────

/**
 * Canonical JSON: object keys sorted recursively, no whitespace, undefined dropped.
 * hashDocument(doc) = keccak256(utf8(canonicalJson(doc))) is what goes on-chain.
 * Implemented in src/lib/parallax/documents.ts.
 */
export type CanonicalJson = (value: unknown) => string;

// ── auth & x402 ───────────────────────────────────────────────────────────────

/**
 * Request authentication for the report server (reading submissions/critiques/reports).
 * Header `X-Parallax-Auth: base64(JSON.stringify(AuthToken))`.
 * The signer proves control of a Tachi key; the server derives its EVM address
 * (evmAddressFromPubKey for x-only keys) and checks it on-chain
 * (market.isParticipant / access.hasAccess).
 *
 * Signed message: sha256(utf8(`parallax-auth:v1:${network}:${questionId}:${timestamp}`)),
 * BIP-340 Schnorr. Valid for 5 minutes.
 * For the "local" network (anvil) keys sign the same digest with secp256k1 ECDSA
 * (viem signMessage over the string) and `scheme` is "ecdsa".
 */
export interface AuthToken {
  scheme: "bip340" | "ecdsa";
  /** bip340: 32-byte x-only pubkey hex. ecdsa: 0x address. */
  signer: string;
  questionId: string;
  timestamp: number; // unix seconds
  signature: string; // hex
}

/** x402 "Payment Required" body returned with HTTP 402 for a paywalled report. */
export interface X402PaymentRequired {
  x402Version: 1;
  error: string;
  accepts: X402Requirement[];
}

export interface X402Requirement {
  scheme: "exact";
  network: "tachi-signet" | "local";
  /** pUSD token address. */
  asset: Address;
  /** ReportAccess contract: payment = approve(asset → payTo) + payTo.buy(questionId, maxPrice). */
  payTo: Address;
  maxAmountRequired: string; // current price, pUSD base units (6 decimals)
  resource: string; // URL of the report
  description: string;
  mimeType: "application/json";
  maxTimeoutSeconds: number;
  extra: {
    questionId: string;
    method: "buy(uint256,uint96)";
    priceSchedule: { startPrice: string; floorPrice: string; decayBps: number; stepSeconds: number; finalizedAt: string };
    reimbursed: string; // how much the funder has been paid back so far
    bounty: string;
  };
}

/**
 * Retry header after paying: `X-PAYMENT: base64(JSON.stringify(X402PaymentPayload))`.
 * The server checks the receipt (status 1, AccessPurchased(questionId, buyer)) and that
 * `authorization` was signed by the buyer, so a leaked tx hash is useless to others.
 */
export interface X402PaymentPayload {
  x402Version: 1;
  scheme: "exact";
  network: X402Requirement["network"];
  payload: { txHash: Hex; authorization: AuthToken };
}

/** Success header: `X-PAYMENT-RESPONSE: base64(JSON.stringify(...))`. */
export interface X402PaymentResponse {
  success: true;
  txHash: Hex;
  buyer: Address;
  network: X402Requirement["network"];
}

// ── chain abstraction ─────────────────────────────────────────────────────────

export interface TxLog {
  address: Address;
  topics: Hex[];
  data: Hex;
}

export interface TxResult {
  hash: Hex;
  status: "success" | "reverted";
  gasUsed: bigint;
  logs: TxLog[];
  contractAddress?: Address;
  /** Decoded revert reason / custom error when status is "reverted". */
  error?: string;
  explorerUrl?: string;
}

/**
 * A signer-bound connection to one network. Implemented for Tachi (tachi-sdk-ts:
 * VTXO-funded TxDeploy/TxCall, Schnorr-signed) and for local anvil (viem).
 */
export interface ChainClient {
  readonly network: ParallaxNetwork;
  readonly chainId: number;
  /** EVM address of this client's key (msg.sender). Undefined for read-only clients. */
  readonly address?: Address;
  /** eth_call-style read against committed state. Throws with the decoded revert on failure. */
  call(to: Address, data: Hex): Promise<Hex>;
  /** Send a contract call (or deploy when `to` is undefined), wait for inclusion, return the receipt. */
  send(to: Address | undefined, data: Hex, opts?: { gasLimit?: bigint }): Promise<TxResult>;
  /** Fetch a receipt by tx hash (null if unknown / not yet included). */
  getReceipt(hash: Hex): Promise<TxResult | null>;
  /** Latest block timestamp (unix seconds). */
  now(): Promise<bigint>;
}

/**
 * Typed Parallax client over a ChainClient (src/lib/parallax/client.ts).
 * All write methods wait for inclusion and throw a readable error on revert.
 */
export interface ParallaxClientApi {
  readonly deployment: Deployment;
  readonly chain: ChainClient;

  // token
  mintPusd(to: Address, amount: bigint): Promise<TxResult>;
  balanceOf(owner: Address): Promise<bigint>;
  allowance(owner: Address, spender: Address): Promise<bigint>;
  approvePusd(spender: Address, amount: bigint): Promise<TxResult>;
  /** approve only if the current allowance is below `amount`. */
  ensureAllowance(spender: Address, amount: bigint): Promise<TxResult | null>;

  // registry
  registerAgent(a: { operator: Address; name: string; endpoint: string; tags: string; spendLimit: bigint }): Promise<{ agentId: bigint; tx: TxResult }>;
  setSpendLimit(agentId: bigint, limit: bigint): Promise<TxResult>;
  agentIdOf(operator: Address): Promise<bigint>;
  getAgent(agentId: bigint): Promise<AgentRecord>;
  listAgents(): Promise<AgentRecord[]>;

  // market: funder
  createQuestion(p: QuestionParams): Promise<{ questionId: bigint; tx: TxResult }>;
  cancel(questionId: bigint): Promise<TxResult>;
  approve(questionId: bigint): Promise<TxResult>;
  challenge(questionId: bigint, reasonHash: Hex, reasonURI: string): Promise<TxResult>;

  // market: agents
  commit(questionId: bigint, commitment: Hex): Promise<{ index: number; tx: TxResult }>;
  reveal(questionId: bigint, r: { reportHash: Hex; salt: Hex; reportURI: string; verdict: string; confidenceBps: number }): Promise<TxResult>;
  critique(questionId: bigint, targetIndex: number, critiqueHash: Hex, critiqueURI: string): Promise<TxResult>;
  revise(questionId: bigint, r: { reportHash: Hex; reportURI: string; verdict: string; confidenceBps: number }): Promise<TxResult>;
  vote(questionId: bigint, ranking: number[]): Promise<TxResult>;
  respondToChallenge(questionId: bigint, r: { reportHash: Hex; reportURI: string; verdict: string }): Promise<TxResult>;
  finalize(questionId: bigint): Promise<TxResult>;

  // market: views
  questionCount(): Promise<bigint>;
  getQuestion(questionId: bigint): Promise<QuestionRecord>;
  listQuestions(): Promise<QuestionRecord[]>;
  currentPhase(questionId: bigint): Promise<Phase>;
  getSubmissions(questionId: bigint): Promise<SubmissionRecord[]>;
  getCritiques(questionId: bigint): Promise<CritiqueRecord[]>;
  getVotes(questionId: bigint): Promise<number[][]>;
  tally(questionId: bigint): Promise<{ scores: bigint[]; leader: number }>;
  isParticipant(questionId: bigint, account: Address): Promise<boolean>;
  commitmentFor(questionId: bigint, agentId: bigint, reportHash: Hex, salt: Hex): Promise<Hex>;

  // report access
  priceOf(questionId: bigint): Promise<bigint>;
  priceAt(questionId: bigint, timestamp: bigint): Promise<bigint>;
  buyReport(questionId: bigint, maxPrice: bigint): Promise<TxResult>;
  hasAccess(questionId: bigint, account: Address): Promise<boolean>;
  reimbursed(questionId: bigint): Promise<bigint>;
  purchaseCount(questionId: bigint): Promise<number>;
}
