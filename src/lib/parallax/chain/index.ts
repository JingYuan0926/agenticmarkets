import type { ChainClient, ParallaxNetwork } from "../types";
import { LocalChainClient } from "./local";
import { TachiChainClient } from "./tachi";

export { LocalChainClient, ANVIL_DEFAULT_KEYS } from "./local";
export { TachiChainClient, selectVtxos, sizeGasLimit } from "./tachi";
export { ParallaxRevertError, decodeRevert } from "./errors";

/** A ChainClient for `network`; read-only (calls only) when no secret key is given. */
export function createChainClient(network: ParallaxNetwork, secretKeyHex?: string): ChainClient {
  if (network === "signet") return new TachiChainClient({ secretKeyHex });
  if (network === "local") return new LocalChainClient({ secretKeyHex });
  throw new Error(`Unknown Parallax network: ${String(network)}`);
}
