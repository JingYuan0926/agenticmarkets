import type { Address } from "viem";
import { createParallaxClient } from "@/lib/parallax/client";
import { explorerTx } from "@/lib/parallax/config";

/**
 * Demo recording only: buys a report on Tachi signet with one of the local reader keys, so the
 * "Buy report" button on a question the demo wallet funded still ends in a REAL ReportAccess.buy
 * transaction (the funder itself cannot buy: the contract answers AlreadyHasAccess).
 *
 * Same gate as /api/dev-wallet: PARALLAX_DEMO_WALLET=1 and a localhost request. Reader keys are
 * PARALLAX_AGENT_5..12_SECRET_KEY from .env.local; the first one without access to the question
 * pays. A key is never returned or logged.
 *
 * POST { questionId } → { tx, url, price, buyer } | { error }
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const READER_SLOTS = [5, 6, 7, 8, 9, 10, 11, 12];
const PUSD = 1_000_000;

/** One purchase at a time: two requests must never pick the same reader key. Survives hot reloads. */
const g = globalThis as typeof globalThis & { __parallaxDemoBuy?: Promise<unknown> };
function serialize<T>(job: () => Promise<T>): Promise<T> {
  const run = (g.__parallaxDemoBuy ?? Promise.resolve()).then(job, job);
  g.__parallaxDemoBuy = run.catch(() => undefined);
  return run;
}

export async function POST(request: Request) {
  const host = (request.headers.get("host") ?? "").replace(/:\d+$/, "");
  if (process.env.PARALLAX_DEMO_WALLET !== "1" || !LOCAL_HOSTS.has(host)) {
    return Response.json({ error: "demo buy disabled" }, { status: 404 });
  }
  const origin = request.headers.get("origin");
  if (origin && !LOCAL_HOSTS.has(new URL(origin).hostname)) return Response.json({ error: "forbidden" }, { status: 403 });

  const body = (await request.json().catch(() => null)) as { questionId?: unknown } | null;
  const raw = String(body?.questionId ?? "");
  if (!/^[1-9]\d{0,8}$/.test(raw)) return Response.json({ error: "questionId must be a positive integer" }, { status: 400 });
  const questionId = BigInt(raw);

  return serialize(async () => {
  try {
    for (const slot of READER_SLOTS) {
      const key = process.env[`PARALLAX_AGENT_${slot}_SECRET_KEY`];
      if (!key) continue;
      const client = createParallaxClient("signet", key);
      const buyer = client.chain.address as Address;
      if (await client.hasAccess(questionId, buyer)) continue;
      const price = (await client.priceOf(questionId)) as bigint;
      let tx;
      try {
        tx = await client.buyReport(questionId, price);
      } catch (err) {
        if (/AlreadyHasAccess/.test(err instanceof Error ? err.message : String(err))) continue;
        throw err;
      }
      if (tx.status !== "success") return Response.json({ error: tx.error ?? "the purchase reverted" }, { status: 502 });
      return Response.json(
        { tx: tx.hash, url: explorerTx("signet", tx.hash), price: Number(price) / PUSD, buyer },
        { headers: { "cache-control": "no-store" } },
      );
    }
    return Response.json({ error: "every local reader key already owns this report; add a new funded reader key" }, { status: 409 });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
  });
}
