export type NetworkId = "signet" | "regtest" | "custom";

export interface NetworkConfig {
  id: NetworkId;
  label: string;
  /** Tachi daemon RPC base URL (CORS-open, called straight from the browser). */
  rpcUrl: string;
  /** Hosted Tachi MCP server (Streamable HTTP endpoint). Called through /api/mcp. */
  mcpUrl: string;
  /** Block explorer base URL, or "" when there is none. */
  explorerUrl: string;
  /** Faucet page, or "" when there is none. */
  faucetUrl: string;
  /** bech32m human-readable part for taproot addresses. */
  hrp: "tb" | "bcrt";
  /** Network name taurus-vault-core / wallet-aggregator expect. */
  walletChain: "signet" | "regtest";
  /** Tachi chain id the daemon reports (used for tx sighash domain separation). */
  chainId: string;
}

export const NETWORKS: Record<Exclude<NetworkId, "custom">, NetworkConfig> = {
  signet: {
    id: "signet",
    label: "Bitcoin Signet",
    rpcUrl: "https://rpc-signet.tachibtc.com",
    mcpUrl: "https://mcp-signet.tachibtc.com/mcp",
    explorerUrl: "https://signet.tachibtcscan.com",
    faucetUrl: "https://faucet.tachibtc.com/signet",
    hrp: "tb",
    walletChain: "signet",
    chainId: "tachi-signet-1",
  },
  regtest: {
    id: "regtest",
    label: "Regtest",
    rpcUrl: "https://rpc-regtest.tachibtc.com",
    mcpUrl: "https://mcp-regtest.tachibtc.com/mcp",
    explorerUrl: "",
    faucetUrl: "",
    hrp: "bcrt",
    walletChain: "regtest",
    chainId: "tachi-regtest-1",
  },
};

export const DEFAULT_NETWORK = NETWORKS.signet;

// Routes below are taken from the signet explorer's own search router.

/** Explorer link for a Tachi tx hash (ledger or EVM), or null when the network has no explorer. */
export function explorerTxUrl(net: NetworkConfig, hash: string): string | null {
  if (!net.explorerUrl) return null;
  return `${net.explorerUrl}/tx/${hash.replace(/^0x/, "")}`;
}

/** Explorer link for a taproot address / x-only pubkey, or a 0x EVM address. */
export function explorerAddressUrl(net: NetworkConfig, address: string): string | null {
  if (!net.explorerUrl) return null;
  if (/^0x[0-9a-fA-F]{40}$/.test(address)) return `${net.explorerUrl}/evm/address/${address.toLowerCase()}`;
  return `${net.explorerUrl}/address?address=${encodeURIComponent(address)}`;
}

/** Explorer link for a deployed EVM contract. */
export function explorerContractUrl(net: NetworkConfig, address: string): string | null {
  if (!net.explorerUrl) return null;
  return `${net.explorerUrl}/evm/contract/${address.toLowerCase()}`;
}

export function explorerVtxoUrl(net: NetworkConfig, id: string): string | null {
  if (!net.explorerUrl) return null;
  return `${net.explorerUrl}/vtxo/${id}`;
}

export function explorerEpochUrl(net: NetworkConfig, id: number | string): string | null {
  if (!net.explorerUrl) return null;
  return `${net.explorerUrl}/epoch/${id}`;
}
