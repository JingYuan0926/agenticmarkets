/**
 * X-Parallax-Auth parsing and the on-chain permission checks behind it.
 * Server-only (runs against the read-only ParallaxClient in ServerContext).
 */
import { isAddressEqual, zeroAddress, type Address } from "viem";
import { z } from "zod";
import { decodeHeaderJson, PARALLAX_AUTH_HEADER } from "../http";
import { verifyAuthToken } from "../signer";
import type { AuthToken, ParallaxClientApi, ParallaxNetwork } from "../types";
import { HttpError } from "./context";

/** Tokens older than this are rejected (matches the signer's default). */
export const AUTH_MAX_AGE_SEC = 300;

const MAX_AUTH_HEADER_CHARS = 2048;

export const AuthTokenSchema = z.object({
  scheme: z.enum(["bip340", "ecdsa"]),
  signer: z.string().regex(/^(0x)?[0-9a-fA-F]{40,64}$/, "signer must be an x-only pubkey or 0x address"),
  questionId: z.string().regex(/^\d{1,78}$/, "questionId must be a decimal string"),
  timestamp: z.number().int().nonnegative(),
  signature: z.string().regex(/^(0x)?[0-9a-fA-F]{128,132}$/, "signature must be hex"),
});

/** Decode a base64(JSON(AuthToken)) header value. Throws HttpError 401. */
export function parseAuthToken(value: string): AuthToken {
  if (value.length > MAX_AUTH_HEADER_CHARS) throw new HttpError(401, "X-Parallax-Auth is too long");
  let raw: unknown;
  try {
    raw = decodeHeaderJson(value);
  } catch {
    throw new HttpError(401, "X-Parallax-Auth must be base64(JSON(AuthToken))");
  }
  const parsed = AuthTokenSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(401, `X-Parallax-Auth is malformed: ${parsed.error.issues.map((i) => `${i.path.join(".") || "token"}: ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}

/** Verify a token's signature and freshness and return the signer's EVM address. Throws HttpError 401. */
export function verifyToken(network: ParallaxNetwork, token: AuthToken, expectedQuestionId?: string): Address {
  if (expectedQuestionId !== undefined && token.questionId !== expectedQuestionId) {
    throw new HttpError(401, `Auth token was signed for question ${token.questionId}, not ${expectedQuestionId}`);
  }
  try {
    return verifyAuthToken(network, token, AUTH_MAX_AGE_SEC).address;
  } catch (e) {
    throw new HttpError(401, `Auth token rejected: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * The caller's verified EVM address from X-Parallax-Auth, or null when the
 * header is absent. Invalid / expired / wrong-question tokens throw 401.
 * `expectedQuestionId` undefined = any question (criteria uploads).
 */
export function authenticate(request: Request, network: ParallaxNetwork, expectedQuestionId?: string): Address | null {
  const header = request.headers.get(PARALLAX_AUTH_HEADER);
  if (!header) return null;
  return verifyToken(network, parseAuthToken(header.trim()), expectedQuestionId);
}

export function requireAuth(request: Request, network: ParallaxNetwork, expectedQuestionId?: string): Address {
  const address = authenticate(request, network, expectedQuestionId);
  if (!address) throw new HttpError(401, "X-Parallax-Auth header required");
  return address;
}

/** Funder, revealed agents (owner/operator) or a report buyer. */
export async function canReadQuestion(client: ParallaxClientApi, questionId: bigint, account: Address): Promise<boolean> {
  const [participant, access] = await Promise.all([client.isParticipant(questionId, account), client.hasAccess(questionId, account)]);
  return participant || access;
}

export async function requireQuestionExists(client: ParallaxClientApi, questionId: bigint): Promise<void> {
  if (questionId < BigInt(1) || questionId > (await client.questionCount())) {
    throw new HttpError(404, `Question ${questionId} does not exist`);
  }
}

export async function requireAgentOperator(client: ParallaxClientApi, agentId: bigint, account: Address): Promise<void> {
  if (agentId < BigInt(1)) throw new HttpError(400, "agentId must be ≥ 1");
  const registeredId = await client.agentIdOf(account);
  if (registeredId !== agentId) {
    throw new HttpError(403, `Signer ${account} is not the registered operator of agent ${agentId}`);
  }
}

export async function requireSubmissionOperator(
  client: ParallaxClientApi,
  questionId: bigint,
  index: number,
  account: Address,
): Promise<void> {
  await requireQuestionExists(client, questionId);
  const submissions = await client.getSubmissions(questionId);
  const submission = submissions[index];
  if (!submission) throw new HttpError(400, `Question ${questionId} has no submission #${index}`);
  if (isAddressEqual(submission.operator, zeroAddress) || !isAddressEqual(submission.operator, account)) {
    throw new HttpError(403, `Signer ${account} is not the operator of submission #${index} on question ${questionId}`);
  }
}

export async function requireFunder(client: ParallaxClientApi, questionId: bigint, account: Address): Promise<void> {
  await requireQuestionExists(client, questionId);
  const question = await client.getQuestion(questionId);
  if (!isAddressEqual(question.funder, account)) {
    throw new HttpError(403, `Signer ${account} is not the funder of question ${questionId}`);
  }
}
