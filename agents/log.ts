/** Timestamped, agent-prefixed console logging with explorer links for transactions. */
import type { Hex } from "viem";
import { explorerTx } from "@/lib/parallax/config";
import type { ParallaxNetwork, TxResult } from "@/lib/parallax/types";

export interface AgentLogger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  /** Log a mined transaction: action, hash, status, gas and explorer link. */
  tx(action: string, tx: TxResult): void;
}

export function createLogger(agentName: string, network: ParallaxNetwork): AgentLogger {
  const prefix = () => `${new Date().toISOString()} [${agentName}]`;
  return {
    info: (msg) => console.log(`${prefix()} ${msg}`),
    warn: (msg) => console.warn(`${prefix()} WARN ${msg}`),
    error: (msg) => console.error(`${prefix()} ERROR ${msg}`),
    tx: (action, tx) => {
      const link = tx.explorerUrl ?? txLink(network, tx.hash);
      const status = tx.status === "success" ? "ok" : `REVERTED${tx.error ? ` (${tx.error})` : ""}`;
      console.log(`${prefix()} tx ${action}: ${status} hash=${tx.hash} gas=${tx.gasUsed}${link ? ` ${link}` : ""}`);
    },
  };
}

export function txLink(network: ParallaxNetwork, hash: Hex): string | null {
  return explorerTx(network, hash) ?? null;
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
