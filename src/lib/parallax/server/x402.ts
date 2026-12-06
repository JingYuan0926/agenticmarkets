/**
 * x402 paywall for assembled reports (server-only).
 *
 * 402 body: X402PaymentRequired built from the on-chain price, schedule,
 * reimbursement and bounty. Payment = approve(pUSD → ReportAccess) +
 * ReportAccess.buy(questionId, maxPrice), then a retry carrying
 * `X-PAYMENT: base64(JSON(X402PaymentPayload))`. The payload's authorization
 * must be signed by the buyer named in the AccessPurchased log, so a tx hash
 * replayed by anyone else is rejected.
 */
import { decodeEventLog, isAddressEqual, parseAbiItem, type Address, type Hex } from "viem";
import { z } from "zod";
import { decodeHeaderJson, encodeHeaderJson, PAYMENT_PENDING_ERROR } from "../http";
import type { QuestionRecord, X402PaymentPayload, X402PaymentRequired, X402PaymentResponse, X402Requirement } from "../types";
import { AuthTokenSchema, verifyToken } from "./auth";
import { HttpError, type ServerContext } from "./context";

/** From IReportAccess (source of truth: contracts/src/interfaces/IParallax.sol). */
const accessPurchasedEvent = parseAbiItem(
  "event AccessPurchased(uint256 indexed questionId, address indexed buyer, uint256 indexed agentId, uint96 price, uint96 toFunder, uint96 toOther, address otherPayee)",
);

/** How long a quoted price is meant to be honoured by the client (approve + buy on Tachi takes a few blocks). */
export const X402_TIMEOUT_SECONDS = 600;

const MAX_PAYMENT_HEADER_CHARS = 4096;

export async function buildPaymentRequired(
  ctx: ServerContext,
  question: QuestionRecord,
  resource: string,
  error = "Payment required to read this report",
): Promise<X402PaymentRequired> {
  const questionId = question.id;
  const [price, reimbursed] = await Promise.all([ctx.client.priceOf(questionId), ctx.client.reimbursed(questionId)]);
  const terms = question.params.access;
  const requirement: X402Requirement = {
    scheme: "exact",
    network: ctx.x402Network,
    asset: ctx.deployment.contracts.token,
    payTo: ctx.deployment.contracts.access,
    maxAmountRequired: price.toString(),
    resource,
    description: `Parallax research report for question ${questionId}: ${truncate(question.params.question, 200)}`,
    mimeType: "application/json",
    maxTimeoutSeconds: X402_TIMEOUT_SECONDS,
    extra: {
      questionId: questionId.toString(),
      method: "buy(uint256,uint96)",
      priceSchedule: {
        startPrice: terms.startPrice.toString(),
        floorPrice: terms.floorPrice.toString(),
        decayBps: terms.decayBps,
        stepSeconds: terms.stepSeconds,
        finalizedAt: question.finalizedAt.toString(),
      },
      reimbursed: reimbursed.toString(),
      bounty: question.params.bounty.toString(),
    },
  };
  return { x402Version: 1, error, accepts: [requirement] };
}

const PaymentPayloadSchema = z.object({
  x402Version: z.literal(1),
  scheme: z.literal("exact"),
  network: z.enum(["tachi-signet", "local"]),
  payload: z.object({
    txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "txHash must be a 32-byte 0x hex string"),
    authorization: AuthTokenSchema,
  }),
});

/** Decode `X-PAYMENT`. Malformed → HttpError 400. */
export function parsePaymentHeader(value: string): X402PaymentPayload {
  if (value.length > MAX_PAYMENT_HEADER_CHARS) throw new HttpError(400, "X-PAYMENT is too long");
  let raw: unknown;
  try {
    raw = decodeHeaderJson(value);
  } catch {
    throw new HttpError(400, "X-PAYMENT must be base64(JSON(X402PaymentPayload))");
  }
  const parsed = PaymentPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, `X-PAYMENT is malformed: ${parsed.error.issues.map((i) => `${i.path.join(".") || "payload"}: ${i.message}`).join("; ")}`);
  }
  const p = parsed.data;
  return { ...p, payload: { ...p.payload, txHash: p.payload.txHash.toLowerCase() as Hex } };
}

/** A payment that parsed but does not grant access. Answered with 402 (plus the requirements). */
export class PaymentRejected extends Error {
  override name = "PaymentRejected";
}

/**
 * Verify a decoded payment for `questionId`: buyer signature, receipt success,
 * an AccessPurchased(questionId, buyer) log from this deployment's access
 * contract, and hasAccess on-chain. Returns the X-PAYMENT-RESPONSE body.
 */
export async function verifyPayment(ctx: ServerContext, questionId: bigint, payment: X402PaymentPayload): Promise<X402PaymentResponse> {
  if (payment.network !== ctx.x402Network) {
    throw new PaymentRejected(`Payment is for network ${payment.network}; this report is sold on ${ctx.x402Network}`);
  }
  let buyer: Address;
  try {
    buyer = verifyToken(ctx.network, payment.payload.authorization, questionId.toString());
  } catch (e) {
    throw new PaymentRejected(`Payment authorization invalid: ${e instanceof Error ? e.message : String(e)}`);
  }

  const txHash = payment.payload.txHash;
  const receipt = await ctx.client.chain.getReceipt(txHash);
  if (!receipt) throw new PaymentRejected(`${PAYMENT_PENDING_ERROR}: ${txHash}`);
  if (receipt.status !== "success") {
    throw new PaymentRejected(`Payment transaction ${txHash} reverted${receipt.error ? `: ${receipt.error}` : ""}`);
  }

  const accessContract = ctx.deployment.contracts.access;
  let purchasedBySomeoneElse = false;
  let found = false;
  for (const log of receipt.logs) {
    if (!isAddressEqual(log.address, accessContract)) continue;
    let args: { questionId: bigint; buyer: Address };
    try {
      args = decodeEventLog({ abi: [accessPurchasedEvent], data: log.data, topics: log.topics as [Hex, ...Hex[]] }).args;
    } catch {
      continue; // another event from the access contract
    }
    if (args.questionId !== questionId) continue;
    if (isAddressEqual(args.buyer, buyer)) {
      found = true;
      break;
    }
    purchasedBySomeoneElse = true;
  }
  if (!found) {
    throw new PaymentRejected(
      purchasedBySomeoneElse
        ? `Transaction ${txHash} bought access for a different account than the one that signed the authorization`
        : `Transaction ${txHash} contains no AccessPurchased(${questionId}) event from ${accessContract}`,
    );
  }
  if (!(await ctx.client.hasAccess(questionId, buyer))) {
    throw new PaymentRejected(`ReportAccess.hasAccess(${questionId}, ${buyer}) is false`);
  }
  return { success: true, txHash, buyer, network: ctx.x402Network };
}

export function encodePaymentResponse(response: X402PaymentResponse): string {
  return encodeHeaderJson(response);
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
