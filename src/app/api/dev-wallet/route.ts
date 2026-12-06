/**
 * Demo-only "wallet": hands the local deployer/funder key (TACHI_TEST_SECRET_KEY, a signet
 * TESTNET key derived from the team's demo seed) to the browser so "Connect wallet" can sign.
 *
 * Refuses unless PARALLAX_DEMO_WALLET=1 is set in .env.local AND the request comes from
 * localhost. Never enable this on a deployed server: anyone who can reach it gets the key.
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export async function GET(request: Request) {
  // Reading the request first keeps this handler dynamic (never prerendered with the key in it).
  const host = (request.headers.get("host") ?? "").replace(/:\d+$/, "");
  if (process.env.PARALLAX_DEMO_WALLET !== "1" || !LOCAL_HOSTS.has(host)) {
    return Response.json({ error: "demo wallet disabled" }, { status: 404 });
  }
  const secretKeyHex = process.env.TACHI_TEST_SECRET_KEY;
  if (!secretKeyHex) return Response.json({ error: "TACHI_TEST_SECRET_KEY is not set" }, { status: 503 });
  return Response.json({ secretKeyHex }, { headers: { "cache-control": "no-store" } });
}
