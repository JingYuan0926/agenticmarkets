/**
 * Network endpoints and deployed contract addresses. Browser-safe.
 */
import type { Address, Hex } from "viem";
import type { Deployment, ParallaxNetwork } from "./types";
import localDeployment from "./deployments/local.json";
import signetDeployment from "./deployments/signet.json";

export interface NetworkConfig {
  rpcUrl: string;
  chainId: number;
  explorerUrl: string | null;
  x402Network: "tachi-signet" | "local";
}

/** Reads an optional override without assuming `process` exists (browser bundles). */
function envOverride(name: string): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

export const TACHI_SIGNET_RPC_URL = "https://rpc-signet.tachibtc.com";
export const TACHI_SIGNET_EXPLORER_URL = "https://signet.tachibtcscan.com";
export const TACHI_CHAIN_ID = 1413695561; // 0x54434849 ("TCHI")
export const LOCAL_CHAIN_ID = 31337;

export const NETWORKS: Record<ParallaxNetwork, NetworkConfig> = {
  signet: {
    rpcUrl: envOverride("PARALLAX_SIGNET_RPC_URL") ?? TACHI_SIGNET_RPC_URL,
    chainId: TACHI_CHAIN_ID,
    explorerUrl: TACHI_SIGNET_EXPLORER_URL,
    x402Network: "tachi-signet",
  },
  local: {
    rpcUrl: envOverride("PARALLAX_LOCAL_RPC_URL") ?? "http://127.0.0.1:8545",
    chainId: LOCAL_CHAIN_ID,
    explorerUrl: null,
    x402Network: "local",
  },
};

// The deployment files hold `null` until scripts/parallax/deploy.ts writes them.
const DEPLOYMENTS: Record<ParallaxNetwork, Deployment | null> = {
  signet: signetDeployment as unknown as Deployment | null,
  local: localDeployment as unknown as Deployment | null,
};

export function getDeployment(network: ParallaxNetwork): Deployment | null {
  const deployment = DEPLOYMENTS[network];
  return deployment && deployment.contracts ? deployment : null;
}

export function isParallaxNetwork(value: unknown): value is ParallaxNetwork {
  return value === "signet" || value === "local";
}

export function defaultNetwork(): ParallaxNetwork {
  // Literal access so Next.js inlines it into client bundles.
  const configured = process.env.NEXT_PUBLIC_PARALLAX_NETWORK;
  return isParallaxNetwork(configured) ? configured : "signet";
}

function strip0x(hex: string): string {
  return hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
}

/** Explorer link for a Tachi tx hash (null on networks without an explorer). */
export function explorerTx(network: ParallaxNetwork, hash: Hex | string): string | null {
  const base = NETWORKS[network].explorerUrl;
  return base ? `${base}/tx/${strip0x(hash).toLowerCase()}` : null;
}

/** Explorer link for an EVM account. */
export function explorerAddress(network: ParallaxNetwork, address: Address | string): string | null {
  const base = NETWORKS[network].explorerUrl;
  return base ? `${base}/evm/address/${address.toLowerCase()}` : null;
}

/** Explorer link for a deployed EVM contract. */
export function explorerContract(network: ParallaxNetwork, address: Address | string): string | null {
  const base = NETWORKS[network].explorerUrl;
  return base ? `${base}/evm/contract/${address.toLowerCase()}` : null;
}
