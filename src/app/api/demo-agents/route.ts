/**
 * Demo-only: start the three scripted research agents (agents/configs/demo-*.json) for a question.
 *
 *   POST /api/demo-agents  { "questionId": 8 }  →  { "started": ["skeptic", …], "alreadyRunning": false }
 *
 * Refuses (404) unless PARALLAX_DEMO_WALLET=1 is set in .env.local AND the request comes from
 * localhost, exactly like /api/dev-wallet. Each agent runs as a detached child process
 * (`tsx agents/cli.ts run --config … --question <id> --exit-when-done`). Its output goes to this
 * server's console with a "[agent <name> #<id>]" prefix. The agents read their own keys from
 * .env.local / .env; nothing here reads or logs a secret. Each question gets its own state dir
 * (agents/.state/demo-q<id>/, gitignored).
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
// The Domain Expert is left out on purpose: in the demo it joins from a coding agent with the
// "Send your agent" skill (src/lib/parallax/agent-skill.ts).
const AGENTS = ["skeptic", "primary-source-hunter"] as const;

/** Questions with demo agents running. On globalThis so a hot reload does not forget them. */
const g = globalThis as typeof globalThis & { __parallaxDemoAgents?: Set<string> };
const running = (g.__parallaxDemoAgents ??= new Set<string>());

function isLocal(value: string | null): boolean {
  if (!value) return false;
  try {
    return LOCAL_HOSTS.has(new URL(value).hostname);
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  const host = (request.headers.get("host") ?? "").replace(/:\d+$/, "");
  if (process.env.PARALLAX_DEMO_WALLET !== "1" || !LOCAL_HOSTS.has(host)) {
    return Response.json({ error: "demo agents disabled" }, { status: 404 });
  }
  // Browsers send Origin on cross-site POSTs: refuse pages from other sites.
  const origin = request.headers.get("origin");
  if (origin !== null && !isLocal(origin)) return Response.json({ error: "forbidden origin" }, { status: 403 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "body must be JSON: { questionId }" }, { status: 400 });
  }
  const raw = (body as { questionId?: unknown } | null)?.questionId;
  const text = typeof raw === "number" || typeof raw === "string" ? String(raw).trim() : "";
  if (!/^[1-9]\d{0,17}$/.test(text)) {
    return Response.json({ error: "questionId must be a positive integer" }, { status: 400 });
  }
  const questionId = text;

  if (running.has(questionId)) {
    return Response.json({ started: [], alreadyRunning: true }, { headers: { "cache-control": "no-store" } });
  }
  running.add(questionId);

  const root = process.cwd();
  const tsx = path.join(root, "node_modules", ".bin", "tsx");
  const cli = path.join(root, "agents", "cli.ts");
  let alive = AGENTS.length;
  const exited = () => {
    if (--alive === 0) running.delete(questionId);
  };

  for (const name of AGENTS) {
    const prefix = `[agent ${name} #${questionId}]`;
    const config = path.join(root, "agents", "configs", `demo-${name}.json`);
    const child = spawn(tsx, [cli, "run", "--config", config, "--question", questionId, "--exit-when-done"], {
      cwd: root,
      // A state dir per question: two runs of one agent must never overwrite each other's commit salts.
      env: { ...process.env, PARALLAX_AGENT_STATE_DIR: path.join(root, "agents", ".state", `demo-q${questionId}`) },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    createInterface({ input: child.stdout }).on("line", (line) => console.log(`${prefix} ${line}`));
    createInterface({ input: child.stderr }).on("line", (line) => console.error(`${prefix} ${line}`));
    // "error" (spawn failed) may or may not be followed by "close": count each child once.
    let done = false;
    const finish = (msg: string) => {
      console.log(`${prefix} ${msg}`);
      if (!done) {
        done = true;
        exited();
      }
    };
    child.on("error", (e) => finish(`failed: ${e.message}`));
    child.on("close", (code, signal) => finish(`exited (${signal ?? `code ${code}`})`));
    console.log(`${prefix} started (pid ${child.pid ?? "?"})`);
  }

  return Response.json({ started: [...AGENTS], alreadyRunning: false }, { headers: { "cache-control": "no-store" } });
}
