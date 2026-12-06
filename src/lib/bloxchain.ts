/**
 * Bloxchain governed-account workflow for a USDC transfer, built only on the public
 * @bloxchain/sdk surface and the official CreateX catalog shipped in @bloxchain/contracts.
 *
 * Workflow (meta-transaction approval path):
 *   1. Propose   — PROPOSER calls GuardController.executeWithTimeLock(USDC.transfer)  [on-chain, PENDING]
 *   2. Hold      — the TxRecord sits PENDING on-chain with a releaseTime
 *   3. Approve   — REVIEWER signs an EIP-712 SIGN_META_APPROVE for that txId          [off-chain]
 *   4. Execute   — BROADCASTER submits approveTimeLockExecutionWithMetaTx             [on-chain]
 *   5. Settle    — the account calls USDC.transfer(recipient, amount)                 [same tx as 4]
 *   6. Cancel    — REVIEWER signs SIGN_META_CANCEL, BROADCASTER submits               [on-chain]
 *
 * Protocol limitation (by design, see EngineBlox._txApprovalWithMetaTx):
 *   the meta-tx approval path does NOT enforce releaseTime. The timelock only gates the
 *   direct approveTimeLockExecution path, which this page intentionally never grants.
 *
 * Plain relative imports only, so the same module runs in Next.js and in the Node fork test.
 */
import {
  BasicFactory,
  GuardController,
  RuntimeRBAC,
  MetaTransactionSigner,
  resolveOfficialNetwork,
  getOfficialBasicMint,
  getOfficialAddress,
  basicFactorySendGasLimit,
  roleConfigBatchExecutionParams,
  encodeCreateRole,
  encodeAddWallet,
  encodeAddFunctionToRole,
  guardConfigBatchExecutionParams,
  encodeAddTargetToWhitelist,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GUARD_CONTROLLER_OPERATION_TYPES,
  RUNTIME_RBAC_FUNCTION_SELECTORS,
  RUNTIME_RBAC_OPERATION_TYPES,
  RoleConfigActionType,
  GuardConfigActionType,
  TxAction,
  createBitmapFromActions,
  metaTxDeadlineFor,
  readInnerOutcomes,
  txIdFromReceipt,
  explainError,
  type MetaTransaction,
  type TxRecord,
  type RoleConfigAction,
  type GuardConfigAction,
  type InnerTxOutcome,
} from '@bloxchain/sdk';
import official from '@bloxchain/contracts/official-deployed-addresses.json' with { type: 'json' };
import {
  encodeAbiParameters,
  decodeAbiParameters,
  erc20Abi,
  keccak256,
  toBytes,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from 'viem';
import { baseSepolia } from 'viem/chains';

// ============ Network / addresses ============

export const CHAIN: Chain = baseSepolia;
export const EXPLORER = 'https://sepolia.basescan.org';
/** Circle test USDC on Base Sepolia (6 decimals). */
export const USDC: Address = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
export const USDC_DECIMALS = 6;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const OFFICIAL = official as any;

export function officialNetwork(chainId: number = CHAIN.id) {
  return resolveOfficialNetwork(OFFICIAL, chainId);
}

export function officialAddresses(chainId: number = CHAIN.id) {
  const net = officialNetwork(chainId);
  const mint = getOfficialBasicMint(net);
  return {
    network: net,
    factory: mint.factory as Address,
    runtimeRBACDefinitions: getOfficialAddress(net, 'RuntimeRBACDefinitions') as Address,
    guardControllerDefinitions: getOfficialAddress(net, 'GuardControllerDefinitions') as Address,
    catalogId: OFFICIAL.catalog.id as string,
    catalogUpdated: OFFICIAL.updated as string,
  };
}

// ============ Timelock bounds (BasicAccount.sol) ============

/** BasicAccount.MIN_TIME_LOCK_PERIOD — 1 day. A 60 s timelock is rejected on-chain by the official account. */
export const MIN_TIMELOCK_SEC = 86_400n;
/** Page cap requested by the spec (protocol max is 90 days). */
export const MAX_TIMELOCK_SEC = 7n * 86_400n;

// ============ Roles / selectors ============

export const ERC20_TRANSFER_SELECTOR: Hex = '0xa9059cbb';
/** Operation type registered for ERC20_TRANSFER in GuardControllerDefinitions. */
export const ERC20_TRANSFER_OPERATION: Hex = keccak256(toBytes('ERC20_TRANSFER'));
export const PROPOSER_ROLE_NAME = 'USDC_TRANSFER_PROPOSER';
export const REVIEWER_ROLE_NAME = 'USDC_TRANSFER_REVIEWER';
export const PROPOSER_ROLE: Hex = keccak256(toBytes(PROPOSER_ROLE_NAME));
export const REVIEWER_ROLE: Hex = keccak256(toBytes(REVIEWER_ROLE_NAME));
export const OWNER_ROLE: Hex = keccak256(toBytes('OWNER_ROLE'));
export const BROADCASTER_ROLE: Hex = keccak256(toBytes('BROADCASTER_ROLE'));
export const RECOVERY_ROLE: Hex = keccak256(toBytes('RECOVERY_ROLE'));
/** Gas forwarded to USDC.transfer inside the account (0 would forward everything). */
export const TRANSFER_INNER_GAS = 120_000n;
/** Explicit gas used when deliberately broadcasting a call we expect to revert. */
export const FORCED_REVERT_GAS = 1_500_000n;

const bm = (...a: TxAction[]) => createBitmapFromActions(a);

// ============ Clients ============

export interface Clients {
  publicClient: PublicClient;
  walletClient?: WalletClient;
}

function sender(wc: WalletClient | undefined): Address {
  const a = wc?.account?.address;
  if (!a) throw new Error('Connect a wallet first');
  return a;
}

export function guard(c: Clients, account: Address, readAs?: Address) {
  return new GuardController(c.publicClient, c.walletClient, account, CHAIN, readAs);
}
export function rbac(c: Clients, account: Address, readAs?: Address) {
  return new RuntimeRBAC(c.publicClient, c.walletClient, account, CHAIN, readAs);
}

// ============ Results ============

export interface ActionResult {
  hash: Hex;
  receipt: TransactionReceipt;
  /** Receipt status: 'success' | 'reverted'. A mined tx is not proof the inner call succeeded. */
  status: 'success' | 'reverted';
  /** EngineBlox TxRecord outcomes read from the receipt logs (COMPLETED / FAILED / PENDING / CANCELLED). */
  inner: InnerTxOutcome[];
  txId?: bigint;
}

async function finish(c: Clients, hash: Hex, account?: Address): Promise<ActionResult> {
  const receipt = await c.publicClient.waitForTransactionReceipt({ hash });
  let inner: InnerTxOutcome[] = [];
  let txId: bigint | undefined;
  try {
    inner = readInnerOutcomes(receipt, account ? { address: account } : undefined);
    txId = txIdFromReceipt(receipt, account ? { address: account } : undefined);
  } catch {
    /* reverted receipts carry no engine logs */
  }
  return { hash, receipt, status: receipt.status, inner, txId };
}

/** Human-readable revert reason using the SDK's decoder (custom errors from all Bloxchain ABIs). */
export function describeError(e: unknown): string {
  try {
    const x = explainError(e);
    const args = Object.entries(x.args ?? {})
      .map(([k, v]) => `${k}=${typeof v === 'bigint' ? v.toString() : String(v)}`)
      .join(', ');
    if (x.errorName) return `${x.errorName}${args ? `(${args})` : ''} — ${x.message}`;
    return x.message;
  } catch {
    return e instanceof Error ? e.message : String(e);
  }
}

// ============ 0. Deploy an official BasicAccount clone ============

export async function deployAccount(
  c: Clients,
  p: { broadcaster: Address; recovery: Address; timeLockPeriodSec: bigint },
): Promise<ActionResult & { account: Address }> {
  const owner = sender(c.walletClient);
  if (p.timeLockPeriodSec < MIN_TIMELOCK_SEC || p.timeLockPeriodSec > MAX_TIMELOCK_SEC) {
    throw new Error(`Timelock must be ${MIN_TIMELOCK_SEC}–${MAX_TIMELOCK_SEC} s (official BasicAccount minimum is 1 day)`);
  }
  const { network, factory } = officialAddresses();
  const f = new BasicFactory(c.publicClient, c.walletClient, factory, CHAIN, basicFactorySendGasLimit(network));
  const res = await f.cloneBlox(
    { initialOwner: owner, broadcaster: p.broadcaster, recovery: p.recovery, timeLockPeriodSec: p.timeLockPeriodSec },
    { from: owner },
  );
  const r = await finish(c, res.hash);
  const account = f.cloneAddressFromReceipt(r.receipt);
  if (r.status !== 'success' || !account) throw new Error(`Clone failed (tx ${res.hash})`);
  return { ...r, account };
}

// ============ 1. RBAC batch: proposer / reviewer roles + broadcaster grant on transfer ============

export function buildRoleConfigActions(c: Clients, proposer: Address, reviewer: Address): RoleConfigAction[] {
  const pc = c.publicClient;
  const d = officialAddresses().runtimeRBACDefinitions;
  const add = (role: Hex, selector: Hex, actions: TxAction[]): RoleConfigAction => ({
    actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
    data: encodeAddFunctionToRole(pc, d, role, {
      functionSelector: selector,
      grantedActionsBitmap: bm(...actions),
      handlerForSelectors: [selector],
    }),
  });
  return [
    // PROPOSER: may only REQUEST a time-locked USDC.transfer
    { actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(pc, d, PROPOSER_ROLE_NAME, 3n) },
    { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(pc, d, PROPOSER_ROLE, proposer) },
    add(PROPOSER_ROLE, GC.EXECUTE_WITH_TIMELOCK_SELECTOR, [TxAction.EXECUTE_TIME_DELAY_REQUEST]),
    add(PROPOSER_ROLE, ERC20_TRANSFER_SELECTOR, [TxAction.EXECUTE_TIME_DELAY_REQUEST]),
    // REVIEWER: may only SIGN approve / cancel for USDC.transfer (cannot submit anything)
    { actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(pc, d, REVIEWER_ROLE_NAME, 3n) },
    { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(pc, d, REVIEWER_ROLE, reviewer) },
    add(REVIEWER_ROLE, GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR, [TxAction.SIGN_META_APPROVE]),
    add(REVIEWER_ROLE, GC.CANCEL_TIMELOCK_EXECUTION_META_SELECTOR, [TxAction.SIGN_META_CANCEL]),
    add(REVIEWER_ROLE, ERC20_TRANSFER_SELECTOR, [TxAction.SIGN_META_APPROVE, TxAction.SIGN_META_CANCEL]),
    // BROADCASTER (system role; already holds EXECUTE_META_APPROVE/CANCEL on the handlers):
    // may only SUBMIT reviewer-signed approvals / cancellations for USDC.transfer
    add(BROADCASTER_ROLE, ERC20_TRANSFER_SELECTOR, [TxAction.EXECUTE_META_APPROVE, TxAction.EXECUTE_META_CANCEL]),
  ];
}

async function signNewMetaTx(
  c: Clients,
  account: Address,
  handlerSelector: Hex,
  operationType: Hex,
  executionSelector: Hex,
  executionParams: Hex,
): Promise<MetaTransaction> {
  const signer = sender(c.walletClient);
  const g = guard(c, account, signer);
  const deadline = await metaTxDeadlineFor(c.publicClient, 3600);
  const params = await g.createMetaTxParams(
    account,
    handlerSelector,
    TxAction.SIGN_META_REQUEST_AND_APPROVE,
    deadline,
    0n,
    signer,
  );
  const s = new MetaTransactionSigner(c.publicClient, c.walletClient, account, CHAIN);
  const unsigned = await s.createUnsignedMetaTransactionForNew(
    { requester: signer, target: account, value: 0n, gasLimit: 0n, operationType, executionSelector, executionParams },
    params,
  );
  return s.signMetaTransactionWithWallet(unsigned);
}

/** OWNER signs (off-chain) the RBAC batch. */
export async function signRoleConfig(c: Clients, account: Address, proposer: Address, reviewer: Address) {
  const actions = buildRoleConfigActions(c, proposer, reviewer);
  const execParams = roleConfigBatchExecutionParams(c.publicClient, officialAddresses().runtimeRBACDefinitions, actions);
  return signNewMetaTx(
    c,
    account,
    RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_META_SELECTOR,
    RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH,
    RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    execParams,
  );
}

/** BROADCASTER submits the owner-signed RBAC batch. */
export async function submitRoleConfig(c: Clients, account: Address, metaTx: MetaTransaction) {
  const res = await rbac(c, account).roleConfigBatchRequestAndApprove(metaTx, { from: sender(c.walletClient) });
  return finish(c, res.hash, account);
}

// ============ 2. Guard batch: whitelist USDC as the only transfer target ============

export async function signGuardConfig(c: Clients, account: Address) {
  const d = officialAddresses().guardControllerDefinitions;
  const actions: GuardConfigAction[] = [
    {
      actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
      data: encodeAddTargetToWhitelist(c.publicClient, d, ERC20_TRANSFER_SELECTOR, USDC),
    },
  ];
  const execParams = guardConfigBatchExecutionParams(c.publicClient, d, actions);
  return signNewMetaTx(
    c,
    account,
    GC.GUARD_CONFIG_BATCH_META_SELECTOR,
    GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_CONFIG_BATCH,
    GC.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
    execParams,
  );
}

export async function submitGuardConfig(c: Clients, account: Address, metaTx: MetaTransaction) {
  const res = await guard(c, account).guardConfigBatchRequestAndApprove(metaTx, { from: sender(c.walletClient) });
  return finish(c, res.hash, account);
}

// ============ 3. Propose (request) a time-locked USDC transfer ============

export function encodeTransfer(recipient: Address, amount: bigint): Hex {
  return encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [recipient, amount]);
}
export function decodeTransfer(params: Hex): { recipient: Address; amount: bigint } | null {
  try {
    const [recipient, amount] = decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], params);
    return { recipient, amount };
  } catch {
    return null;
  }
}

export async function proposeTransfer(c: Clients, account: Address, recipient: Address, amount: bigint) {
  const res = await guard(c, account).executeWithTimeLock(
    USDC,
    0n,
    ERC20_TRANSFER_SELECTOR,
    encodeTransfer(recipient, amount),
    TRANSFER_INNER_GAS,
    ERC20_TRANSFER_OPERATION,
    { from: sender(c.walletClient) },
  );
  return finish(c, res.hash, account);
}

// ============ 4. Reviewer signs approval / cancellation (off-chain EIP-712) ============

export async function signExisting(c: Clients, account: Address, txId: bigint, kind: 'approve' | 'cancel') {
  const signer = sender(c.walletClient);
  const g = guard(c, account, signer);
  const deadline = await metaTxDeadlineFor(c.publicClient, 3600);
  const params = await g.createMetaTxParams(
    account,
    kind === 'approve' ? GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR : GC.CANCEL_TIMELOCK_EXECUTION_META_SELECTOR,
    kind === 'approve' ? TxAction.SIGN_META_APPROVE : TxAction.SIGN_META_CANCEL,
    deadline,
    0n,
    signer,
  );
  const s = new MetaTransactionSigner(c.publicClient, c.walletClient, account, CHAIN);
  const unsigned = await s.createUnsignedMetaTransactionForExisting(txId, params);
  return s.signMetaTransactionWithWallet(unsigned);
}

/**
 * Security test helper: an approval meta-tx that names the reviewer as signer but carries no
 * reviewer signature (65 junk bytes). Built from the contract's own unsigned-tx generator.
 */
export async function forgeApproval(c: Clients, account: Address, txId: bigint, claimedSigner: Address) {
  const g = guard(c, account, claimedSigner);
  const deadline = await metaTxDeadlineFor(c.publicClient, 3600);
  const params = await g.createMetaTxParams(
    account,
    GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR,
    TxAction.SIGN_META_APPROVE,
    deadline,
    0n,
    claimedSigner,
  );
  const unsigned = await new MetaTransactionSigner(c.publicClient, undefined, account, CHAIN).createUnsignedMetaTransactionForExisting(txId, params);
  return { ...unsigned, signature: `0x${'11'.repeat(65)}` as Hex };
}

// ============ 5. Broadcaster submits (execute + settle, or cancel) ============

/**
 * Submit a signed approval/cancel. With `forceOnChain`, pre-flight simulation is skipped and an
 * explicit gas limit is set, so a call the contract will reject is still mined and the revert is
 * visible on the explorer. The simulated revert reason is captured first for display.
 */
export async function submitMeta(
  c: Clients,
  account: Address,
  metaTx: MetaTransaction,
  kind: 'approve' | 'cancel',
  forceOnChain = false,
): Promise<ActionResult & { simulatedRevert?: string }> {
  const from = sender(c.walletClient);
  const g = guard(c, account);
  let simulatedRevert: string | undefined;
  if (forceOnChain) {
    simulatedRevert = await simulateMeta(c, account, metaTx, kind, from);
  }
  const opts = forceOnChain
    ? { from, simulationMode: 'skip' as const, gas: FORCED_REVERT_GAS }
    : { from };
  const res =
    kind === 'approve'
      ? await g.approveTimeLockExecutionWithMetaTx(metaTx, opts)
      : await g.cancelTimeLockExecutionWithMetaTx(metaTx, opts);
  return { ...(await finish(c, res.hash, account)), simulatedRevert };
}

/** eth_call the submission as `from`; returns the decoded revert, or undefined if it would succeed. */
export async function simulateMeta(
  c: Clients,
  account: Address,
  metaTx: MetaTransaction,
  kind: 'approve' | 'cancel',
  from: Address,
): Promise<string | undefined> {
  const { basicAccountAbi } = await import('@bloxchain/sdk/abi');
  try {
    await c.publicClient.simulateContract({
      address: account,
      abi: basicAccountAbi,
      functionName: kind === 'approve' ? 'approveTimeLockExecutionWithMetaTx' : 'cancelTimeLockExecutionWithMetaTx',
      args: [metaTx],
      account: from,
    } as never);
    return undefined;
  } catch (e) {
    return describeError(e);
  }
}

// ============ Reads ============

export async function readTx(c: Clients, account: Address, txId: bigint, readAs: Address): Promise<TxRecord> {
  return guard(c, account, readAs).getTransaction(txId);
}

export async function readPending(c: Clients, account: Address, readAs: Address): Promise<bigint[]> {
  return guard(c, account, readAs).getPendingTransactions();
}

export async function readHistory(c: Clients, account: Address, readAs: Address): Promise<TxRecord[]> {
  const g = guard(c, account, readAs);
  // txCounter is not exposed directly; walk ids until UNDEFINED (status 0) or a read error.
  const out: TxRecord[] = [];
  for (let id = 1n; id < 200n; id++) {
    try {
      const r = await g.getTransaction(id);
      if (!r || Number(r.status) === 0) break;
      out.push(r);
    } catch {
      break;
    }
  }
  return out;
}

export async function usdcBalance(c: Clients, who: Address): Promise<bigint> {
  return c.publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [who] });
}

export interface AccountSetup {
  owner: Address;
  broadcasters: Address[];
  recovery: Address;
  timeLockPeriodSec: bigint;
  protocolVersion: string;
  proposers: Address[];
  reviewers: Address[];
  transferWhitelist: Address[];
  rolesConfigured: boolean;
  usdcWhitelisted: boolean;
}

export async function readSetup(c: Clients, account: Address): Promise<AccountSetup> {
  const g0 = guard(c, account);
  const owner = await g0.owner();
  const g = guard(c, account, owner);
  const [broadcasters, recovery, timeLockPeriodSec, protocolVersion] = await Promise.all([
    g.getBroadcasters(),
    g.getRecovery(),
    g.getTimeLockPeriodSec(),
    g.protocolVersion(),
  ]);
  const wallets = async (role: Hex) => {
    try {
      return await g.getAuthorizedWallets(role);
    } catch {
      return [] as Address[];
    }
  };
  const [proposers, reviewers] = await Promise.all([wallets(PROPOSER_ROLE), wallets(REVIEWER_ROLE)]);
  let transferWhitelist: Address[] = [];
  try {
    transferWhitelist = await g.getFunctionWhitelistTargets(ERC20_TRANSFER_SELECTOR);
  } catch {
    /* empty */
  }
  return {
    owner,
    broadcasters,
    recovery,
    timeLockPeriodSec,
    protocolVersion,
    proposers,
    reviewers,
    transferWhitelist,
    rolesConfigured: proposers.length > 0 && reviewers.length > 0,
    usdcWhitelisted: transferWhitelist.some((a) => a.toLowerCase() === USDC.toLowerCase()),
  };
}

// ============ (De)serialization for signed meta-txs kept in the browser between wallet switches ============

export function serialize(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? { __bigint: v.toString() } : v));
}
export function deserialize<T>(s: string): T {
  return JSON.parse(s, (_k, v) => (v && typeof v === 'object' && '__bigint' in v ? BigInt(v.__bigint) : v)) as T;
}

export const txUrl = (h: string) => `${EXPLORER}/tx/${h}`;
export const addrUrl = (a: string) => `${EXPLORER}/address/${a}`;
