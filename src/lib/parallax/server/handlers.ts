/**
 * Report server HTTP handlers as plain (Request) => Promise<Response> functions,
 * wrapped by the thin Next routes under src/app/api/parallax/ and callable
 * in-process from tests. Server-only.
 *
 *   POST /api/parallax/documents                       {network, doc} + X-Parallax-Auth
 *   GET  /api/parallax/documents/<hash>?network=&questionId=
 *   GET  /api/parallax/questions/<id>/report?network=   (x402 paywall)
 *
 * Errors are JSON `{ error }` with 400/401/403/404/409/413/503; an unpaid
 * report is 402 with an X402PaymentRequired body.
 */
import { canonicalJson, hashDocument, parseDocument } from "../documents";
import { PARALLAX_AUTH_HEADER, PAYMENT_HEADER, PAYMENT_RESPONSE_HEADER } from "../http";
import { PHASE_NAMES, type ParallaxDocument, type ParallaxNetwork } from "../types";
import {
  authenticate,
  canReadQuestion,
  requireAgentOperator,
  requireAuth,
  requireFunder,
  requireQuestionExists,
  requireSubmissionOperator,
} from "./auth";
import { defaultContextResolver, HttpError, resolveNetwork, type ContextResolver } from "./context";
import { assembleReport } from "./report";
import { DocumentStore, normalizeHash } from "./store";
import { buildPaymentRequired, encodePaymentResponse, parsePaymentHeader, PaymentRejected, verifyPayment } from "./x402";

export const MAX_DOCUMENT_BYTES = 256 * 1024;

export interface ParallaxServerDeps {
  store: DocumentStore;
  resolveContext: ContextResolver;
  /** Origin used in returned URIs; defaults to PARALLAX_PUBLIC_URL, then the request's origin. */
  publicUrl?: string;
}

export interface ParallaxHandlers {
  uploadDocument(request: Request): Promise<Response>;
  getDocument(request: Request, hash: string): Promise<Response>;
  getReport(request: Request, questionId: string): Promise<Response>;
  options(request: Request): Response;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": `Content-Type, ${PARALLAX_AUTH_HEADER}, ${PAYMENT_HEADER}`,
  "Access-Control-Expose-Headers": PAYMENT_RESPONSE_HEADER,
  "Access-Control-Max-Age": "600",
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS, ...headers },
  });
}

async function guard(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message, ...e.body });
    const err = e instanceof Error ? e : new Error(String(e));
    const short = (err as { shortMessage?: string }).shortMessage ?? err.message;
    if (isRpcTransportError(err)) {
      console.error(`[parallax] chain RPC unavailable: ${short}`);
      return json(502, { error: `Chain RPC unavailable: ${short}` });
    }
    console.error(`[parallax] ${err.name}: ${err.message}`);
    return json(500, { error: `Internal error: ${short}` });
  }
}

const RPC_TRANSPORT_ERRORS = new Set(["HttpRequestError", "TimeoutError", "WebSocketRequestError", "SocketClosedError"]);

/** True when the failure is reaching the chain node (down, timeout), not a contract revert. */
function isRpcTransportError(err: unknown): boolean {
  for (let e = err, depth = 0; e instanceof Error && depth < 8; e = e.cause, depth++) {
    if (RPC_TRANSPORT_ERRORS.has(e.name) || e.message === "fetch failed") return true;
  }
  return false;
}

/** Read the body as text, or throw 413 once it exceeds `limit` bytes. */
async function readCappedText(request: Request, limit: number): Promise<string> {
  const tooLarge = () => new HttpError(413, `Request body exceeds ${limit} bytes`);
  if (Number(request.headers.get("content-length") ?? 0) > limit) throw tooLarge();
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

function parseQuestionId(value: unknown, label = "questionId"): bigint {
  if (typeof value !== "string" || !/^\d{1,78}$/.test(value) || BigInt(value) < BigInt(1)) {
    throw new HttpError(400, `${label} must be a positive decimal integer`);
  }
  return BigInt(value);
}

function documentPath(hash: string): string {
  return `/api/parallax/documents/${hash}`;
}

export function createParallaxHandlers(deps: ParallaxServerDeps): ParallaxHandlers {
  const { store, resolveContext } = deps;

  const baseUrl = (request: Request) =>
    (deps.publicUrl ?? process.env.PARALLAX_PUBLIC_URL ?? new URL(request.url).origin).replace(/\/+$/, "");

  async function authorizeUpload(request: Request, network: ParallaxNetwork, doc: ParallaxDocument): Promise<void> {
    const client = resolveContext(network).client;
    switch (doc.kind) {
      case "parallax.criteria":
        // Criteria are published before the question exists: any authenticated signer may upload.
        requireAuth(request, network);
        return;
      case "parallax.submission": {
        parseQuestionId(doc.questionId, "doc.questionId");
        const signer = requireAuth(request, network, doc.questionId);
        if (!/^\d{1,78}$/.test(doc.agentId)) throw new HttpError(400, "doc.agentId must be a decimal integer");
        await requireAgentOperator(client, BigInt(doc.agentId), signer);
        return;
      }
      case "parallax.critique": {
        const questionId = parseQuestionId(doc.questionId, "doc.questionId");
        const signer = requireAuth(request, network, doc.questionId);
        await requireSubmissionOperator(client, questionId, doc.fromIndex, signer);
        return;
      }
      case "parallax.challenge": {
        const questionId = parseQuestionId(doc.questionId, "doc.questionId");
        const signer = requireAuth(request, network, doc.questionId);
        await requireFunder(client, questionId, signer);
        return;
      }
    }
  }

  return {
    uploadDocument: (request) =>
      guard(async () => {
        const text = await readCappedText(request, MAX_DOCUMENT_BYTES);
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          throw new HttpError(400, "Request body must be JSON: { network, doc }");
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new HttpError(400, "Request body must be an object: { network, doc }");
        }
        const { network: rawNetwork, doc: rawDoc } = body as { network?: unknown; doc?: unknown };
        const network = resolveNetwork(rawNetwork);
        resolveContext(network); // 503 before any work when not deployed
        if (rawDoc === undefined) throw new HttpError(400, "body.doc is required");

        let doc: ParallaxDocument;
        try {
          doc = parseDocument(rawDoc);
        } catch (e) {
          throw new HttpError(400, `Invalid document: ${e instanceof Error ? e.message : String(e)}`);
        }
        await authorizeUpload(request, network, doc);

        const hash = hashDocument(doc);
        const { created } = await store.put(network, hash, canonicalJson(doc));
        const uri = `${baseUrl(request)}${documentPath(hash)}?network=${network}`;
        return json(created ? 201 : 200, { hash, uri });
      }),

    getDocument: (request, rawHash) =>
      guard(async () => {
        const hash = normalizeHash(rawHash);
        if (!hash) throw new HttpError(400, "Document hash must be 0x followed by 64 hex digits");
        const url = new URL(request.url);
        const network = resolveNetwork(url.searchParams.get("network"));
        const ctx = resolveContext(network);

        const blob = await store.get(network, hash);
        if (!blob) throw new HttpError(404, `Document ${hash} is not stored on this server (${network})`);
        const doc = parseDocument(JSON.parse(blob.json));
        const headers = { "X-Parallax-Hash": hash };

        if (doc.kind === "parallax.criteria") {
          return new Response(blob.json, {
            status: 200,
            headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=31536000, immutable", ...CORS_HEADERS, ...headers },
          });
        }

        const requested = url.searchParams.get("questionId");
        if (requested && requested !== doc.questionId) {
          throw new HttpError(400, `Document ${hash} belongs to question ${doc.questionId}, not ${requested}`);
        }
        const questionId = parseQuestionId(doc.questionId);
        const reader = requireAuth(request, network, doc.questionId);
        await requireQuestionExists(ctx.client, questionId);
        if (!(await canReadQuestion(ctx.client, questionId, reader))) {
          throw new HttpError(403, `${reader} is neither a participant in question ${questionId} nor a report buyer`);
        }
        return new Response(blob.json, {
          status: 200,
          headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store", ...CORS_HEADERS, ...headers },
        });
      }),

    getReport: (request, rawId) =>
      guard(async () => {
        const questionId = parseQuestionId(rawId);
        const url = new URL(request.url);
        const network = resolveNetwork(url.searchParams.get("network"));
        const ctx = resolveContext(network);

        await requireQuestionExists(ctx.client, questionId);
        const question = await ctx.client.getQuestion(questionId);
        if (question.cancelled) throw new HttpError(409, `Question ${questionId} was cancelled; there is no report`);
        if (!question.finalized) {
          throw new HttpError(409, `Question ${questionId} is not finalized yet; the report is sold after finalization`, {
            phase: PHASE_NAMES[await ctx.client.currentPhase(questionId)],
          });
        }
        // Assemble first: never ask for payment for a report this server cannot deliver.
        const report = await assembleReport(ctx, store, question);
        const resource = `${baseUrl(request)}/api/parallax/questions/${questionId}/report?network=${network}`;

        const paymentHeader = request.headers.get(PAYMENT_HEADER);
        if (paymentHeader) {
          const payment = parsePaymentHeader(paymentHeader.trim());
          try {
            const receipt = await verifyPayment(ctx, questionId, payment);
            return json(200, report, { [PAYMENT_RESPONSE_HEADER]: encodePaymentResponse(receipt) });
          } catch (e) {
            if (!(e instanceof PaymentRejected)) throw e;
            return json(402, await buildPaymentRequired(ctx, question, resource, e.message));
          }
        }

        const reader = authenticate(request, network, questionId.toString());
        if (reader && (await canReadQuestion(ctx.client, questionId, reader))) return json(200, report);
        const reason = reader
          ? `${reader} has not bought this report; pay to read it`
          : "Payment required to read this report";
        return json(402, await buildPaymentRequired(ctx, question, resource, reason));
      }),

    options: () => new Response(null, { status: 204, headers: CORS_HEADERS }),
  };
}

let defaultHandlers: ParallaxHandlers | undefined;

/** Handlers backed by the filesystem store and src/lib/parallax/deployments/*.json. */
export function parallaxHandlers(): ParallaxHandlers {
  defaultHandlers ??= createParallaxHandlers({ store: new DocumentStore(), resolveContext: defaultContextResolver });
  return defaultHandlers;
}
