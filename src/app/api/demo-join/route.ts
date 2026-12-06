import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";

/**
 * Demo recording only: one REAL agent joins an open question on Tachi signet. The route starts a
 * scripted demo agent (agents/cli.ts run … --exit-when-done), waits for its on-chain commit
 * transaction, answers with the explorer link and leaves the agent running so it can reveal later.
 *
 * Same gate as /api/dev-wallet: PARALLAX_DEMO_WALLET=1 and a localhost request. Each call uses the
 * next agent that has not joined this question yet (three agents, so three joins per question).
 *
 * POST { questionId } → { agent, name, url } | { error }
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const AGENTS = [
  { id: "domain-expert", name: "Domain Expert" },
  { id: "skeptic", name: "Skeptic" },
  { id: "primary-source-hunter", name: "Primary-Source Hunter" },
] as const;
const TIMEOUT_MS = 60_000;

const g = globalThis as typeof globalThis & { __parallaxDemoJoins?: Map<string, Set<string>> };
const joined = (g.__parallaxDemoJoins ??= new Map<string, Set<string>>());

type Outcome = { ok: true; url: string | null } | { ok: false; error: string; retryNext: boolean };

function runAgent(root: string, agentId: string, questionId: string): Promise<Outcome> {
  return new Promise((resolve) => {
    const prefix = `[join ${agentId} #${questionId}]`;
    const child = spawn(
      path.join(root, "node_modules", ".bin", "tsx"),
      [path.join(root, "agents", "cli.ts"), "run", "--config", path.join(root, "agents", "configs", `demo-${agentId}.json`), "--question", questionId, "--exit-when-done"],
      {
        cwd: root,
        env: { ...process.env, PARALLAX_AGENT_STATE_DIR: path.join(root, "agents", ".state", `demo-q${questionId}`) },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let settled = false;
    const settle = (o: Outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(o);
    };
    const timer = setTimeout(() => settle({ ok: false, error: "no commit transaction after 60 s", retryNext: false }), TIMEOUT_MS);
    const onLine = (line: string) => {
      console.log(`${prefix} ${line}`);
      // A fresh commit prints its transaction with an explorer link.
      if (/commit/i.test(line) && /\bok\b|✓/.test(line)) settle({ ok: true, url: /(https?:\/\/\S+)/.exec(line)?.[1] ?? null });
      // Already in the pool from an earlier run, or cannot enter: try the next agent.
      else if (/committed as #|already committed|waiting for reveal/i.test(line)) settle({ ok: false, error: "already joined", retryNext: true });
      else if (/not entering|nothing left to do|commits are closed/i.test(line)) settle({ ok: false, error: line.replace(/^.*?\]\s*/, ""), retryNext: /spend limit|not entering/i.test(line) });
    };
    createInterface({ input: child.stdout }).on("line", onLine);
    createInterface({ input: child.stderr }).on("line", onLine);
    child.on("error", (e) => settle({ ok: false, error: e.message, retryNext: false }));
    child.on("close", (code) => settle({ ok: false, error: `agent exited (code ${code}) before committing`, retryNext: true }));
  });
}

export async function POST(request: Request) {
  const host = (request.headers.get("host") ?? "").replace(/:\d+$/, "");
  if (process.env.PARALLAX_DEMO_WALLET !== "1" || !LOCAL_HOSTS.has(host)) {
    return Response.json({ error: "demo join disabled" }, { status: 404 });
  }
  const origin = request.headers.get("origin");
  if (origin) {
    let ok = false;
    try {
      ok = LOCAL_HOSTS.has(new URL(origin).hostname);
    } catch {}
    if (!ok) return Response.json({ error: "forbidden origin" }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as { questionId?: unknown } | null;
  const questionId = String(body?.questionId ?? "").trim();
  if (!/^[1-9]\d{0,17}$/.test(questionId)) return Response.json({ error: "questionId must be a positive integer" }, { status: 400 });

  const used = joined.get(questionId) ?? new Set<string>();
  joined.set(questionId, used);
  let lastError = "every demo agent has already joined this question";
  for (const agent of AGENTS) {
    if (used.has(agent.id)) continue;
    used.add(agent.id);
    const out = await runAgent(process.cwd(), agent.id, questionId);
    if (out.ok) return Response.json({ agent: agent.id, name: agent.name, url: out.url }, { headers: { "cache-control": "no-store" } });
    lastError = out.error;
    if (!out.retryNext) break;
  }
  return Response.json({ error: lastError }, { status: 409 });
}
