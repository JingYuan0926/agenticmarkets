/**
 * Parallax agent CLI.
 *
 *   npm run agent -- [run] --config agents/configs/<name>.json [--question <id> [--exit-when-done]] [--poll <sec>]
 *   npm run agent -- once  --config <file> [--question <id>]
 *   npm run agent -- register --config <file>
 *   npm run agent -- read <questionId> --config <file> [--wait] [--poll <sec>]
 *   npm run agent -- status --config <file>
 *
 * Secrets come from the env var named by the config's keyEnv (loaded from .env.local / .env
 * at the repo root when present). PARALLAX_SERVER_URL or --server overrides the report server.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createParallaxClient } from "@/lib/parallax/client";
import { ParallaxHttp } from "@/lib/parallax/http";
import { createSigner } from "@/lib/parallax/signer";
import { PHASE_NAMES, type ParallaxClientApi } from "@/lib/parallax/types";
import { loadAgentConfig, resolveSecretKey, resolveServerUrl, type AgentConfig } from "./config";
import { createProvider } from "./llm";
import { createLogger, errorMessage, type AgentLogger } from "./log";
import { readReport } from "./reader";
import { AgentRunner, fmtPusd } from "./runner";
import { AgentStateStore } from "./state";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMANDS = ["run", "once", "register", "read", "status"] as const;
type Command = (typeof COMMANDS)[number];

const USAGE = `Usage:
  npm run agent -- [run] --config <file> [--question <id> [--exit-when-done]] [--poll <sec>] [--once]
  npm run agent -- once --config <file> [--question <id>]
  npm run agent -- register --config <file>
  npm run agent -- read <questionId> --config <file> [--wait] [--poll <sec>]
  npm run agent -- status --config <file>
Options:
  --server <url>   report server (default: config serverUrl, or $PARALLAX_SERVER_URL)`;

interface Args {
  command: Command;
  positional: string[];
  config?: string;
  question?: bigint;
  poll?: number;
  once: boolean;
  wait: boolean;
  exitWhenDone: boolean;
  server?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { command: "run", positional: [], once: false, wait: false, exitWhenDone: false };
  const rest = [...argv];
  if (rest[0] && (COMMANDS as readonly string[]).includes(rest[0])) args.command = rest.shift() as Command;
  const value = (flag: string) => {
    const v = rest.shift();
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value\n\n${USAGE}`);
    return v;
  };
  while (rest.length) {
    const a = rest.shift()!;
    if (a === "--config" || a === "-c") args.config = value(a);
    else if (a === "--question" || a === "-q") args.question = parseId(value(a));
    else if (a === "--poll") args.poll = Number(value(a));
    else if (a === "--server") args.server = value(a);
    else if (a === "--once") args.once = true;
    else if (a === "--wait") args.wait = true;
    else if (a === "--exit-when-done") args.exitWhenDone = true;
    else if (a === "--help" || a === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else if (a.startsWith("-")) throw new Error(`Unknown option ${a}\n\n${USAGE}`);
    else args.positional.push(a);
  }
  if (args.poll !== undefined && (!Number.isFinite(args.poll) || args.poll < 1)) throw new Error("--poll must be a number of seconds ≥ 1");
  if (args.exitWhenDone && args.question === undefined) throw new Error(`--exit-when-done needs --question\n\n${USAGE}`);
  if (args.command !== "read" && args.positional.length) throw new Error(`Unknown command or argument "${args.positional[0]}"\n\n${USAGE}`);
  return args;
}

function parseId(v: string): bigint {
  if (!/^\d+$/.test(v) || BigInt(v) === BigInt(0)) throw new Error(`"${v}" is not a question id (ids start at 1)`);
  return BigInt(v);
}

function loadEnvFiles(): void {
  for (const file of [".env.local", ".env"]) {
    const p = path.join(REPO_ROOT, file);
    // loadEnvFile never overrides variables already set in the environment.
    if (existsSync(p)) process.loadEnvFile(p);
  }
}

interface Wiring {
  config: AgentConfig;
  log: AgentLogger;
  client: ParallaxClientApi;
  http: ParallaxHttp;
}

function wire(args: Args): Wiring {
  if (!args.config) throw new Error(`--config is required\n\n${USAGE}`);
  const config = loadAgentConfig(args.config);
  if (args.server) process.env.PARALLAX_SERVER_URL = args.server;
  if (args.poll) config.pollIntervalSec = args.poll;
  const log = createLogger(config.name, config.network);
  const secret = resolveSecretKey(config);
  const signer = createSigner(config.network, secret);
  const client = createParallaxClient(config.network, secret);
  if (!client.chain.address || client.chain.address.toLowerCase() !== signer.address.toLowerCase()) {
    throw new Error(`signer address ${signer.address} does not match the chain client address ${client.chain.address}`);
  }
  const http = new ParallaxHttp(resolveServerUrl(config), config.network, signer);
  return { config, log, client, http };
}

async function register({ config, log, client }: Wiring): Promise<void> {
  const operator = client.chain.address!;
  const existing = await client.agentIdOf(operator);
  if (existing === BigInt(0)) {
    log.info(`registering "${config.name}" (operator = owner = ${operator}) with tags [${config.tags.join(", ")}], spend limit ${fmtPusd(config.spendLimit)}`);
    const { agentId, tx } = await client.registerAgent({
      operator,
      name: config.name,
      endpoint: config.endpoint,
      tags: config.tags.join(","),
      spendLimit: config.spendLimit,
    });
    log.tx(`register agent ${agentId}`, tx);
    return;
  }
  const agent = await client.getAgent(existing);
  log.info(`already registered as agent ${existing} ("${agent.name}", tags "${agent.tags}")`);
  if (agent.tags !== config.tags.join(",") || agent.endpoint !== config.endpoint) {
    log.warn(`on-chain tags/endpoint differ from the config ("${agent.tags}", ${agent.endpoint}); the owner can change them with AgentRegistry.update`);
  }
  if (agent.spendLimit !== config.spendLimit) {
    if (agent.owner.toLowerCase() !== operator.toLowerCase()) {
      log.warn(`spend limit is ${fmtPusd(agent.spendLimit)} but the config says ${fmtPusd(config.spendLimit)}; only the owner ${agent.owner} can change it`);
      return;
    }
    const tx = await client.setSpendLimit(existing, config.spendLimit);
    log.tx(`set spend limit ${fmtPusd(agent.spendLimit)} → ${fmtPusd(config.spendLimit)}`, tx);
  }
}

async function status({ config, log, client }: Wiring): Promise<void> {
  const me = client.chain.address!;
  const [agentId, balance, questions] = await Promise.all([client.agentIdOf(me), client.balanceOf(me), client.listQuestions()]);
  log.info(`network ${config.network}, address ${me}, pUSD balance ${fmtPusd(balance)}`);
  if (agentId === BigInt(0)) log.info(`not registered (run: npm run agent -- register --config ${config.sourcePath})`);
  else {
    const a = await client.getAgent(agentId);
    log.info(
      `agent ${agentId} "${a.name}" tags "${a.tags}": spend ${fmtPusd(a.spent)} of ${fmtPusd(a.spendLimit)}; ` +
        `${a.questionsEntered} entered, ${a.wins} won, ${a.votesCast} votes (${a.votesForWinner} for the winner)`,
    );
  }
  for (const q of questions) {
    const phase = await client.currentPhase(q.id);
    log.info(`  #${q.id} [${PHASE_NAMES[phase]}] ${q.submissionCount}/${q.params.maxAgents} agents, bounty ${fmtPusd(q.params.bounty)}, tags "${q.params.tags}": ${q.params.question}`);
  }
}

async function main(): Promise<void> {
  loadEnvFiles();
  const args = parseArgs(process.argv.slice(2));
  const command: Command = args.command === "run" && args.once ? "once" : args.command;
  const w = wire(args);

  switch (command) {
    case "register":
      return register(w);
    case "status":
      return status(w);
    case "read": {
      const id = args.positional[0] ? parseId(args.positional[0]) : args.question;
      if (id === undefined) throw new Error(`read needs a question id\n\n${USAGE}`);
      await readReport({ config: w.config, client: w.client, http: w.http, log: w.log }, id, { wait: args.wait, pollSec: w.config.pollIntervalSec });
      return;
    }
    case "run":
    case "once": {
      const runner = new AgentRunner({
        config: w.config,
        client: w.client,
        docs: w.http,
        provider: createProvider(w.config, (m) => w.log.info(m)),
        state: new AgentStateStore(w.config.name),
        log: w.log,
      });
      if (command === "once") return runner.tick(args.question);
      const stop = () => {
        w.log.info("stopping after the current step…");
        runner.stop();
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return runner.run(args.question, { exitWhenDone: args.exitWhenDone });
    }
  }
}

main().catch((e) => {
  console.error(`agent: ${errorMessage(e)}`);
  process.exit(1);
});
