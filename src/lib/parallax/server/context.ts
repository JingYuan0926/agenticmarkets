/**
 * Per-network server context (deployment + read-only Parallax client) and the
 * HttpError type the handlers turn into JSON error responses. Server-only.
 */
import { createChainClient } from "../chain";
import { ParallaxClient } from "../client";
import { NETWORKS, defaultNetwork, getDeployment } from "../config";
import type { Deployment, ParallaxClientApi, ParallaxNetwork, X402Requirement } from "../types";

export class HttpError extends Error {
  override name = "HttpError";
  constructor(
    readonly status: number,
    message: string,
    /** Extra JSON fields merged into the error body. */
    readonly body?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface ServerContext {
  network: ParallaxNetwork;
  x402Network: X402Requirement["network"];
  deployment: Deployment;
  /** Read-only: the server never signs transactions. */
  client: ParallaxClientApi;
}

export type ContextResolver = (network: ParallaxNetwork) => ServerContext;

export function isKnownNetwork(value: string): value is ParallaxNetwork {
  return Object.hasOwn(NETWORKS, value);
}

/** Network from a query/body value, defaulting to defaultNetwork(). Unknown → 503. */
export function resolveNetwork(value: unknown): ParallaxNetwork {
  if (value === undefined || value === null || value === "") return defaultNetwork();
  if (typeof value !== "string" || !isKnownNetwork(value)) {
    throw new HttpError(503, `Unknown network ${JSON.stringify(value)}; this server knows: ${Object.keys(NETWORKS).join(", ")}`);
  }
  return value;
}

const contexts = new Map<string, ServerContext>();

/** Default resolver: src/lib/parallax/deployments/<network>.json + a read-only chain client, cached. */
export const defaultContextResolver: ContextResolver = (network) => {
  const deployment = getDeployment(network);
  if (!deployment) {
    throw new HttpError(503, `Parallax is not deployed on "${network}" (src/lib/parallax/deployments/${network}.json is missing)`);
  }
  const key = `${network}:${deployment.contracts.market.toLowerCase()}`;
  let ctx = contexts.get(key);
  if (!ctx) {
    ctx = {
      network,
      x402Network: NETWORKS[network].x402Network,
      deployment,
      client: new ParallaxClient(createChainClient(network), deployment),
    };
    contexts.set(key, ctx);
  }
  return ctx;
};
