"use client";

import { useState, type ReactNode } from "react";
import { MethodList, MethodRunner, type FieldSpec, type FieldValues, type MethodSpec } from "../_components/MethodRunner";
import { Badge, Button, Card, CopyButton, ErrorBox, ExternalLink, Group, JsonView, KeyValue, Label, Notice, SectionHeader, inputClass } from "../_components/ui";
import { bytesToHex, errorMessage, safeStringify } from "../_lib/format";
import {
  HOSTED_MCP_URLS,
  MCP_CATEGORIES,
  MCP_MAX_ARGS_BYTES,
  MCP_TOOLS,
  MCP_TOOLS_BY_NAME,
  type JsonSchema,
  type McpToolInfo,
} from "../_lib/mcp-catalog";
import { callServer, usePersistentString, usePlayground } from "../_lib/store";

const ROUTE = "/api/mcp";
const DEFAULT_LOCAL_MCP_URL = "http://127.0.0.1:8787/mcp";

// ── types for what /api/mcp returns ──────────────────────────────────────────

interface LiveTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: JsonSchema;
  annotations?: { readOnlyHint?: boolean };
}

interface ListToolsData {
  url: string;
  server?: { name?: string; title?: string; version?: string };
  capabilities?: Record<string, unknown>;
  instructions?: string;
  tools: LiveTool[];
}

interface CallToolResultLike {
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** Where /api/mcp should connect: a hosted network, or a self-hosted localhost URL. */
interface EndpointParams {
  network: "signet" | "regtest" | "custom";
  url?: string;
}

// ── JSON Schema → MethodRunner fields ────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function primaryType(p: JsonSchema): string | undefined {
  if (p.anyOf || p.oneOf) return undefined;
  return Array.isArray(p.type) ? p.type.find((t) => t !== "null") : p.type;
}

/** Human-readable constraints, e.g. "integer, 1–100" or "64-hex". */
function constraintText(p: JsonSchema): string {
  const parts: string[] = [];
  const t = primaryType(p);
  if (t === "integer") parts.push("integer");
  // zod emits ±Number.MAX_SAFE_INTEGER as the bounds of unbounded ints; hide them.
  const max = p.maximum !== undefined && p.maximum < 1e15 ? p.maximum : undefined;
  const min = p.minimum !== undefined && p.minimum > -1e15 ? p.minimum : undefined;
  if (min !== undefined && max !== undefined) parts.push(`${min}–${max}`);
  else if (min !== undefined) parts.push(`≥ ${min}`);
  else if (max !== undefined) parts.push(`≤ ${max}`);
  if (p.maxLength !== undefined) parts.push(`max ${p.maxLength} chars`);
  if (p.minItems !== undefined || p.maxItems !== undefined) parts.push(`${p.minItems ?? 0}–${p.maxItems ?? "∞"} items`);
  if (p.pattern) parts.push(`pattern ${p.pattern}`);
  return parts.join(", ");
}

function placeholderFor(p: JsonSchema): string | undefined {
  const t = primaryType(p);
  if (t === "array") {
    const itemProps = p.items?.properties;
    if (!itemProps) return "[ … ] (JSON)";
    const example = Object.fromEntries(
      Object.entries(itemProps).map(([k, s]) => [k, primaryType(s) === "integer" || primaryType(s) === "number" ? 0 : "…"]),
    );
    return `${JSON.stringify([example])} (JSON)`;
  }
  if (t === "object" || !t) return "{ … } (JSON)";
  if (p.pattern?.includes("{64}")) return "64-char hex";
  if (p.pattern?.includes("{40}")) return "0x… (20-byte hex)";
  if (p.pattern?.includes("{32}")) return "32-char hex";
  return undefined;
}

function fieldsFor(tool: { name: string; inputSchema: JsonSchema }, address: string | undefined): FieldSpec[] {
  const props = tool.inputSchema.properties ?? {};
  const required = new Set(tool.inputSchema.required ?? []);
  return Object.entries(props).map(([name, p]): FieldSpec => {
    const t = primaryType(p);
    const isRequired = required.has(name);
    const constraints = constraintText(p);
    const help = [p.description, constraints].filter(Boolean).join(" · ");
    const base: FieldSpec = { name, required: isRequired, help: help || undefined, placeholder: placeholderFor(p) };

    if (name === "idempotency_key") {
      return { ...base, required: false, help: `${help} · leave empty to send a fresh UUID; type one to retry an action idempotently` };
    }
    if (p.enum) {
      const options = p.enum.map((v) => ({ value: String(v) }));
      return {
        ...base,
        type: "select",
        options: isRequired ? options : [{ value: "", label: "(omit)" }, ...options],
        defaultValue: isRequired ? options[0]?.value : "",
      };
    }
    switch (t) {
      case "boolean":
        return isRequired
          ? { ...base, type: "bool" }
          : { ...base, type: "select", options: [{ value: "", label: "(omit)" }, { value: "true" }, { value: "false" }], defaultValue: "" };
      case "integer":
      case "number":
        return { ...base, type: "number" };
      case "string": {
        if (name === "account") return { ...base, prefill: "address", defaultValue: address ?? "" };
        if (name === "data") return { ...base, type: "textarea", placeholder: "0x…" };
        const evm = p.pattern?.includes("{40}");
        if (evm && (name === "from" || name === "holder")) return { ...base, prefill: "evmAddress" };
        if (name === "holder") return { ...base, prefill: "evmAddress" };
        if (name === "to" && !evm) return { ...base, prefill: "address" };
        return base;
      }
      default:
        return { ...base, type: "json" };
    }
  });
}

/**
 * Turn MethodRunner values into tool arguments: optional booleans come from a
 * select, and textarea strings arrive untrimmed (a trailing newline would fail
 * the server's hex patterns).
 */
function buildArgs(schema: JsonSchema, values: FieldValues): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(schema.properties ?? {})) {
    const v = values[name];
    if (v === undefined) continue;
    const t = primaryType(p);
    args[name] = typeof v !== "string" ? v : t === "boolean" ? v === "true" : t === "string" ? v.trim() : v;
  }
  if (schema.properties?.idempotency_key && args.idempotency_key === undefined) args.idempotency_key = crypto.randomUUID();
  return args;
}

// ── tool results ─────────────────────────────────────────────────────────────

/** The exact arguments each result was produced with (shown next to the result). */
const sentArguments = new WeakMap<object, Record<string, unknown>>();

function toolErrorMessage(r: CallToolResultLike): string {
  const err = r.structuredContent?.error;
  if (isRecord(err)) {
    const head = `${String(err.code ?? "error")}: ${String(err.message ?? "")}${err.retryable ? " (retryable)" : ""}`;
    return `${head}\n\n${safeStringify(err)}`;
  }
  const text = (r.content ?? []).map((c) => c.text ?? "").join("\n");
  return `Tool returned isError${text ? `:\n${text}` : ""}`;
}

/** At most this many approval buttons per result; the rest stay visible in the JSON. */
const MAX_APPROVAL_LINKS = 5;

/**
 * Every approval_url that can still be approved, anywhere in a result. list_actions
 * attaches approval_url to every action, including cancelled/expired/confirmed
 * ones, so a URL counts only when its object has no status or is pending_approval.
 * Only http(s) links are rendered.
 */
function collectApprovalUrls(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => collectApprovalUrls(x, out));
  else if (isRecord(v)) {
    const pending = v.status === undefined || v.status === "pending_approval";
    for (const [k, x] of Object.entries(v)) {
      if (k === "approval_url") {
        if (pending && typeof x === "string" && /^https?:\/\//.test(x)) out.add(x);
      } else collectApprovalUrls(x, out);
    }
  }
  return out;
}

function hasKey(v: unknown, key: string): boolean {
  if (Array.isArray(v)) return v.some((x) => hasKey(x, key));
  if (!isRecord(v)) return false;
  return Object.entries(v).some(([k, x]) => (k === key && x === true) || hasKey(x, key));
}

function ToolResultView({ result }: { result: unknown }) {
  const r = result as CallToolResultLike;
  const sc = r.structuredContent;
  const allApprovals = [...collectApprovalUrls(sc)];
  const approvals = allApprovals.slice(0, MAX_APPROVAL_LINKS);
  const sent = isRecord(result) ? sentArguments.get(result) : undefined;
  const cross = isRecord(sc?.cross_check) ? sc.cross_check : undefined;

  const rows: [ReactNode, ReactNode][] = [];
  if (sc) {
    for (const k of ["network", "observed_height", "observed_at", "is_live", "source", "request_id"] as const) {
      if (sc[k] !== undefined) rows.push([k, String(sc[k])]);
    }
  }
  if (cross) {
    rows.push([
      "cross_check",
      !cross.performed ? (
        <span>
          <Badge tone="yellow">single source</Badge> {String(cross.reason ?? "")}
        </span>
      ) : cross.agreed ? (
        <Badge tone="green">nodes agree</Badge>
      ) : (
        <span>
          <Badge tone="red">mismatch</Badge> {safeStringify(cross.mismatched_fields, 0)}
        </span>
      ),
    ]);
  }
  const text = !sc ? (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "") : [];

  return (
    <div className="flex flex-col gap-2">
      {approvals.map((url) => (
        <div key={url} className="flex flex-col gap-1 rounded-md border border-orange-500/40 bg-orange-500/10 p-3">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex w-fit items-center rounded-md bg-orange-500 px-3 py-1.5 text-sm font-semibold text-zinc-950 hover:bg-orange-400"
          >
            Approve in Taurus Vault ↗
          </a>
          <span className="break-all font-mono text-[11px] text-zinc-400">{url}</span>
          <span className="text-[11px] text-zinc-400">
            Open it in a browser with the Taurus Vault extension (v1.3.0+) holding the paying account. Links expire after 10 minutes.
          </span>
        </div>
      ))}
      {allApprovals.length > approvals.length ? (
        <span className="text-[11px] text-zinc-500">
          {allApprovals.length - approvals.length} more pending approval links in the JSON below.
        </span>
      ) : null}
      {hasKey(sc, "requires_authorization") ? <Badge tone="yellow">requires owner approval</Badge> : null}
      {rows.length > 0 ? <KeyValue rows={rows} /> : null}
      {text.length > 0 ? <JsonView value={text.join("\n\n")} maxHeight="16rem" /> : null}
      {sent && Object.keys(sent).length > 0 ? (
        <details className="text-[11px] text-zinc-500">
          <summary className="cursor-pointer">arguments sent</summary>
          <JsonView value={sent} maxHeight="12rem" />
        </details>
      ) : null}
    </div>
  );
}

function toolSpec(
  tool: { name: string; title?: string; description?: string; inputSchema: JsonSchema; readOnly?: boolean },
  info: McpToolInfo | undefined,
  address: string | undefined,
  call: (name: string, args: Record<string, unknown>) => Promise<CallToolResultLike>,
): MethodSpec {
  const description = (tool.description ?? info?.description ?? "").replace(/^\[(read-only|write)\]\s*/, "");
  const writes = tool.readOnly === undefined ? info?.access === "write" : !tool.readOnly;
  return {
    name: tool.name,
    signature: `tools/call${tool.title ? ` · ${tool.title}` : ""}`,
    description: (
      <>
        {description}
        {info?.availability ? <span className="mt-1 block text-[11px] text-zinc-500">Available: {info.availability}</span> : null}
      </>
    ),
    fields: fieldsFor(tool, address),
    writes,
    source: "mcp",
    run: async (values) => {
      const args = buildArgs(tool.inputSchema, values);
      const result = await call(tool.name, args);
      sentArguments.set(result, args);
      if (result.isError) throw new Error(toolErrorMessage(result));
      return result;
    },
    renderResult: (result) => <ToolResultView result={result} />,
  };
}

// ── section ──────────────────────────────────────────────────────────────────

export default function McpSection() {
  const ctx = usePlayground();
  const { networkId, network, key, mcpToken, setMcpToken, track } = ctx;
  const [customUrl, setCustomUrl] = usePersistentString("tachi.mcpCustomUrl", DEFAULT_LOCAL_MCP_URL);

  const endpoint: EndpointParams = networkId === "custom" ? { network: "custom", url: customUrl } : { network: networkId };
  const mcpUrl = networkId === "custom" ? customUrl : HOSTED_MCP_URLS[networkId];
  const hostedOrigin = networkId === "custom" ? null : new URL(HOSTED_MCP_URLS[networkId]).origin;
  const endpointKey = `${endpoint.network}|${mcpUrl}`;

  const [connection, setConnection] = useState<{ key: string; data: ListToolsData } | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const live = connection?.key === endpointKey ? connection.data : null;

  const server = <T,>(action: string, params: Record<string, unknown> = {}) =>
    callServer<T>(ROUTE, action, { ...endpoint, token: mcpToken || undefined, ...params });

  const callTool = (name: string, args: Record<string, unknown>) => server<CallToolResultLike>("callTool", { name, arguments: args });

  async function connect() {
    setConnecting(true);
    setConnectError(null);
    try {
      const data = await track("mcp", "listTools", { url: mcpUrl }, () => server<ListToolsData>("listTools"));
      setConnection({ key: endpointKey, data });
    } catch (e) {
      setConnectError(errorMessage(e));
    } finally {
      setConnecting(false);
    }
  }

  const serverSpecs: MethodSpec[] = [
    {
      name: "health",
      signature: `GET ${URL.canParse(mcpUrl) ? new URL(mcpUrl).origin : mcpUrl}/healthz`,
      description: "Unauthenticated liveness check of the MCP server (returns its open session count).",
      run: () => server("health"),
    },
    {
      name: "listTools",
      signature: "tools/list (paginated)",
      description: "The tools this token can see, with live input schemas, plus server info and capabilities. Same call as Connect.",
      run: () => server<ListToolsData>("listTools"),
      onSuccess: (data) => setConnection({ key: endpointKey, data: data as ListToolsData }),
    },
    {
      name: "listResources",
      signature: "resources/list",
      description: "MCP resources, if the server advertises the capability (the Tachi server exposes tools only).",
      run: () => server("listResources"),
    },
    {
      name: "listPrompts",
      signature: "prompts/list",
      description: "MCP prompts, if the server advertises the capability (the Tachi server exposes tools only).",
      run: () => server("listPrompts"),
    },
  ];

  const address = key?.address;
  const tools: { tool: Parameters<typeof toolSpec>[0]; info: McpToolInfo | undefined; category: string }[] = live
    ? live.tools.map((t) => {
        const info = MCP_TOOLS_BY_NAME.get(t.name);
        return { tool: { ...t, readOnly: t.annotations?.readOnlyHint }, info, category: info?.category ?? "Other" };
      })
    : MCP_TOOLS.map((t) => ({ tool: t, info: t, category: t.category }));
  const categories = [...MCP_CATEGORIES, "Other"].filter((c) => tools.some((t) => t.category === c));

  return (
    <div>
      <SectionHeader
        title="MCP Server"
        description={
          <>
            The Tachi MCP server gives AI agents read tools (balances, finality, proofs, vaults, SatVM tokens) and{" "}
            <em>prepare</em> tools for payments, contract calls, vault actions, payment requests and schedules. Nothing moves until
            the account owner approves it in the Taurus Vault extension; the server never holds keys. Calls go through this
            app&apos;s <code className="font-mono">{ROUTE}</code> route (the hosted server has no CORS); each call opens and closes
            its own MCP session.
          </>
        }
      >
        {live ? <Badge tone="green">connected · {live.tools.length} tools</Badge> : <Badge>not connected</Badge>}
      </SectionHeader>

      <Group title="Connection">
        <Card className="flex flex-col gap-3">
          <label className="block">
            <Label hint={networkId === "custom" ? "self-hosted, localhost only" : "follows the network picker"}>MCP endpoint</Label>
            {networkId === "custom" ? (
              <input
                key={customUrl}
                className={inputClass}
                defaultValue={customUrl}
                spellCheck={false}
                placeholder={DEFAULT_LOCAL_MCP_URL}
                onBlur={(e) => setCustomUrl(e.target.value.trim())}
              />
            ) : (
              <div className="flex items-center gap-2 font-mono text-xs text-zinc-200">
                <Badge tone="orange">{network.label}</Badge>
                {mcpUrl}
              </div>
            )}
          </label>
          <TokenInput token={mcpToken} setToken={setMcpToken} />
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={connect} busy={connecting}>
              {live ? "Reconnect" : "Connect"}
            </Button>
            {live ? (
              <Button variant="ghost" onClick={() => setConnection(null)}>
                Disconnect
              </Button>
            ) : null}
            {hostedOrigin ? <ExternalLink href={`${hostedOrigin}/#access`}>Get access</ExternalLink> : null}
            {hostedOrigin ? <ExternalLink href={`${hostedOrigin}/#tools`}>Tool docs</ExternalLink> : null}
          </div>
          {connectError ? <ErrorBox message={connectError} /> : null}
          {live ? (
            <KeyValue
              rows={[
                ["server", `${live.server?.title ?? live.server?.name ?? "?"} v${live.server?.version ?? "?"}`],
                ["tools", `${live.tools.length} (${live.tools.filter((t) => t.annotations?.readOnlyHint === false).length} write)`],
                ["capabilities", Object.keys(live.capabilities ?? {}).join(", ") || "none"],
                ...(live.instructions ? ([["instructions", live.instructions]] as [ReactNode, ReactNode][]) : []),
              ]}
            />
          ) : null}
        </Card>
        <Card className="flex flex-col gap-2 text-xs leading-5 text-zinc-400">
          <div className="text-sm font-medium text-zinc-200">How access works</div>
          <p>
            The hosted server needs a bearer token approved by an operator. Request one on the server&apos;s site or with the form
            below: your browser generates the token and only its SHA-256 is sent. Ask for <em>Read + payments</em> and list your
            Tachi address to use the prepare tools.
          </p>
          <p>
            Read tools work with a read-only token. Write tools return an <code className="font-mono">approval_url</code>: the owner
            opens it with Taurus Vault (v1.3.0+), which builds and signs the tx from their own coins; the server verifies it and
            broadcasts once. Limits: 120 calls/min by default, per-payment cap up to 100,000 sats, a rolling daily cap per account,
            and arguments up to {MCP_MAX_ARGS_BYTES / 1024} KB.
          </p>
          <p>
            Self-hosting: run the server with <code className="font-mono">TACHI_TRANSPORT=http</code> and a principals file, then
            pick <em>Custom RPC…</em> in the top bar and enter its <code className="font-mono">http://localhost:&lt;port&gt;/mcp</code> URL
            here.
          </p>
        </Card>
      </Group>

      <Group title="Server" description="Protocol-level calls: health, tool discovery, resources and prompts.">
        <MethodList specs={serverSpecs} source="mcp" />
      </Group>

      {hostedOrigin && endpoint.network !== "custom" ? (
        <AccessGroup
          network={endpoint.network}
          hostedOrigin={hostedOrigin}
          address={address}
          onTokenIssued={setMcpToken}
          server={server}
        />
      ) : null}

      <div key={`${live ? "live" : "catalog"}|${endpointKey}|${address ?? ""}`}>
        {live ? null : (
          <div className="mb-4">
            <Notice tone="warn">
              Not connected: showing the {MCP_TOOLS.length} tools the server documents. Each card still really calls{" "}
              <code className="font-mono">tools/call</code> through {ROUTE}; without an approved token it fails with the
              server&apos;s 401. Read tools need a read token; write tools need the write scope and are only advertised to such
              tokens.
            </Notice>
          </div>
        )}
        {categories.map((category) => (
          <Group key={category} title={`Tools · ${category}`}>
            <MethodList
              source="mcp"
              specs={tools.filter((t) => t.category === category).map((t) => toolSpec(t.tool, t.info, address, callTool))}
            />
          </Group>
        ))}
      </div>

      <AgentSnippets mcpUrl={mcpUrl} rpcUrl={network.rpcUrl} hrp={network.hrp} address={address} />
    </div>
  );
}

function TokenInput({ token, setToken }: { token: string; setToken: (t: string) => void }) {
  const [show, setShow] = useState(false);
  return (
    <label className="block">
      <Label
        hint={
          <button type="button" className="text-orange-400 hover:underline" onClick={() => setShow((s) => !s)}>
            {show ? "hide" : "show"}
          </button>
        }
      >
        Bearer token
      </Label>
      <input
        className={inputClass}
        type={show ? "text" : "password"}
        autoComplete="off"
        spellCheck={false}
        placeholder="tachi_… (empty: hosted servers fall back to the route's TACHI_MCP_TOKEN)"
        value={token}
        onChange={(e) => setToken(e.target.value.trim())}
      />
      <span className="mt-1 block text-[11px] leading-4 text-zinc-500">
        Kept in this browser&apos;s localStorage and sent only to this app&apos;s {ROUTE} route, which forwards it as{" "}
        <code className="font-mono">Authorization: Bearer</code> and never logs or returns it.
      </span>
    </label>
  );
}

// ── access requests (the hosted server's /access-requests API) ──────────────

function AccessGroup({
  network,
  hostedOrigin,
  address,
  onTokenIssued,
  server,
}: {
  network: "signet" | "regtest";
  hostedOrigin: string;
  address: string | undefined;
  onTokenIssued: (token: string) => void;
  server: <T>(action: string, params?: Record<string, unknown>) => Promise<T>;
}) {
  const [newToken, setNewToken] = useState("");
  const [saved, setSaved] = useState(false);
  const [requestId, setRequestId] = usePersistentString("tachi.mcpAccessRequest", "");

  function generate() {
    setNewToken(`tachi_${bytesToHex(crypto.getRandomValues(new Uint8Array(32)))}`);
    setSaved(false);
  }

  const requestSpec: MethodSpec = {
    name: "requestAccess",
    signature: `POST ${hostedOrigin}/access-requests`,
    writes: true,
    actionLabel: "Submit request",
    description: (
      <>
        Sends an access request for <b>{network}</b> to the operators, carrying only the SHA-256 of the token generated above.
        Once sent, the token replaces this playground&apos;s current MCP token; it starts working after an operator approves the
        request.
      </>
    ),
    fields: [
      { name: "name", required: true, placeholder: "Ada Lovelace", help: "2–80 chars" },
      { name: "contact", required: true, placeholder: "email, Telegram or Discord", help: "3–120 chars" },
      { name: "organization", placeholder: "optional" },
      {
        name: "access",
        type: "select",
        defaultValue: "read",
        options: [
          { value: "read", label: "Read-only (balances, finality, proofs, tokens)" },
          { value: "write", label: "Read + payments (owner-approved)" },
        ],
      },
      {
        name: "accounts",
        type: "textarea",
        prefill: "address",
        defaultValue: address ?? "",
        help: "Tachi addresses or x-only pubkeys, one per line (max 10). Required for payments.",
      },
      { name: "calls_per_min", label: "calls per minute", type: "number", defaultValue: "120", help: "10–10,000" },
      { name: "use_case", label: "what will your agent do?", type: "textarea", required: true, help: "10–1000 chars" },
    ],
    run: async (v) => {
      if (!newToken || !saved) throw new Error("Generate a token and confirm you saved it first.");
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(newToken));
      return server("requestAccess", {
        request: {
          name: v.name,
          contact: v.contact,
          organization: v.organization,
          use_case: v.use_case,
          want_write: v.access === "write",
          calls_per_min: v.calls_per_min ?? 120,
          accounts: String(v.accounts ?? "")
            .split(/[\s,]+/)
            .filter(Boolean),
          token_sha256: bytesToHex(new Uint8Array(digest)),
        },
      });
    },
    onSuccess: (result) => {
      onTokenIssued(newToken);
      const id = isRecord(result) && typeof result.id === "string" ? result.id : "";
      if (id) setRequestId(id);
    },
  };

  const statusSpec: MethodSpec = {
    name: "accessStatus",
    signature: `GET ${hostedOrigin}/access-requests/<id>`,
    description: "Status of an access request: pending, approved (with scopes and rate limit) or rejected.",
    fields: [{ name: "id", label: "request id", required: true, defaultValue: requestId, placeholder: "32-char hex" }],
    run: (v) => server("accessStatus", { id: v.id }),
  };

  return (
    <Group
      title="Access"
      description={
        <>
          The same self-service flow as the <ExternalLink href={`${hostedOrigin}/#access`}>server&apos;s access page</ExternalLink>,
          through {ROUTE}.
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-2">
          <div className="text-sm font-medium text-zinc-200">1. Generate a token (in this browser)</div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={generate}>
              {newToken ? "Generate a new token" : "Generate token"}
            </Button>
          </div>
          {newToken ? (
            <>
              <div className="flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950 p-2">
                <code className="min-w-0 flex-1 break-all font-mono text-xs text-zinc-200">{newToken}</code>
                <CopyButton text={newToken} />
              </div>
              <label className="flex items-center gap-2 text-xs text-zinc-300">
                <input type="checkbox" className="size-4 accent-orange-500" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
                I saved this token. It is shown once; if I lose it, I request access again.
              </label>
            </>
          ) : null}
        </Card>
        <MethodRunner key={address ?? ""} spec={requestSpec} source="mcp" />
      </div>
      <MethodRunner key={requestId} spec={statusSpec} source="mcp" />
    </Group>
  );
}

// ── "use it from an agent" snippets (never contain the real token) ──────────

function AgentSnippets({ mcpUrl, rpcUrl, hrp, address }: { mcpUrl: string; rpcUrl: string; hrp: string; address: string | undefined }) {
  const account = address ?? `<your ${hrp}1p… address>`;
  const snippets: { title: string; note?: string; code: string }[] = [
    {
      title: "Claude Code · hosted server",
      note: "export TACHI_TOKEN=<your token> first. Then run /mcp in claude: tachi should show as connected.",
      code: `claude mcp add --transport http tachi ${mcpUrl} \\\n  --header "Authorization: Bearer $TACHI_TOKEN"`,
    },
    {
      title: "Claude Code · local stdio server (read tools, no token)",
      note: "Needs Node.js 22+. TACHI_ACCOUNTS lists the only accounts the agent may read.",
      code: `claude mcp add tachi \\\n  --env TACHI_RPC_URL=${rpcUrl} \\\n  --env TACHI_ACCOUNTS=${account} \\\n  -- npx -y @tachibtc/tachi-mcp-server`,
    },
    {
      title: "Claude Desktop · hosted server via mcp-remote",
      note: "Settings → Developer → Edit Config (claude_desktop_config.json), then restart Claude Desktop.",
      code: JSON.stringify(
        {
          mcpServers: {
            tachi: {
              command: "npx",
              args: ["-y", "mcp-remote", mcpUrl, "--header", "Authorization:${AUTH_HEADER}"],
              env: { AUTH_HEADER: "Bearer <your token>" },
            },
          },
        },
        null,
        2,
      ),
    },
    {
      title: "Cursor / any client · mcpServers JSON",
      code: JSON.stringify(
        {
          mcpServers: {
            tachi: { url: mcpUrl, headers: { Authorization: "Bearer <your token>" } },
            "tachi-local": {
              command: "npx",
              args: ["-y", "@tachibtc/tachi-mcp-server"],
              env: { TACHI_RPC_URL: rpcUrl, TACHI_ACCOUNTS: account },
            },
          },
        },
        null,
        2,
      ),
    },
    {
      title: "TypeScript · @modelcontextprotocol/sdk",
      code: `import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const client = new Client({ name: "my-agent", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL("${mcpUrl}"), {
    requestInit: { headers: { authorization: \`Bearer \${process.env.TACHI_TOKEN}\` } },
  }),
);

const status = await client.callTool({ name: "get_network_status", arguments: {} });
console.log(status.structuredContent);

const balances = await client.callTool({ name: "get_balances", arguments: { account: "${account}" } });
console.log(balances.structuredContent);
await client.close();`,
    },
  ];

  return (
    <Group title="Use it from an agent" description="Generated for the current network and your address. The token is never embedded.">
      {snippets.map((s) => (
        <Card key={s.title} className="flex min-w-0 flex-col gap-2">
          <div className="text-sm font-medium text-zinc-200">{s.title}</div>
          {s.note ? <div className="text-[11px] text-zinc-500">{s.note}</div> : null}
          <JsonView value={s.code} maxHeight="20rem" />
        </Card>
      ))}
    </Group>
  );
}
