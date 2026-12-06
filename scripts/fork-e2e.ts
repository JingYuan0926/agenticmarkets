/**
 * End-to-end check of src/lib/bloxchain.ts against a local anvil fork of Base Sepolia.
 * Uses the real official BasicFactory / BasicAccount and real Circle USDC bytecode from the fork.
 *
 *   anvil --fork-url https://sepolia.base.org --port 8546
 *   node scripts/fork-e2e.ts
 *
 * Anvil's well-known dev keys only; nothing here touches the live network.
 */
import { createPublicClient, createWalletClient, http, erc20Abi, parseUnits, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import * as B from '../src/lib/bloxchain.ts';

const RPC = process.env.FORK_RPC ?? 'http://127.0.0.1:8546';
const KEYS: Hex[] = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
  '0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e',
];
const accts = KEYS.map((k) => privateKeyToAccount(k));
const [owner, broadcaster, recovery, proposer, reviewer, recipient, outsider] = accts;

const publicClient = createPublicClient({ chain: B.CHAIN, transport: http(RPC) });
const as = (i: number): B.Clients => ({
  publicClient: publicClient as never,
  walletClient: createWalletClient({ account: accts[i], chain: B.CHAIN, transport: http(RPC) }) as never,
});
const OWNER = as(0), BROAD = as(1), PROP = as(3), REV = as(4), OUT = as(6);

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
  cond ? pass++ : fail++;
};
const innerOf = (r: B.ActionResult) => r.inner.map((o) => `#${o.txId}:${o.statusName}`).join(',');

async function expectReject(name: string, fn: () => Promise<B.ActionResult & { simulatedRevert?: string }>) {
  try {
    const r = await fn();
    ok(name, r.status === 'reverted', `mined ${r.status}, tx ${r.hash.slice(0, 10)}…, reason: ${r.simulatedRevert}`);
  } catch (e) {
    ok(name, false, `threw before mining: ${B.describeError(e)}`);
  }
}

async function main() {
  console.log('chain', await publicClient.getChainId(), 'official', B.officialAddresses().catalogId);

  // ---- 60 s timelock is rejected by the official account (client guard mirrors on-chain bound) ----
  try {
    await B.deployAccount(OWNER, { broadcaster: broadcaster.address, recovery: recovery.address, timeLockPeriodSec: 60n });
    ok('60s timelock rejected', false);
  } catch (e) {
    ok('60s timelock rejected (client guard)', true, (e as Error).message);
  }

  // ---- deploy ----
  const dep = await B.deployAccount(OWNER, {
    broadcaster: broadcaster.address,
    recovery: recovery.address,
    timeLockPeriodSec: B.MIN_TIMELOCK_SEC,
  });
  const account = dep.account;
  ok('deploy BasicAccount via official BasicFactory', dep.status === 'success', `${account} gasUsed=${dep.receipt.gasUsed}`);

  let setup = await B.readSetup(OWNER, account);
  console.log('setup before config', { ...setup, timeLockPeriodSec: setup.timeLockPeriodSec.toString() });

  // ---- RBAC batch: owner signs, broadcaster submits ----
  const rbacSigned = await B.signRoleConfig(OWNER, account, proposer.address, reviewer.address);
  const rbacSubmitted = await B.submitRoleConfig(BROAD, account, B.deserialize(B.serialize(rbacSigned)));
  ok('RBAC batch submitted', rbacSubmitted.status === 'success' && rbacSubmitted.inner.some((o) => o.statusName === 'COMPLETED'), innerOf(rbacSubmitted));

  // ---- Guard batch ----
  const gSigned = await B.signGuardConfig(OWNER, account);
  const gSubmitted = await B.submitGuardConfig(BROAD, account, gSigned);
  ok('Guard batch (whitelist USDC) submitted', gSubmitted.status === 'success' && gSubmitted.inner.some((o) => o.statusName === 'COMPLETED'), innerOf(gSubmitted));

  setup = await B.readSetup(OWNER, account);
  ok('roles configured', setup.rolesConfigured, `proposers=${setup.proposers} reviewers=${setup.reviewers}`);
  ok('USDC whitelisted for transfer', setup.usdcWhitelisted, setup.transferWhitelist.join(','));

  // ---- fund the fork owner with USDC, then the account ----
  await publicClient.request({
    method: 'anvil_dealERC20' as never,
    params: [owner.address, B.USDC, `0x${parseUnits('100', 6).toString(16)}`] as never,
  });
  const ownerWallet = createWalletClient({ account: owner, chain: B.CHAIN, transport: http(RPC) });
  const fund = await ownerWallet.writeContract({ address: B.USDC, abi: erc20Abi, functionName: 'transfer', args: [account, parseUnits('5', 6)] });
  await publicClient.waitForTransactionReceipt({ hash: fund });
  ok('account funded', (await B.usdcBalance(OWNER, account)) === parseUnits('5', 6));

  const amount = parseUnits('1', 6);
  const before = await B.usdcBalance(OWNER, recipient.address);

  // ---- Unauthorized proposer: outsider cannot request (simulation refuses) ----
  try {
    await B.proposeTransfer(OUT, account, recipient.address, amount);
    ok('unauthorized proposer rejected', false);
  } catch (e) {
    ok('unauthorized proposer rejected', true, B.describeError(e));
  }

  // ---- Propose ----
  const prop = await B.proposeTransfer(PROP, account, recipient.address, amount);
  const txId = prop.txId!;
  const rec = await B.readTx(OWNER, account, txId, owner.address);
  ok('propose → PENDING', Number(rec.status) === 1, `txId=${txId} releaseTime=${rec.releaseTime} inner=${innerOf(prop)}`);

  // ---- Approve with unauthorized signer (proposer signs) → broadcaster submit rejected ----
  try {
    const bad = await B.signExisting(PROP, account, txId, 'approve');
    await expectReject('approve signed by unauthorized wallet → rejected on-chain', () => B.submitMeta(BROAD, account, bad, 'approve', true));
  } catch (e) {
    ok('approve signed by unauthorized wallet → rejected (at signing/param stage)', true, B.describeError(e));
  }

  // ---- Execute without approval: broadcaster submits reviewer-shaped meta-tx with a bogus signature ----
  {
    const g = B.guard(REV, account, reviewer.address);
    const { MetaTransactionSigner, TxAction, GUARD_CONTROLLER_FUNCTION_SELECTORS, metaTxDeadlineFor } = await import('@bloxchain/sdk');
    const params = await g.createMetaTxParams(account, GUARD_CONTROLLER_FUNCTION_SELECTORS.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR, TxAction.SIGN_META_APPROVE, await metaTxDeadlineFor(publicClient as never, 3600), 0n, reviewer.address);
    const unsigned = await new MetaTransactionSigner(publicClient as never, undefined, account, B.CHAIN).createUnsignedMetaTransactionForExisting(txId, params);
    const forged = { ...unsigned, signature: `0x${'11'.repeat(65)}` as Hex };
    await expectReject('execute without reviewer approval (forged sig) → rejected on-chain', () => B.submitMeta(BROAD, account, forged, 'approve', true));
  }

  // ---- Reviewer signs real approval ----
  const approval = await B.signExisting(REV, account, txId, 'approve');
  ok('reviewer signed approval (off-chain)', approval.signature.length === 132);

  // ---- Unauthorized executor (proposer submits) ----
  await expectReject('execute by unauthorized wallet → rejected on-chain', () => B.submitMeta(PROP, account, approval, 'approve', true));
  await expectReject('execute by outsider (no role) → rejected on-chain', () => B.submitMeta(OUT, account, approval, 'approve', true));

  // ---- Authorized execute ----
  const exec = await B.submitMeta(BROAD, account, approval, 'approve');
  const after = await B.usdcBalance(OWNER, recipient.address);
  ok('broadcaster executes → COMPLETED and USDC settled', exec.inner.some((o) => o.statusName === 'COMPLETED') && after - before === amount, `${innerOf(exec)} recipient +${after - before}`);

  // ---- Double execute ----
  await expectReject('execute same tx twice → rejected on-chain', () => B.submitMeta(BROAD, account, approval, 'approve', true));

  // ---- Cancel flow ----
  const prop2 = await B.proposeTransfer(PROP, account, recipient.address, amount);
  const txId2 = prop2.txId!;
  const preApproval = await B.signExisting(REV, account, txId2, 'approve');
  const cancelSig = await B.signExisting(REV, account, txId2, 'cancel');
  const cancel = await B.submitMeta(BROAD, account, cancelSig, 'cancel');
  const rec2 = await B.readTx(OWNER, account, txId2, owner.address);
  ok('reviewer-signed cancel submitted → CANCELLED', Number(rec2.status) === 4, innerOf(cancel));
  await expectReject('execute cancelled tx → rejected on-chain', () => B.submitMeta(BROAD, account, preApproval, 'approve', true));

  // ---- Insufficient funds: the engine marks FAILED but the outer tx is mined ----
  const prop3 = await B.proposeTransfer(PROP, account, recipient.address, parseUnits('10000', 6));
  const ap3 = await B.signExisting(REV, account, prop3.txId!, 'approve');
  const ex3 = await B.submitMeta(BROAD, account, ap3, 'approve');
  ok('10,000 USDC with 4 USDC balance → inner FAILED (outer mined)', ex3.status === 'success' && ex3.inner.some((o) => o.statusName === 'FAILED'), innerOf(ex3));

  const hist = await B.readHistory(OWNER, account, owner.address);
  console.log('history', hist.map((h) => `#${h.txId}:${h.status}`).join(' '));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error('FATAL', B.describeError(e));
  console.error(e);
  process.exit(1);
});
