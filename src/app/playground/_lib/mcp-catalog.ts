/**
 * Every tool the Tachi MCP server (@tachibtc/tachi-mcp-server) documents, with
 * the input schemas transcribed from its source (dist/tools.js). Used to render
 * the MCP section before a token is available, and to group/label the tools a
 * live server advertises. The live server's own `inputSchema` wins once
 * connected: this is only the offline copy.
 */

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  default?: unknown;
}

export type McpCategory =
  | "Network"
  | "Account & activity"
  | "Finality & proofs"
  | "Vaults & watchtower"
  | "SatVM / EVM"
  | "SatVM tokens"
  | "Payments"
  | "Contract calls & token transfers"
  | "Vault actions"
  | "Action tracking & signing"
  | "Payment requests"
  | "Scheduled payments";

export const MCP_CATEGORIES: McpCategory[] = [
  "Network",
  "Account & activity",
  "Finality & proofs",
  "Vaults & watchtower",
  "SatVM / EVM",
  "SatVM tokens",
  "Payments",
  "Contract calls & token transfers",
  "Vault actions",
  "Action tracking & signing",
  "Payment requests",
  "Scheduled payments",
];

export interface McpToolInfo {
  name: string;
  category: McpCategory;
  /** "write" tools need a token with the write scope and the owner's approval in Taurus Vault. */
  access: "read" | "write";
  description: string;
  /** When the server advertises the tool only under some condition. */
  availability?: string;
  inputSchema: JsonSchema;
}

// ── schema helpers (mirror the zod types the server uses) ────────────────────

const HEX64 = "^(0x)?[0-9a-fA-F]{64}$";
const EVM_ADDR = "^(0x)?[0-9a-fA-F]{40}$";
const EVM_ADDR_0X = "^0x[0-9a-fA-F]{40}$";
const ACTION_ID = "^[0-9a-f]{32}$";

const str = (description?: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "string", description, ...extra });
const int = (min?: number, max?: number, description?: string): JsonSchema => ({
  type: "integer",
  minimum: min,
  maximum: max,
  description,
});
const bool = (description?: string): JsonSchema => ({ type: "boolean", description });
const oneOf = (values: string[], description?: string): JsonSchema => ({ type: "string", enum: values, description });

function obj(props: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return { type: "object", properties: props, required, additionalProperties: false };
}

const account = str("One of the accounts from list_accounts (address or pubkey, as configured)", { minLength: 1 });
const txHash = str("Tachi tx hash (64-char hex)", { pattern: HEX64 });
const vaultId = str("Vault id (64-char hex)", { pattern: HEX64 });
const actionId = str("Action id (32 hex) from a prepare_* result", { pattern: ACTION_ID });
const requestId = str("Payment request id: the 64-hex hash of the tx that opened it", { pattern: "^[0-9a-fA-F]{64}$" });
const idempotencyKey = str("Unique per intended action, e.g. a UUID. Reuse it to retry safely", { minLength: 8, maxLength: 100 });
const memo = str("Shown to the approver; not stored on-chain", { maxLength: 200 });
const amountSat = int(1, undefined, "Integer satoshis");
const evmAddr = (description?: string) => str(description ?? "20-byte hex address", { pattern: EVM_ADDR });
const submitMode = oneOf(
  ["on_approval", "agent"],
  "on_approval (default): sent as soon as the owner approves. agent: held as authorized until you call the matching submit_* tool",
);
const TX_TYPES = [
  "transfer",
  "deposit",
  "withdraw",
  "lock",
  "unlock",
  "vault_open",
  "vault_state_advance",
  "vault_close",
  "vault_breach",
  "evm_deploy",
  "evm_call",
];
const txType = oneOf(TX_TYPES, "Tachi tx type");
const ACTION_STATUSES = ["pending_approval", "authorized", "submitted", "confirmed", "failed", "rejected", "cancelled", "expired"];

const EVM_ONLY = "Only when the SatVM (EVM) runtime is active on the node";
const WRITE_SCOPE = "Hosted mode, token with the write scope";
// The server registers these read-only tools together with the write tools.
const READ_WITH_WRITE_TOOLS = `${WRITE_SCOPE} (read-only, but only advertised alongside the write tools)`;

const historyProps = {
  account,
  before_height: int(0, undefined, "Cursor: pass next_before_height"),
  after_height: int(0, undefined, "Exclusive lower bound height"),
  page_size: int(1, 100),
};

const vaultDepositSchema = obj({ account, amount_sat: int(1000, undefined, "Integer satoshis (min 1000)"), idempotency_key: idempotencyKey, memo }, [
  "account",
  "amount_sat",
  "idempotency_key",
]);

const submitDescription = (what: string) =>
  `Broadcasts a ${what} the owner approved in agent submit mode. Before approval it sends nothing and returns requires_authorization with approval_url; after sending it returns the current status (safe to retry).`;
const vaultTrackDescription = (what: string) =>
  `Tracks a prepared ${what}: requires_authorization + approval_url while the owner has not approved in Taurus Vault, then the L1 txid and status.`;

export const MCP_TOOLS: McpToolInfo[] = [
  // ── read tools ──
  {
    name: "list_accounts",
    category: "Network",
    access: "read",
    description: "The Tachi accounts this token may read. Account-scoped tools reject any other account.",
    inputSchema: obj({}),
  },
  {
    name: "get_network_status",
    category: "Network",
    access: "read",
    description: "Node sync status, chain, latest block height/time and peer count (tachi_nodeInfo).",
    inputSchema: obj({}),
  },
  {
    name: "estimate_fees",
    category: "Network",
    access: "read",
    description: "Fee quote (min/avg/recommended sats) from the last 20 blocks, optionally for one tx type or an EVM gas amount.",
    inputSchema: obj({ type: txType, gas: int(0, 1_000_000, "EVM gas units, from simulate_execution gas_used") }),
  },
  {
    name: "list_runtimes",
    category: "Network",
    access: "read",
    description: "Execution runtimes and gated consensus rules on this chain, with activation heights and the EVM chain id.",
    inputSchema: obj({}),
  },
  {
    name: "get_balances",
    category: "Account & activity",
    access: "read",
    description: "available_sat / locked_sat / pending_out_sat / pending_in_sat for an account (tachi_balance).",
    inputSchema: obj({ account }, ["account"]),
  },
  {
    name: "list_positions",
    category: "Account & activity",
    access: "read",
    description: "VTXOs owned by the account (unspent unless include_spent).",
    inputSchema: obj({ account, include_spent: bool() }, ["account"]),
  },
  {
    name: "get_position",
    category: "Account & activity",
    access: "read",
    description: "One VTXO by id; it must be owned by an authorized account.",
    inputSchema: obj({ vtxo_id: str("VTXO id (64-char hex)", { pattern: HEX64 }) }, ["vtxo_id"]),
  },
  {
    name: "get_activity",
    category: "Account & activity",
    access: "read",
    description: "Transaction history for the account, newest first, cursor-paginated (next_before_height).",
    inputSchema: obj({ ...historyProps, type: txType }, ["account"]),
  },
  {
    name: "list_payments",
    category: "Account & activity",
    access: "read",
    description: "Transfer history (type=transfer) for the account, newest first, cursor-paginated.",
    inputSchema: obj(historyProps, ["account"]),
  },
  {
    name: "get_payment_status",
    category: "Finality & proofs",
    access: "read",
    description: "Finality stage of a Tachi tx: mempool → committed → epoch_closed → l1_anchored. Includes cross_check when a secondary node is set.",
    inputSchema: obj({ tx_hash: txHash }, ["tx_hash"]),
  },
  {
    name: "verify_inclusion",
    category: "Finality & proofs",
    access: "read",
    description: "Whether a tx is included, in which epoch, with the epoch root and any L1 settlement txid.",
    inputSchema: obj({ tx_hash: txHash }, ["tx_hash"]),
  },
  {
    name: "get_withdraw_status",
    category: "Finality & proofs",
    access: "read",
    description: "L1 payout record of a TxWithdraw: pending until paid on Bitcoin, then settled.",
    inputSchema: obj({ tx_hash: txHash }, ["tx_hash"]),
  },
  {
    name: "get_deposit_status",
    category: "Finality & proofs",
    access: "read",
    description: "Progress of a Bitcoin L1 deposit outpoint: l1_not_found, l1_mempool, confirming, claimable, claimed or vault_funding.",
    inputSchema: obj({ txid: str("Bitcoin txid (as explorers show it)", { pattern: HEX64 }), vout: int(0) }, ["txid", "vout"]),
  },
  {
    name: "get_latest_proof",
    category: "Finality & proofs",
    access: "read",
    description: "HAT commitment and optionally a RIP inclusion proof for a VTXO spent by tx_hash (RIP needs origin_epoch + final_epoch).",
    inputSchema: obj(
      {
        tx_hash: txHash,
        vtxo_id: str("Which input VTXO (default: first)", { pattern: HEX64 }),
        origin_epoch: int(0, undefined, "The tx's epoch, from get_payment_status"),
        final_epoch: int(0, undefined, "<= origin + chain limit"),
      },
      ["tx_hash"],
    ),
  },
  {
    name: "verify_proof",
    category: "Finality & proofs",
    access: "read",
    description: "Verifies a RIP proof (the rip object from get_latest_proof) against the node's epoch root.",
    inputSchema: obj({ rip: { type: "object", description: "The rip object, unmodified", additionalProperties: {} } }, ["rip"]),
  },
  {
    name: "list_vaults",
    category: "Vaults & watchtower",
    access: "read",
    description: "Vaults owned by the account.",
    inputSchema: obj({ account }, ["account"]),
  },
  {
    name: "get_vault",
    category: "Vaults & watchtower",
    access: "read",
    description: "One vault: state, address, funding outpoint (internal byte order), locked_sat.",
    inputSchema: obj({ account, vault_id: vaultId }, ["account", "vault_id"]),
  },
  {
    name: "get_vault_exit_options",
    category: "Vaults & watchtower",
    access: "read",
    availability: "Only when the server is configured with a daemon API key",
    description: "Cooperative and unilateral exit paths for a vault, checked against the L1 funding output now.",
    inputSchema: obj({ account, vault_id: vaultId }, ["account", "vault_id"]),
  },
  {
    name: "get_watchtower_status",
    category: "Vaults & watchtower",
    access: "read",
    description: "Watchtower mode, last scanned L1 height and receipt count.",
    inputSchema: obj({}),
  },
  {
    name: "get_dispute_status",
    category: "Vaults & watchtower",
    access: "read",
    description: "Breach receipts the watchtower recorded for one of the account's vaults.",
    inputSchema: obj({ account, vault_id: vaultId }, ["account", "vault_id"]),
  },
  {
    name: "simulate_execution",
    category: "SatVM / EVM",
    access: "read",
    availability: EVM_ONLY,
    description: "Runs an EVM call or deploy (omit to) against current state without submitting: status, gas_used, return_data, error.",
    inputSchema: obj(
      {
        from: evmAddr(),
        to: evmAddr("Contract address; omit for a deploy"),
        data: str("Calldata or init code (hex)", { pattern: "^(0x)?[0-9a-fA-F]*$" }),
        gas: int(1, 1_000_000),
      },
      ["data"],
    ),
  },
  {
    name: "read_contract_state",
    category: "SatVM / EVM",
    access: "read",
    availability: EVM_ONLY,
    description: "One storage slot of an EVM contract at the latest committed state.",
    inputSchema: obj({ address: evmAddr(), slot: str("Storage slot (hex, up to 32 bytes)", { pattern: "^(0x)?[0-9a-fA-F]{1,64}$" }) }, [
      "address",
      "slot",
    ]),
  },
  {
    name: "get_token_info",
    category: "SatVM tokens",
    access: "read",
    availability: EVM_ONLY,
    description: "Name, symbol, decimals and total supply of an ERC-20 on SatVM (name/symbol are deployer-set, unverified).",
    inputSchema: obj({ token: evmAddr() }, ["token"]),
  },
  {
    name: "get_token_balance",
    category: "SatVM tokens",
    access: "read",
    availability: EVM_ONLY,
    description: "ERC-20 balance of an EVM address: balance_raw (base units) and balance (decimal-adjusted).",
    inputSchema: obj({ token: evmAddr(), holder: evmAddr() }, ["token", "holder"]),
  },
  {
    name: "list_token_transfers",
    category: "SatVM tokens",
    access: "read",
    availability: EVM_ONLY,
    description: "ERC-20 Transfer events over at most 10,000 blocks, for a token and/or holder. If truncated, resume from scanned_to + 1.",
    inputSchema: obj({ token: evmAddr(), holder: evmAddr(), from_height: int(1), to_height: int(1, undefined, "Default: the tip") }, ["from_height"]),
  },
  {
    name: "list_token_holdings",
    category: "SatVM tokens",
    access: "read",
    availability: EVM_ONLY,
    description: "ERC-20s an address holds. The first call may return complete: false while it scans: call again.",
    inputSchema: obj({ holder: str("0x EVM address, or a Tachi address / x-only pubkey", { minLength: 1 }) }, ["holder"]),
  },

  // ── write tools (prepare → owner approves in Taurus Vault) ──
  {
    name: "prepare_payment",
    category: "Payments",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Prepares a sats payment. Sends nothing: returns approval_url for the owner to approve in Taurus Vault within 10 minutes.",
    inputSchema: obj(
      {
        account,
        to: str("Recipient Tachi address or x-only pubkey", { minLength: 1 }),
        amount_sat: amountSat,
        idempotency_key: idempotencyKey,
        memo,
        submit_mode: submitMode,
      },
      ["account", "to", "amount_sat", "idempotency_key"],
    ),
  },
  {
    name: "prepare_batch_payment",
    category: "Payments",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Prepares one transfer paying 2–50 recipients; the owner approves the whole batch at approval_url.",
    inputSchema: obj(
      {
        account,
        payments: {
          type: "array",
          minItems: 2,
          maxItems: 50,
          description: 'e.g. [{"to":"tb1p…","amount_sat":1000},{"to":"tb1p…","amount_sat":2000}]',
          items: obj({ to: str(undefined, { minLength: 1 }), amount_sat: amountSat }, ["to", "amount_sat"]),
        },
        idempotency_key: idempotencyKey,
        memo,
        submit_mode: submitMode,
      },
      ["account", "payments", "idempotency_key"],
    ),
  },
  {
    name: "submit_payment",
    category: "Payments",
    access: "write",
    availability: WRITE_SCOPE,
    description: submitDescription("payment (prepare_payment or pay_payment_request)"),
    inputSchema: obj({ action_id: actionId }, ["action_id"]),
  },
  {
    name: "submit_batch_payment",
    category: "Payments",
    access: "write",
    availability: WRITE_SCOPE,
    description: submitDescription("batch payment"),
    inputSchema: obj({ action_id: actionId }, ["action_id"]),
  },
  {
    name: "prepare_execution",
    category: "Contract calls & token transfers",
    access: "write",
    availability: `${WRITE_SCOPE}; ${EVM_ONLY.toLowerCase()}`,
    description: "Prepares a SatVM contract call (with to) or deploy (no to). Simulated first; a reverting call is refused.",
    inputSchema: obj(
      {
        account,
        type: oneOf(["call", "deploy"]),
        to: str("0x contract address (call only)", { pattern: EVM_ADDR_0X }),
        data: str("Calldata or init code (hex)", { pattern: "^(0x)?[0-9a-fA-F]*$" }),
        gas_limit: int(21_000, 1_000_000, "Default: simulated gas plus headroom"),
        idempotency_key: idempotencyKey,
        memo,
        submit_mode: submitMode,
      },
      ["account", "type", "data", "idempotency_key"],
    ),
  },
  {
    name: "prepare_token_transfer",
    category: "Contract calls & token transfers",
    access: "write",
    availability: `${WRITE_SCOPE}; ${EVM_ONLY.toLowerCase()}`,
    description: 'Prepares an ERC-20 transfer on SatVM: amount is a decimal in token units (e.g. "12.5"). Checks balance and simulates first.',
    inputSchema: obj(
      {
        account,
        token: str("0x token address", { pattern: EVM_ADDR_0X }),
        to: str("Tachi account or 0x EVM address", { minLength: 1 }),
        amount: str("Decimal amount in token units", { pattern: "^\\d+(\\.\\d+)?$" }),
        idempotency_key: idempotencyKey,
        memo,
        submit_mode: submitMode,
      },
      ["account", "token", "to", "amount", "idempotency_key"],
    ),
  },
  {
    name: "submit_execution",
    category: "Contract calls & token transfers",
    access: "write",
    availability: `${WRITE_SCOPE}; ${EVM_ONLY.toLowerCase()}`,
    description: submitDescription("contract call, deploy or token transfer"),
    inputSchema: obj({ action_id: actionId }, ["action_id"]),
  },
  {
    name: "prepare_vault_open",
    category: "Vault actions",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Opens a new vault: an L1 deposit from the owner's Taurus Vault wallet to their vault address.",
    inputSchema: vaultDepositSchema,
  },
  {
    name: "prepare_vault_deposit",
    category: "Vault actions",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Prepares depositing bitcoin from the owner's L1 wallet into their vault; the extension picks coins and signs.",
    inputSchema: vaultDepositSchema,
  },
  {
    name: "prepare_vault_exit",
    category: "Vault actions",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Prepares a cooperative (quorum co-signs) or unilateral (after the delay) withdrawal from a vault to a Bitcoin address.",
    inputSchema: obj(
      {
        account,
        vault_id: str("A registered vault (list_vaults)", { pattern: HEX64 }),
        deposit_action_id: str("Or: the confirmed prepare_vault_open/deposit action that created the vault", { pattern: ACTION_ID }),
        method: oneOf(["cooperative", "unilateral"]),
        destination: str("Bitcoin address that receives the withdrawal", { minLength: 14, maxLength: 90 }),
        amount_sat: int(1, undefined, "A suggestion; editable in the extension"),
        idempotency_key: idempotencyKey,
        memo,
      },
      ["account", "method", "destination", "idempotency_key"],
    ),
  },
  {
    name: "open_vault",
    category: "Vault actions",
    access: "write",
    availability: WRITE_SCOPE,
    description: vaultTrackDescription("vault open (prepare_vault_open)"),
    inputSchema: obj({ action_id: actionId }, ["action_id"]),
  },
  {
    name: "deposit_to_vault",
    category: "Vault actions",
    access: "write",
    availability: WRITE_SCOPE,
    description: vaultTrackDescription("vault deposit (prepare_vault_deposit)"),
    inputSchema: obj({ action_id: actionId }, ["action_id"]),
  },
  {
    name: "request_vault_exit",
    category: "Vault actions",
    access: "write",
    availability: WRITE_SCOPE,
    description: vaultTrackDescription("vault exit (prepare_vault_exit)"),
    inputSchema: obj({ action_id: actionId }, ["action_id"]),
  },
  {
    name: "get_action",
    category: "Action tracking & signing",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Status of a prepared action: pending_approval, authorized, submitted, confirmed, failed, rejected, cancelled or expired.",
    inputSchema: obj({ action_id: actionId }, ["action_id"]),
  },
  {
    name: "list_actions",
    category: "Action tracking & signing",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Your prepared actions, newest first, with approval_url; filter by status (e.g. pending_approval).",
    inputSchema: obj({ status: oneOf(ACTION_STATUSES) }),
  },
  {
    name: "cancel_action",
    category: "Action tracking & signing",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Cancels an action pending approval, or authorized but not yet submitted.",
    inputSchema: obj({ action_id: actionId }, ["action_id"]),
  },
  {
    name: "get_signing_session",
    category: "Action tracking & signing",
    access: "write",
    availability: WRITE_SCOPE,
    description: "What the owner signs for an action (amounts, recipients, fee cap), who signs, status, submit mode and expiry.",
    inputSchema: obj({ action_id: actionId }, ["action_id"]),
  },
  {
    name: "request_signature",
    category: "Action tracking & signing",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Returns the approval link and instructions to give the owner, for an action still pending approval.",
    inputSchema: obj({ action_id: actionId }, ["action_id"]),
  },
  {
    name: "create_payment_request",
    category: "Payment requests",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Prepares an on-chain request to be paid into one of your accounts; once approved, its tx_hash is the request_id.",
    inputSchema: obj(
      {
        account,
        amount_sat: amountSat,
        memo,
        expires_in_sec: int(60, 30 * 86_400, "Default 1 day"),
        idempotency_key: idempotencyKey,
      },
      ["account", "amount_sat", "idempotency_key"],
    ),
  },
  {
    name: "get_payment_request",
    category: "Payment requests",
    access: "read",
    availability: READ_WITH_WRITE_TOOLS,
    description: "An on-chain payment request: payee, amount, expiry height, memo (untrusted), status and the paying tx once paid.",
    inputSchema: obj({ request_id: requestId }, ["request_id"]),
  },
  {
    name: "list_payment_requests",
    category: "Payment requests",
    access: "read",
    availability: READ_WITH_WRITE_TOOLS,
    description: "On-chain payment requests one of your accounts opened, oldest first, with total.",
    inputSchema: obj({ account, limit: int(1, 500), offset: int(0) }, ["account"]),
  },
  {
    name: "pay_payment_request",
    category: "Payment requests",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Prepares paying an open request; payee and amount come from the chain's record, not the caller.",
    inputSchema: obj({ account, request_id: requestId, idempotency_key: idempotencyKey }, ["account", "request_id", "idempotency_key"]),
  },
  {
    name: "cancel_payment_request",
    category: "Payment requests",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Prepares cancelling an open request your account opened (payee only, fee only).",
    inputSchema: obj({ account, request_id: requestId, idempotency_key: idempotencyKey }, ["account", "request_id", "idempotency_key"]),
  },
  {
    name: "schedule_payment",
    category: "Scheduled payments",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Schedules a payment once (interval_sec 0) or repeating (>= 3600 s) up to runs times; each run still needs approval.",
    inputSchema: obj(
      {
        account,
        to: str("Recipient Tachi address or x-only pubkey", { minLength: 1 }),
        amount_sat: amountSat,
        memo,
        start_at: str("ISO 8601, default now", { maxLength: 40 }),
        interval_sec: int(0, 366 * 86_400, "0 = once; otherwise >= 3600"),
        runs: int(1, 366),
      },
      ["account", "to", "amount_sat"],
    ),
  },
  {
    name: "list_scheduled_payments",
    category: "Scheduled payments",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Your schedules with next_run_at, runs_done/runs_total, last_action_id and last_error.",
    inputSchema: obj({}),
  },
  {
    name: "cancel_scheduled_payment",
    category: "Scheduled payments",
    access: "write",
    availability: WRITE_SCOPE,
    description: "Stops a schedule; payments it already prepared are not affected (cancel those with cancel_action).",
    inputSchema: obj({ schedule_id: str("Schedule id (32 hex)", { pattern: ACTION_ID }) }, ["schedule_id"]),
  },
];

export const MCP_TOOLS_BY_NAME: ReadonlyMap<string, McpToolInfo> = new Map(MCP_TOOLS.map((t) => [t.name, t]));

/** Mirrors the server's guard (MAX_ARGS_BYTES in dist/guard.js). */
export const MCP_MAX_ARGS_BYTES = 16 * 1024;

/** Hosted MCP endpoints by playground network. */
export const HOSTED_MCP_URLS = {
  signet: "https://mcp-signet.tachibtc.com/mcp",
  regtest: "https://mcp-regtest.tachibtc.com/mcp",
} as const;

export type HostedMcpNetwork = keyof typeof HOSTED_MCP_URLS;
