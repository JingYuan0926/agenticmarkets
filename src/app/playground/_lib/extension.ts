/**
 * The API the Taurus Vault browser extension injects as `window.tachi`.
 *
 * There is no published type package for it: these shapes follow how the
 * official Tachi MCP server's approval page calls it. Every method and result
 * field is optional because extension versions differ in what they expose.
 * Amounts are decimal strings (sats), never numbers.
 */

export type ExtensionNetwork = "signet" | "regtest";

export interface ConnectParams {
  appName: string;
}

/** What connect resolves with is not documented; it is shown as returned. */
export type ConnectResult = Record<string, unknown>;

export interface LedgerPayment {
  /** Recipient taproot address or x-only pubkey. */
  to: string;
  amountSats: string;
}

export type SignLedgerTransferParams =
  | (LedgerPayment & { feeSats: string; memo?: string })
  | { payments: LedgerPayment[]; feeSats: string; memo?: string };

/** A signed Tachi ledger transaction (not broadcast). */
export interface SignedTachiTx {
  signedTachiTxHex?: string;
  /** x-only pubkey of the account that signed. */
  from?: string;
}

export interface SignEvmTxParams {
  network: ExtensionNetwork;
  type: "deploy" | "call";
  /** Contract address; omitted for a deploy. */
  to?: string;
  /** 0x calldata, or init code for a deploy. */
  data: string;
  gasLimit: string;
  /** Millisats per gas. */
  gasPrice: string;
  /** When true the extension broadcasts the tx itself. */
  broadcast: boolean;
}

export interface SignEvmTxResult {
  signedTxHex?: string;
  pubKey?: string;
  [extra: string]: unknown;
}

export type SignPaymentRequestParams =
  | { op: "create"; amountSats: string; expiryHeight: string; memo?: string; feeSats: string }
  | { op: "pay"; requestId: string; to: string; amountSats: string; feeSats: string }
  | { op: "cancel"; requestId: string; feeSats: string };

export interface VaultDepositParams {
  amountSats: string;
}

export interface VaultDepositResult {
  /** Bitcoin L1 funding txid. */
  txid?: string;
  vout?: number;
  vaultAddress?: string;
}

export type VaultExitMethod = "cooperative" | "unilateral";

export interface VaultWithdrawalParams {
  fundingTxid: string;
  fundingVout: number;
  vaultAddress: string;
  method: VaultExitMethod;
  /** Bitcoin address that receives the withdrawn funds. */
  destination: string;
  /** Omit to withdraw the whole vault. */
  amountSats?: string;
}

export interface VaultWithdrawalResult {
  txid?: string;
}

export interface TachiExtension {
  connect?: (params: ConnectParams) => Promise<ConnectResult>;
  signLedgerTransfer?: (params: SignLedgerTransferParams) => Promise<SignedTachiTx>;
  signEvmTx?: (params: SignEvmTxParams) => Promise<SignEvmTxResult>;
  signPaymentRequest?: (params: SignPaymentRequestParams) => Promise<SignedTachiTx>;
  requestVaultDeposit?: (params: VaultDepositParams) => Promise<VaultDepositResult>;
  requestVaultWithdrawal?: (params: VaultWithdrawalParams) => Promise<VaultWithdrawalResult>;
}

export type ExtensionMethod = keyof TachiExtension;

export const EXTENSION_METHODS: ExtensionMethod[] = [
  "connect",
  "signLedgerTransfer",
  "signEvmTx",
  "signPaymentRequest",
  "requestVaultDeposit",
  "requestVaultWithdrawal",
];

export const EXTENSION_STORE_URL = "https://chromewebstore.google.com/detail/taurus-vault/jelaccmjgipfegedpbdlgmmhikjhmnlo";
export const TAURUS_VAULT_URL = "https://vault.tachibtc.com";

/** The injected provider, or null when the extension is absent (or during SSR). */
export function getTachiExtension(): TachiExtension | null {
  if (typeof window === "undefined") return null;
  const injected = (window as Window & { tachi?: unknown }).tachi;
  return injected && typeof injected === "object" ? (injected as TachiExtension) : null;
}

/**
 * Names the provider exposes: own keys plus prototype methods, since an
 * injected class instance keeps its methods on the prototype.
 */
export function extensionMembers(ext: object): string[] {
  const names = new Set(Object.keys(ext));
  for (let proto = Object.getPrototypeOf(ext); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) if (name !== "constructor") names.add(name);
  }
  return [...names].sort();
}

/** The named method bound to the provider, or a clear error saying what is missing. */
export function requireExtensionMethod<K extends ExtensionMethod>(name: K): NonNullable<TachiExtension[K]> {
  const ext = getTachiExtension();
  if (!ext) {
    throw new Error(
      `Taurus Vault extension not detected (window.tachi is undefined). Install it from ${EXTENSION_STORE_URL}, unlock it, then reload this page.`,
    );
  }
  const fn = ext[name];
  if (typeof fn !== "function") {
    throw new Error(`This Taurus Vault version does not expose window.tachi.${name}; update the extension.`);
  }
  return (fn as (...args: never[]) => unknown).bind(ext) as NonNullable<TachiExtension[K]>;
}
