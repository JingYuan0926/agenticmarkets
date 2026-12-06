import { TACHI_SIGNET_RPC_URL } from "@/lib/parallax/config";

/**
 * Forwards a signed Tachi transaction to the signet RPC.
 *
 * The RPC's /tachi_txBroadcast* endpoints send CORS headers only for the explorer's origin, so a
 * browser cannot broadcast directly. The browser posts the same body here instead. Only the two
 * broadcast endpoints are forwarded, and only to the fixed signet RPC. The body holds a signed
 * transaction, not a key.
 *
 * POST /api/tachi-broadcast?mode=sync|async   body: { "tx": "<hex>" }
 */

const MAX_BODY_BYTES = 256 * 1024;
const TIMEOUT_MS = 30_000;

export async function POST(request: Request): Promise<Response> {
  const mode = new URL(request.url).searchParams.get("mode") === "async" ? "Async" : "Sync";
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return Response.json({ error: "body too large" }, { status: 413 });

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return Response.json({ error: "body must be JSON" }, { status: 400 });
  }
  const tx = (parsed as { tx?: unknown })?.tx;
  if (typeof tx !== "string" || !/^(0x)?[0-9a-fA-F]+$/.test(tx)) {
    return Response.json({ error: "body.tx must be a hex string" }, { status: 400 });
  }

  try {
    const upstream = await fetch(`${TACHI_SIGNET_RPC_URL}/tachi_txBroadcast${mode}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tx }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch (err) {
    return Response.json({ error: `Tachi RPC unreachable: ${err instanceof Error ? err.message : String(err)}` }, { status: 502 });
  }
}
