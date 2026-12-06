import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { HOSTED_MCP_URLS, MCP_MAX_ARGS_BYTES, type HostedMcpNetwork } from "../../playground/_lib/mcp-catalog";

/**
 * Server-side proxy to a Tachi MCP server (Streamable HTTP). The hosted
 * servers send no CORS headers, and the bearer token should not be handed to
 * arbitrary origins, so the playground talks to MCP only through here.
 *
 * POST { action, params } → { ok: true, data } | { ok: false, error }
 *   params.network: "signet" | "regtest" | "custom" (custom needs params.url,
 *   a self-hosted http(s)://localhost|127.0.0.1:<port>/mcp endpoint)
 *   params.token: bearer token, else process.env.TACHI_MCP_TOKEN (hosted servers only)
 *
 * Each request opens its own MCP session (initialize), runs one operation and
 * terminates the session. The token is never logged or returned.
 */

const MAX_BODY_BYTES = 64 * 1024;
const CONNECT_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 60_000;
const HTTP_TIMEOUT_MS = 10_000;

class BadRequest extends Error {}

interface Endpoint {
  url: string;
  origin: string;
  /** Set for the hosted servers, which also serve the access-request API. */
  hostedNetwork?: HostedMcpNetwork;
}

type Params = Record<string, unknown>;

function resolveEndpoint(params: Params): Endpoint {
  const network = params.network;
  if (network === "signet" || network === "regtest") {
    const url = HOSTED_MCP_URLS[network];
    return { url, origin: new URL(url).origin, hostedNetwork: network };
  }
  if (network !== "custom") throw new BadRequest('params.network must be "signet", "regtest" or "custom"');

  if (typeof params.url !== "string") throw new BadRequest("params.url is required for a custom MCP server");
  let u: URL;
  try {
    u = new URL(params.url.trim());
  } catch {
    throw new BadRequest("params.url is not a valid URL");
  }
  const local =
    (u.protocol === "http:" || u.protocol === "https:") &&
    (u.hostname === "localhost" || u.hostname === "127.0.0.1") &&
    u.pathname === "/mcp" &&
    !u.username &&
    !u.password &&
    !u.search &&
    !u.hash;
  if (!local) {
    throw new BadRequest(
      `MCP URL not allowed: ${u.origin}${u.pathname}. Use ${HOSTED_MCP_URLS.signet}, ${HOSTED_MCP_URLS.regtest} or a self-hosted http(s)://localhost:<port>/mcp`,
    );
  }
  return { url: `${u.origin}/mcp`, origin: u.origin };
}

/**
 * The caller's token, else TACHI_MCP_TOKEN. The env fallback is only sent to the
 * hosted servers: a self-hosted server has its own principals, and the caller
 * picks its port, so the operator's token must not be forwarded there.
 */
function resolveToken(params: Params, ep: Endpoint): string {
  if (params.token !== undefined && typeof params.token !== "string") throw new BadRequest("params.token must be a string");
  const fallback = ep.hostedNetwork ? process.env.TACHI_MCP_TOKEN?.trim() : undefined;
  const token = (params.token as string | undefined)?.trim() || fallback || "";
  if (/[\r\n]/.test(token)) throw new BadRequest("token must be a single line");
  return token;
}

/** Turn transport/protocol failures into one readable line, with the token scrubbed out. */
function describeError(e: unknown, ep: Endpoint, token: string): string {
  let msg: string;
  if (e instanceof StreamableHTTPError && e.code === 401) {
    msg = token
      ? `401 Unauthorized from ${ep.url}: the bearer token is unknown, revoked, expired or not approved yet. Request access at ${ep.origin}/#access and check its status there.`
      : ep.hostedNetwork
        ? `401 Unauthorized from ${ep.url}: no bearer token. Paste one in the token field (or set TACHI_MCP_TOKEN on the server); request access at ${ep.origin}/#access.`
        : `401 Unauthorized from ${ep.url}: no bearer token. Paste a token from this server's TACHI_PRINCIPALS_FILE in the token field.`;
  } else if (e instanceof StreamableHTTPError) {
    msg = `HTTP ${e.code ?? "?"} from ${ep.url}: ${e.message}`;
  } else if (e instanceof McpError) {
    msg = `MCP error ${e.code}: ${e.message}`;
  } else if (e instanceof Error) {
    const cause = e.cause instanceof Error ? ` (${e.cause.message})` : "";
    msg = e.name === "TypeError" && /fetch/i.test(e.message) ? `Could not reach ${ep.url}: ${e.message}${cause}` : `${e.message}${cause}`;
  } else {
    msg = String(e);
  }
  return token ? msg.split(token).join("***") : msg;
}

async function withClient<T>(ep: Endpoint, token: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const transport = new StreamableHTTPClientTransport(new URL(ep.url), {
    requestInit: { headers: token ? { authorization: `Bearer ${token}` } : {}, redirect: "error" },
  });
  const client = new Client({ name: "tachi-playground", version: "0.1.0" });
  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    return await fn(client);
  } finally {
    // The hosted server keeps sessions in memory until they are deleted.
    await transport.terminateSession().catch(() => undefined);
    await client.close().catch(() => undefined);
  }
}

async function fetchJson(url: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, { ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep the raw text
  }
  return { status: res.status, body };
}

function upstreamMessage(body: unknown, status: number): string {
  const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
  return err?.message ? `HTTP ${status}${err.code ? ` ${err.code}` : ""}: ${err.message}` : `HTTP ${status}: ${typeof body === "string" ? body.slice(0, 300) : JSON.stringify(body)}`;
}

/** Lists resources or prompts, treating "not supported" as an empty, flagged answer instead of an error. */
async function listOptional(client: Client, kind: "resources" | "prompts"): Promise<unknown> {
  if (!client.getServerCapabilities()?.[kind]) {
    return { supported: false, reason: `The server does not advertise the "${kind}" capability.`, [kind]: [] };
  }
  try {
    const items: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = kind === "resources" ? await client.listResources({ cursor }) : await client.listPrompts({ cursor });
      items.push(...(kind === "resources" ? (page as { resources: unknown[] }).resources : (page as { prompts: unknown[] }).prompts));
      cursor = page.nextCursor;
    } while (cursor);
    return { supported: true, [kind]: items };
  } catch (e) {
    if (e instanceof McpError && e.code === ErrorCode.MethodNotFound) {
      return { supported: false, reason: `${kind}/list: method not found on this server.`, [kind]: [] };
    }
    throw e;
  }
}

async function runAction(action: string, params: Params): Promise<unknown> {
  const ep = resolveEndpoint(params);

  switch (action) {
    case "health": {
      const { status, body } = await fetchJson(`${ep.origin}/healthz`);
      if (status !== 200) throw new Error(upstreamMessage(body, status));
      return { url: `${ep.origin}/healthz`, status, body, serverHasDefaultToken: Boolean(ep.hostedNetwork && process.env.TACHI_MCP_TOKEN) };
    }

    case "accessStatus": {
      const id = typeof params.id === "string" ? params.id.trim() : "";
      if (!/^[0-9a-f]{32}$/.test(id)) throw new BadRequest("A request id is 32 lowercase hex characters");
      const { status, body } = await fetchJson(`${ep.origin}/access-requests/${id}`);
      if (status !== 200) throw new Error(upstreamMessage(body, status));
      return body;
    }

    case "requestAccess": {
      if (!ep.hostedNetwork) throw new BadRequest("Access requests go to the hosted signet/regtest servers only");
      const r = (params.request ?? {}) as Params;
      // Only the SHA-256 of the token is sent; the browser keeps the token itself.
      if (typeof r.token_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(r.token_sha256)) {
        throw new BadRequest("request.token_sha256 must be the hex SHA-256 of your token");
      }
      const body = {
        network: ep.hostedNetwork,
        name: r.name,
        contact: r.contact,
        organization: r.organization,
        use_case: r.use_case,
        want_write: r.want_write === true,
        calls_per_min: r.calls_per_min,
        accounts: Array.isArray(r.accounts) ? r.accounts : [],
        token_sha256: r.token_sha256,
      };
      const res = await fetchJson(`${ep.origin}/access-requests`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status !== 201) throw new Error(upstreamMessage(res.body, res.status));
      return res.body;
    }
  }

  const token = resolveToken(params, ep);
  try {
    switch (action) {
      case "listTools":
        return await withClient(ep, token, async (client) => {
          const tools: Tool[] = [];
          let cursor: string | undefined;
          do {
            const page = await client.listTools({ cursor });
            tools.push(...page.tools);
            cursor = page.nextCursor;
          } while (cursor);
          return {
            url: ep.url,
            server: client.getServerVersion(),
            capabilities: client.getServerCapabilities(),
            instructions: client.getInstructions(),
            tools,
          };
        });

      case "callTool": {
        const name = params.name;
        if (typeof name !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(name)) throw new BadRequest("params.name must be a tool name");
        const args = params.arguments ?? {};
        if (typeof args !== "object" || args === null || Array.isArray(args)) throw new BadRequest("params.arguments must be an object");
        const size = Buffer.byteLength(JSON.stringify(args));
        if (size > MCP_MAX_ARGS_BYTES) {
          throw new BadRequest(`arguments are ${size} bytes, over the ${MCP_MAX_ARGS_BYTES}-byte limit`);
        }
        return await withClient(ep, token, (client) =>
          client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, { timeout: CALL_TIMEOUT_MS }),
        );
      }

      case "listResources":
        return await withClient(ep, token, (client) => listOptional(client, "resources"));

      case "listPrompts":
        return await withClient(ep, token, (client) => listOptional(client, "prompts"));

      default:
        throw new BadRequest(`Unknown action "${action}"`);
    }
  } catch (e) {
    if (e instanceof BadRequest) throw e;
    throw new Error(describeError(e, ep, token));
  }
}

export async function POST(request: Request): Promise<Response> {
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
    return Response.json({ ok: false, error: `Request body over ${MAX_BODY_BYTES} bytes` }, { status: 413 });
  }
  let action: unknown;
  let params: unknown;
  try {
    ({ action, params } = JSON.parse(text) as { action?: unknown; params?: unknown });
  } catch {
    return Response.json({ ok: false, error: "Body must be JSON: { action, params }" }, { status: 400 });
  }
  if (typeof action !== "string") return Response.json({ ok: false, error: "action must be a string" }, { status: 400 });
  if (params !== undefined && (typeof params !== "object" || params === null || Array.isArray(params))) {
    return Response.json({ ok: false, error: "params must be an object" }, { status: 400 });
  }

  try {
    const data = await runAction(action, (params ?? {}) as Params);
    return Response.json({ ok: true, data });
  } catch (e) {
    const bad = e instanceof BadRequest;
    const message = e instanceof Error ? `${e.message}${e.cause instanceof Error ? ` (${e.cause.message})` : ""}` : String(e);
    return Response.json({ ok: false, error: message }, { status: bad ? 400 : 502 });
  }
}
