/**
 * Shared helpers for the playground's `{ action, params }` route handlers
 * (/api/ledger, /api/vault, …). Server-only: uses Node's Buffer.
 *
 * Wire contract (matches `callServer` in src/app/playground/_lib/store.tsx):
 *   request  POST { action: string, params?: object }
 *   response { ok: true, data } | { ok: false, error }
 *
 * Coercer errors never echo the offending value, so a malformed secret key
 * cannot leak into a response or a log.
 */

export type Params = Record<string, unknown>;
export type ActionHandler = (params: Params) => unknown;
export type ActionTable = Record<string, ActionHandler>;

/** A caller mistake (bad or missing param). Reported as HTTP 400. */
export class InputError extends Error {
  override name = "InputError";
}

export function ok(data: unknown): Response {
  return Response.json({ ok: true, data: toWire(data) });
}

export function fail(error: string, status = 400): Response {
  return Response.json({ ok: false, error }, { status });
}

/**
 * Make a library value JSON-safe: Buffer/Uint8Array → hex (no 0x),
 * bigint → decimal string, recursively through arrays and plain objects.
 */
export function toWire(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  if (Array.isArray(value)) return value.map(toWire);
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toWire(v)]));
  }
  return value;
}

// ── param coercers ───────────────────────────────────────────────────────────

interface Opts {
  optional?: boolean;
}

function missing(name: string): never {
  throw new InputError(`params.${name} is required`);
}

/** Read `params[name]`; undefined/null/"" count as absent. */
export function param(params: Params, name: string): unknown {
  const v = params[name];
  return v === null || v === "" ? undefined : v;
}

export function stringParam(params: Params, name: string): string;
export function stringParam(params: Params, name: string, opts: Opts & { optional: true }): string | undefined;
export function stringParam(params: Params, name: string, opts: Opts = {}): string | undefined {
  const v = param(params, name);
  if (v === undefined) return opts.optional ? undefined : missing(name);
  if (typeof v !== "string") throw new InputError(`params.${name} must be a string`);
  return v;
}

export function numberParam(params: Params, name: string): number;
export function numberParam(params: Params, name: string, opts: Opts & { optional: true }): number | undefined;
export function numberParam(params: Params, name: string, opts: Opts = {}): number | undefined {
  const v = param(params, name);
  if (v === undefined) return opts.optional ? undefined : missing(name);
  const n = typeof v === "string" ? Number(v.trim()) : v;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) {
    throw new InputError(`params.${name} must be a non-negative integer`);
  }
  return n;
}

export function boolParam(params: Params, name: string): boolean {
  const v = param(params, name);
  if (v === undefined) return false;
  if (typeof v === "boolean") return v;
  if (v === "true" || v === "false") return v === "true";
  throw new InputError(`params.${name} must be a boolean`);
}

/** Coerce a value already pulled out of params (e.g. a nested field). */
export function toBigInt(v: unknown, label: string): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === "string") {
    const s = v.trim().replace(/n$/, "");
    if (/^-?\d+$/.test(s) || /^0x[0-9a-f]+$/i.test(s)) return BigInt(s);
  }
  throw new InputError(`${label} must be an integer (decimal or 0x hex string, or a safe JS number)`);
}

export function bigintParam(params: Params, name: string): bigint;
export function bigintParam(params: Params, name: string, opts: Opts & { optional: true }): bigint | undefined;
export function bigintParam(params: Params, name: string, opts: Opts = {}): bigint | undefined {
  const v = param(params, name);
  if (v === undefined) return opts.optional ? undefined : missing(name);
  return toBigInt(v, `params.${name}`);
}

/** Coerce a hex string (optional 0x) to a Buffer, optionally checking its byte length. */
export function toBytes(v: unknown, label: string, bytes?: number | readonly number[]): Buffer {
  if (typeof v !== "string") throw new InputError(`${label} must be a hex string`);
  const h = v.trim().replace(/^0x/i, "");
  if (h.length % 2 !== 0 || /[^0-9a-f]/i.test(h)) throw new InputError(`${label} is not valid hex`);
  const buf = Buffer.from(h, "hex");
  const allowed = bytes === undefined ? undefined : typeof bytes === "number" ? [bytes] : bytes;
  if (allowed && !allowed.includes(buf.length)) {
    throw new InputError(`${label} must be ${allowed.join(" or ")} bytes, got ${buf.length}`);
  }
  return buf;
}

export function hexParam(params: Params, name: string, bytes?: number | readonly number[]): Buffer;
export function hexParam(
  params: Params,
  name: string,
  bytes: number | readonly number[] | undefined,
  opts: Opts & { optional: true },
): Buffer | undefined;
export function hexParam(params: Params, name: string, bytes?: number | readonly number[], opts: Opts = {}): Buffer | undefined {
  const v = param(params, name);
  if (v === undefined) return opts.optional ? undefined : missing(name);
  return toBytes(v, `params.${name}`, bytes);
}

export function arrayParam(params: Params, name: string): unknown[] {
  const v = param(params, name);
  if (v === undefined) return missing(name);
  if (!Array.isArray(v)) throw new InputError(`params.${name} must be an array`);
  return v;
}

export function objectParam(params: Params, name: string): Params {
  const v = param(params, name);
  if (v === undefined) return missing(name);
  if (typeof v !== "object" || Array.isArray(v)) throw new InputError(`params.${name} must be an object`);
  return v as Params;
}

// ── daemon URL allowlist (SSRF guard) ────────────────────────────────────────

const OFFICIAL_RPC_HOSTS = new Set(["rpc-signet.tachibtc.com", "rpc-regtest.tachibtc.com"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * `params.rpcUrl` reduced to its origin, restricted to the official Tachi RPC
 * hosts (https) or a local daemon (http/https). `allowInsecureHttp` is what
 * the vault-core clients need to talk to a plain-http local daemon.
 */
export function rpcUrlParam(params: Params): { baseUrl: string; allowInsecureHttp: boolean } {
  const raw = stringParam(params, "rpcUrl");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new InputError("params.rpcUrl is not a valid URL");
  }
  const official = url.protocol === "https:" && OFFICIAL_RPC_HOSTS.has(url.hostname);
  const local = (url.protocol === "http:" || url.protocol === "https:") && LOCAL_HOSTS.has(url.hostname);
  if (!official && !local) {
    throw new InputError(
      `params.rpcUrl must be https://${[...OFFICIAL_RPC_HOSTS].join(" or https://")} or a localhost daemon; ` +
        "server routes do not proxy arbitrary hosts",
    );
  }
  return { baseUrl: url.origin, allowInsecureHttp: url.protocol === "http:" };
}

// ── dispatch ─────────────────────────────────────────────────────────────────

/** Largest request body accepted (tx hex, PSBTs and JSON params are far smaller). */
const MAX_BODY_BYTES = 1024 * 1024;

/** Read the body as text, giving up once it exceeds `MAX_BODY_BYTES` (null). */
async function readCappedText(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Parse `{ action, params }`, run `actions[action](params)` and reply. An
 * unknown action is a 400 that lists the valid ones; an `InputError` is a 400;
 * anything else a library throws is a 500 carrying `Name: message`.
 */
export async function dispatch(request: Request, actions: ActionTable): Promise<Response> {
  const text = await readCappedText(request);
  if (text === null) return fail(`Request body exceeds ${MAX_BODY_BYTES} bytes`, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("Request body must be JSON: { action, params }");
  }
  if (!body || typeof body !== "object") return fail("Request body must be an object: { action, params }");
  const { action, params = {} } = body as { action?: unknown; params?: unknown };
  if (typeof action !== "string" || !Object.hasOwn(actions, action)) {
    return fail(`Unknown action ${JSON.stringify(action)}. Valid actions: ${Object.keys(actions).join(", ")}`);
  }
  if (!params || typeof params !== "object" || Array.isArray(params)) return fail("params must be an object");
  try {
    return ok(await actions[action](params as Params));
  } catch (e) {
    if (e instanceof InputError) return fail(e.message, 400);
    const err = e instanceof Error ? e : new Error(String(e));
    const cause = err.cause instanceof Error ? ` (cause: ${err.cause.message})` : "";
    return fail(`${err.name}: ${err.message}${cause}`, 500);
  }
}
