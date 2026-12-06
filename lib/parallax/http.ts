/**
 * ParallaxHttp: client for the report server (browser + Node).
 *
 * uploadDocument / getDocument sign X-Parallax-Auth with the caller's
 * ParallaxSigner; getReport runs the x402 flow: GET → 402 requirement →
 * pay(requirement) → retry with X-PAYMENT (tx hash + buyer authorization) →
 * 200 report (+ X-PAYMENT-RESPONSE). Every fetched document is re-hashed and
 * checked against the hash it was requested by.
 */
import { base64 } from "@scure/base";
import type { Hex } from "viem";
import { NETWORKS } from "./config";
import { hashDocument } from "./documents";
import type { ParallaxSigner } from "./signer";
import type {
  AssembledReport,
  ParallaxDocument,
  ParallaxNetwork,
  X402PaymentPayload,
  X402PaymentRequired,
  X402PaymentResponse,
  X402Requirement,
} from "./types";

export const PARALLAX_AUTH_HEADER = "X-Parallax-Auth";
export const PAYMENT_HEADER = "X-PAYMENT";
export const PAYMENT_RESPONSE_HEADER = "X-PAYMENT-RESPONSE";
/** Prefix of the 402 error the server returns while the payment tx is not yet visible. */
export const PAYMENT_PENDING_ERROR = "Payment transaction not found yet";

const PAYMENT_RETRIES = 5;
const PAYMENT_RETRY_DELAY_MS = 2_000;
const HASH_IN_PATH_RE = /\/(0x[0-9a-fA-F]{64})(?:[/?#]|$)/;

/** base64(utf8(JSON.stringify(value))): the encoding of X-Parallax-Auth / X-PAYMENT / X-PAYMENT-RESPONSE. */
export function encodeHeaderJson(value: unknown): string {
  return base64.encode(new TextEncoder().encode(JSON.stringify(value)));
}

export function decodeHeaderJson(value: string): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(base64.decode(value.trim())));
}

export class ParallaxHttpError extends Error {
  override name = "ParallaxHttpError";
  constructor(
    readonly status: number,
    message: string,
    /** Set on 402: the server's payment requirements. */
    readonly paymentRequired?: X402PaymentRequired,
  ) {
    super(message);
  }
}

export interface GetReportOptions {
  /** Pay the requirement on-chain (approve + ReportAccess.buy) and return the buy tx hash. */
  pay?: (requirement: X402Requirement) => Promise<Hex>;
  /** Called with the decoded X-PAYMENT-RESPONSE after a paid read. */
  onPaymentResponse?: (response: X402PaymentResponse) => void;
}

export class ParallaxHttp {
  readonly baseUrl: string;

  constructor(
    baseUrl: string,
    readonly network: ParallaxNetwork,
    readonly signer?: ParallaxSigner,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private requireSigner(action: string): ParallaxSigner {
    if (!this.signer) throw new Error(`ParallaxHttp needs a signer to ${action}`);
    return this.signer;
  }

  private authHeaders(questionId: string): Record<string, string> {
    return this.signer ? { [PARALLAX_AUTH_HEADER]: encodeHeaderJson(this.signer.signAuth(questionId)) } : {};
  }

  /** Store a document; returns its hash (what goes on-chain) and URI. */
  async uploadDocument(doc: ParallaxDocument): Promise<{ hash: Hex; uri: string }> {
    const signer = this.requireSigner("upload documents");
    // Criteria are uploaded before the question exists; any question id is accepted for them.
    const questionId = "questionId" in doc ? doc.questionId : "0";
    const res = await fetch(`${this.baseUrl}/api/parallax/documents`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [PARALLAX_AUTH_HEADER]: encodeHeaderJson(signer.signAuth(questionId)),
      },
      body: JSON.stringify({ network: this.network, doc }),
    });
    const body = await readJson<{ hash: Hex; uri: string }>(res, "upload document");
    const expected = hashDocument(doc);
    if (body.hash.toLowerCase() !== expected.toLowerCase()) {
      throw new Error(
        `Server stored the document under ${body.hash} but it hashes to ${expected} locally ` +
          "(unknown fields are dropped by the server's schema; remove them before hashing)",
      );
    }
    return { hash: expected, uri: body.uri };
  }

  /**
   * Fetch a document by hash or by its URI and verify it hashes to the
   * requested hash. Documents named by a URI on another host are fetched
   * from this server first, so auth tokens are only ever sent here.
   */
  async getDocument<T = ParallaxDocument>(hashOrUri: string, questionId: string): Promise<T> {
    const hash = documentHashOf(hashOrUri);
    const own = `${this.baseUrl}/api/parallax/documents/${hash}?network=${this.network}&questionId=${encodeURIComponent(questionId)}`;
    let res = await fetch(own, { headers: this.authHeaders(questionId) });
    if (res.status === 404 && /^https?:\/\//i.test(hashOrUri) && new URL(hashOrUri).origin !== new URL(this.baseUrl).origin) {
      res = await fetch(hashOrUri);
    }
    const doc = await readJson<T>(res, `fetch document ${hash}`);
    const actual = hashDocument(doc as ParallaxDocument);
    if (actual.toLowerCase() !== hash.toLowerCase()) {
      throw new Error(`Document integrity check failed: requested ${hash}, received content hashing to ${actual}`);
    }
    return doc;
  }

  /**
   * Read a finalized question's report. Participants and earlier buyers get
   * it directly; otherwise a 402 is paid through `opts.pay` (without it the
   * 402 is thrown as a ParallaxHttpError carrying the requirements).
   */
  async getReport(questionId: string, opts: GetReportOptions = {}): Promise<AssembledReport> {
    const url = `${this.baseUrl}/api/parallax/questions/${encodeURIComponent(questionId)}/report?network=${this.network}`;
    const first = await fetch(url, { headers: this.authHeaders(questionId) });
    if (first.status !== 402) return readJson<AssembledReport>(first, `read report ${questionId}`);

    const required = (await first.json()) as X402PaymentRequired;
    const x402Network = NETWORKS[this.network].x402Network;
    const requirement = required.accepts?.find((a) => a.network === x402Network);
    if (!requirement) throw new ParallaxHttpError(402, `Server offers no payment option on ${x402Network}`, required);
    if (!opts.pay) throw new ParallaxHttpError(402, required.error, required);
    const signer = this.requireSigner("authorize a report payment");

    const txHash = await opts.pay(requirement);
    for (let attempt = 0; ; attempt++) {
      const payment: X402PaymentPayload = {
        x402Version: 1,
        scheme: "exact",
        network: requirement.network,
        payload: { txHash, authorization: signer.signAuth(questionId) },
      };
      const res = await fetch(url, { headers: { [PAYMENT_HEADER]: encodeHeaderJson(payment) } });
      if (res.status === 402) {
        const retry = (await res.json()) as X402PaymentRequired;
        if (retry.error?.startsWith(PAYMENT_PENDING_ERROR) && attempt < PAYMENT_RETRIES) {
          await new Promise((r) => setTimeout(r, PAYMENT_RETRY_DELAY_MS));
          continue;
        }
        throw new ParallaxHttpError(402, `Payment ${txHash} was not accepted: ${retry.error}`, retry);
      }
      const report = await readJson<AssembledReport>(res, `read report ${questionId}`);
      const header = res.headers.get(PAYMENT_RESPONSE_HEADER);
      if (header && opts.onPaymentResponse) opts.onPaymentResponse(decodeHeaderJson(header) as X402PaymentResponse);
      return report;
    }
  }
}

function documentHashOf(hashOrUri: string): Hex {
  if (/^0x[0-9a-fA-F]{64}$/.test(hashOrUri)) return hashOrUri.toLowerCase() as Hex;
  const match = HASH_IN_PATH_RE.exec(hashOrUri);
  if (!match) throw new Error(`Not a document hash or Parallax document URI: ${hashOrUri}`);
  return match[1].toLowerCase() as Hex;
}

async function readJson<T>(res: Response, action: string): Promise<T> {
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new ParallaxHttpError(res.status, `Could not ${action}: HTTP ${res.status} with a non-JSON body`);
  }
  if (!res.ok) {
    const message = body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : `HTTP ${res.status}`;
    throw new ParallaxHttpError(res.status, `Could not ${action}: ${message}`);
  }
  return body as T;
}
