'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPublicClient, formatEther, formatUnits, http, isAddress, parseUnits, type Address, type WalletClient } from 'viem';
import { baseSepolia } from 'viem/chains';
import { useConnection, useWalletClient } from 'wagmi';
import type { MetaTransaction, TxRecord } from '@bloxchain/sdk';
import * as B from '@/lib/bloxchain';
import { RPC_URL } from '@/app/providers';
import { ConnectWallet } from './ConnectWallet';

// ---------------------------------------------------------------- types / persistence

type Verdict = 'PASS' | 'FAIL' | 'INFO';
interface TestResult {
  verdict: Verdict;
  detail: string;
  hash?: string;
  at: number;
}
interface LogEntry {
  at: number;
  label: string;
  actor?: string;
  hash?: string;
  status?: string;
  inner?: string;
  error?: string;
  revert?: string;
}
interface AccountState {
  rbac?: MetaTransaction;
  guard?: MetaTransaction;
  approvals: Record<string, MetaTransaction>;
  cancels: Record<string, MetaTransaction>;
  badApprovals: Record<string, MetaTransaction>;
  tests: Record<string, TestResult>;
}
const EMPTY_STATE: AccountState = { approvals: {}, cancels: {}, badApprovals: {}, tests: {} };

function usePersisted<T>(key: string, init: T) {
  const [value, setValue] = useState<T>(init);
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    let v = init;
    try {
      const s = localStorage.getItem(key);
      if (s) v = B.deserialize<T>(s);
    } catch {
      /* storage unavailable */
    }
    setValue(v);
    setLoaded(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    if (loaded !== key) return;
    try {
      localStorage.setItem(key, B.serialize(value));
    } catch {
      /* storage unavailable */
    }
  }, [key, value, loaded]);
  return [value, setValue] as const;
}

// ---------------------------------------------------------------- small UI bits

const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');
const usdc = (v?: bigint) => (v === undefined ? '—' : `${formatUnits(v, B.USDC_DECIMALS)} USDC`);
const STATUS = ['UNDEFINED', 'PENDING', 'EXECUTING', 'PROCESSING_PAYMENT', 'CANCELLED', 'COMPLETED', 'FAILED'];
const statusName = (s: number | bigint) => STATUS[Number(s)] ?? String(s);
const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function Section({ n, title, children, right }: { n: string; title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="card">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">
          <span className="mr-2 text-[var(--muted)]">{n}</span>
          {title}
        </h2>
        {right}
      </div>
      {children}
    </section>
  );
}

function Field({ label, value, onChange, placeholder, mono = true }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean }) {
  const bad = mono && value !== '' && placeholder?.startsWith('0x') && !isAddress(value);
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-[var(--muted)]">{label}</span>
      <input
        className={`input ${mono ? 'font-mono' : ''} ${bad ? 'border-red-500' : ''}`}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value.trim())}
      />
    </label>
  );
}

function Tx({ hash }: { hash?: string }) {
  if (!hash) return null;
  return (
    <a className="link font-mono" href={B.txUrl(hash)} target="_blank" rel="noreferrer">
      {short(hash)} ↗
    </a>
  );
}

function Addr({ a }: { a?: string }) {
  if (!a) return <span>—</span>;
  return (
    <a className="link font-mono" href={B.addrUrl(a)} target="_blank" rel="noreferrer" title={a}>
      {short(a)}
    </a>
  );
}

function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'ok' | 'bad' | 'warn' | 'info' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

const verdictTone = (v?: Verdict) => (v === 'PASS' ? 'ok' : v === 'FAIL' ? 'bad' : 'info');

// ---------------------------------------------------------------- page

export function BloxchainTest() {
  const { address, chainId, isConnected } = useConnection();
  const { data: wagmiWallet } = useWalletClient();
  const publicClient = useMemo(() => createPublicClient({ chain: baseSepolia, transport: http(RPC_URL) }), []);
  const onBase = isConnected && chainId === baseSepolia.id;
  const clients: B.Clients = useMemo(
    () => ({ publicClient: publicClient as never, walletClient: (onBase ? wagmiWallet : undefined) as WalletClient | undefined }),
    [publicClient, wagmiWallet, onBase],
  );
  const off = useMemo(() => B.officialAddresses(), []);

  const [form, setForm] = usePersisted('blox:form', {
    broadcaster: '',
    recovery: '',
    proposer: '',
    reviewer: '',
    timelock: B.MIN_TIMELOCK_SEC.toString(),
    recipient: '',
    amount: '1',
    fund: '1',
    load: '',
  });
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const [account, setAccount] = usePersisted<string>('blox:account', '');
  const [st, setSt] = usePersisted<AccountState>(`blox:acct:${account.toLowerCase()}`, EMPTY_STATE);
  const [log, setLog] = usePersisted<LogEntry[]>('blox:log', []);

  const [setup, setSetup] = useState<B.AccountSetup | null>(null);
  const [txs, setTxs] = useState<TxRecord[]>([]);
  const [bal, setBal] = useState<{ account?: bigint; recipient?: bigint; me?: bigint; meEth?: bigint }>({});
  const [selected, setSelected] = useState<string>('');
  const [busy, setBusy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / 1000));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);

  const acct = isAddress(account) ? (account as Address) : undefined;

  // ------------------------------------------------------------ reads
  const refresh = useCallback(async () => {
    const out: typeof bal = {};
    try {
      if (address) {
        out.me = await B.usdcBalance(clients, address);
        out.meEth = await publicClient.getBalance({ address });
      }
      if (isAddress(form.recipient)) out.recipient = await B.usdcBalance(clients, form.recipient as Address);
      if (acct) {
        const s = await B.readSetup(clients, acct);
        setSetup(s);
        out.account = await B.usdcBalance(clients, acct);
        const h = await B.readHistory(clients, acct, s.owner);
        setTxs(h);
      } else {
        setSetup(null);
        setTxs([]);
      }
      setLoadError(null);
    } catch (e) {
      setLoadError(B.describeError(e));
    }
    setBal(out);
  }, [address, acct, clients, form.recipient, publicClient]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // ------------------------------------------------------------ roles of the connected wallet
  const myRoles = useMemo(() => {
    if (!setup || !address) return [] as string[];
    const r: string[] = [];
    if (eq(setup.owner, address)) r.push('OWNER');
    if (setup.broadcasters.some((b) => eq(b, address))) r.push('BROADCASTER');
    if (eq(setup.recovery, address)) r.push('RECOVERY');
    if (setup.proposers.some((b) => eq(b, address))) r.push('PROPOSER');
    if (setup.reviewers.some((b) => eq(b, address))) r.push('REVIEWER');
    return r;
  }, [setup, address]);
  const isBroadcaster = myRoles.includes('BROADCASTER');
  const isReviewer = myRoles.includes('REVIEWER');

  // ------------------------------------------------------------ action runner
  const pushLog = (e: LogEntry) => setLog((l) => [e, ...l].slice(0, 200));
  const recordTest = (key: string, r: TestResult) => setSt((s) => ({ ...s, tests: { ...s.tests, [key]: r } }));

  async function run<T extends Partial<B.ActionResult> & { simulatedRevert?: string }>(
    label: string,
    fn: () => Promise<T>,
    opts: { expect?: 'success' | 'reject'; test?: string; after?: (r: T) => void } = {},
  ) {
    if (busy) return;
    setBusy(label);
    const actor = `${short(address)}${myRoles.length ? ` (${myRoles.join('+')})` : ' (no role)'}`;
    try {
      const r = await fn();
      const inner = r.inner?.map((o) => `#${o.txId} ${o.statusName}`).join(', ');
      pushLog({ at: Date.now(), label, actor, hash: r.hash, status: r.status, inner, revert: r.simulatedRevert });
      if (opts.test) {
        const rejected = r.status === 'reverted';
        const pass = opts.expect === 'reject' ? rejected : r.status === 'success';
        recordTest(opts.test, {
          verdict: pass ? 'PASS' : 'FAIL',
          detail: rejected ? `Reverted on-chain: ${r.simulatedRevert ?? 'see explorer'}` : `Mined OK${inner ? ` — ${inner}` : ''}`,
          hash: r.hash,
          at: Date.now(),
        });
      }
      opts.after?.(r);
    } catch (e) {
      const msg = B.describeError(e);
      pushLog({ at: Date.now(), label, actor, error: msg });
      if (opts.test) {
        recordTest(opts.test, { verdict: 'FAIL', detail: `Not mined: ${msg}`, at: Date.now() });
      }
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  const need = (...conds: [boolean, string][]) => conds.find(([c]) => !c)?.[1];

  // ------------------------------------------------------------ derived tx data
  const selTx = txs.find((t) => t.txId.toString() === selected);
  const transferTxs = txs.filter((t) => t.params.executionSelector.toLowerCase() === B.ERC20_TRANSFER_SELECTOR);
  const amountWei = (() => {
    try {
      return parseUnits(form.amount || '0', B.USDC_DECIMALS);
    } catch {
      return 0n;
    }
  })();

  // ------------------------------------------------------------ handlers
  const deploy = () =>
    run('Deploy BasicAccount (official BasicFactory.cloneBlox)', async () => {
      const r = await B.deployAccount(clients, {
        broadcaster: form.broadcaster as Address,
        recovery: form.recovery as Address,
        timeLockPeriodSec: BigInt(form.timelock || '0'),
      });
      setAccount(r.account);
      return r;
    });

  const fundAccount = () =>
    run(`Fund account with ${form.fund} USDC`, async () => {
      const wc = clients.walletClient!;
      const hash = await wc.writeContract({
        address: B.USDC,
        abi: [{ type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] }],
        functionName: 'transfer',
        args: [acct!, parseUnits(form.fund, B.USDC_DECIMALS)],
        account: wc.account!,
        chain: baseSepolia,
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      return { hash, receipt, status: receipt.status, inner: [] };
    });

  const signRbac = () =>
    run('Owner signs RBAC batch (off-chain)', async () => {
      const mt = await B.signRoleConfig(clients, acct!, form.proposer as Address, form.reviewer as Address);
      setSt((s) => ({ ...s, rbac: mt }));
      return {};
    });
  const submitRbac = () =>
    run('Broadcaster submits RBAC batch', () => B.submitRoleConfig(clients, acct!, st.rbac!), {
      after: (r) => r.status === 'success' && setSt((s) => ({ ...s, rbac: undefined })),
    });
  const signGuard = () =>
    run('Owner signs guard batch: whitelist USDC for transfer (off-chain)', async () => {
      const mt = await B.signGuardConfig(clients, acct!);
      setSt((s) => ({ ...s, guard: mt }));
      return {};
    });
  const submitGuard = () =>
    run('Broadcaster submits guard batch', () => B.submitGuardConfig(clients, acct!, st.guard!), {
      after: (r) => r.status === 'success' && setSt((s) => ({ ...s, guard: undefined })),
    });

  const propose = () =>
    run(`Propose: transfer ${form.amount} USDC → ${short(form.recipient)}`, () => B.proposeTransfer(clients, acct!, form.recipient as Address, amountWei), {
      after: (r) => r.txId !== undefined && setSelected(r.txId.toString()),
    });

  const signApproval = (id: bigint) =>
    run(`Reviewer signs approval for #${id} (off-chain)`, async () => {
      const mt = await B.signExisting(clients, acct!, id, 'approve');
      setSt((s) => ({ ...s, approvals: { ...s.approvals, [id.toString()]: mt } }));
      return {};
    });
  const signCancel = (id: bigint) =>
    run(`Reviewer signs cancellation for #${id} (off-chain)`, async () => {
      const mt = await B.signExisting(clients, acct!, id, 'cancel');
      setSt((s) => ({ ...s, cancels: { ...s.cancels, [id.toString()]: mt } }));
      return {};
    });

  const execute = (t: TxRecord) => {
    const id = t.txId.toString();
    const decoded = B.decodeTransfer(t.params.executionParams);
    const secondsEarly = Number(t.releaseTime) - now;
    let before: bigint | undefined;
    return run(
      `Broadcaster executes #${id} (approveTimeLockExecutionWithMetaTx)`,
      async () => {
        if (decoded) before = await B.usdcBalance(clients, decoded.recipient);
        return B.submitMeta(clients, acct!, st.approvals[id], 'approve');
      },
      {
        after: async (r) => {
          const completed = r.inner?.some((o) => o.statusName === 'COMPLETED');
          const failed = r.inner?.some((o) => o.statusName === 'FAILED');
          let delta = 0n;
          if (decoded && before !== undefined) delta = (await B.usdcBalance(clients, decoded.recipient)) - before;
          recordTest('success', {
            verdict: completed && decoded && delta === decoded.amount ? 'PASS' : 'FAIL',
            detail: completed
              ? `#${id} COMPLETED, recipient +${formatUnits(delta, B.USDC_DECIMALS)} USDC`
              : failed
                ? `#${id} inner call FAILED (outer tx mined) — usually insufficient USDC in the account`
                : `status ${r.status}`,
            hash: r.hash,
            at: Date.now(),
          });
          if (secondsEarly > 0 && r.status === 'success') {
            recordTest('timelock', {
              verdict: 'INFO',
              detail: `Executed ${secondsEarly}s before releaseTime. The meta-tx approval path does not enforce the timelock (EngineBlox._txApprovalWithMetaTx, by design).`,
              hash: r.hash,
              at: Date.now(),
            });
          }
        },
      },
    );
  };

  const submitCancel = (id: bigint) =>
    run(`Broadcaster submits cancellation for #${id}`, () => B.submitMeta(clients, acct!, st.cancels[id.toString()], 'cancel'), {
      after: (r) =>
        r.status === 'success' &&
        recordTest('cancel', { verdict: r.inner?.some((o) => o.statusName === 'CANCELLED') ? 'PASS' : 'FAIL', detail: `#${id} ${r.inner?.map((o) => o.statusName).join(',')}`, hash: r.hash, at: Date.now() }),
    });

  // ------------------------------------------------------------ security tests
  const testUnauthExecutor = (id: string) =>
    run(`TEST execute #${id} from non-broadcaster wallet`, () => B.submitMeta(clients, acct!, st.approvals[id], 'approve', true), {
      expect: 'reject',
      test: 'unauthExecutor',
    });
  const testNoApproval = (id: bigint) =>
    run(`TEST execute #${id} without reviewer approval (forged signature)`, async () => {
      const forged = await B.forgeApproval(clients, acct!, id, setup!.reviewers[0]);
      return B.submitMeta(clients, acct!, forged, 'approve', true);
    }, { expect: 'reject', test: 'noApproval' });
  const signBadApproval = (id: bigint) =>
    run(`TEST step 1: non-reviewer signs approval for #${id}`, async () => {
      const mt = await B.signExisting(clients, acct!, id, 'approve');
      setSt((s) => ({ ...s, badApprovals: { ...s.badApprovals, [id.toString()]: mt } }));
      return {};
    });
  const testUnauthApprover = (id: string) =>
    run(`TEST step 2: broadcaster submits #${id} approval signed by unauthorized wallet`, () => B.submitMeta(clients, acct!, st.badApprovals[id], 'approve', true), {
      expect: 'reject',
      test: 'unauthApprover',
    });
  const testCancelled = (id: string) =>
    run(`TEST execute cancelled #${id}`, () => B.submitMeta(clients, acct!, st.approvals[id], 'approve', true), { expect: 'reject', test: 'cancelled' });
  const testTwice = (id: string) =>
    run(`TEST execute completed #${id} again`, () => B.submitMeta(clients, acct!, st.approvals[id], 'approve', true), { expect: 'reject', test: 'twice' });

  // ------------------------------------------------------------ render helpers
  const btn = (label: string, onClick: () => void, blocker?: string, variant = 'btn-primary') => (
    <button className={`btn ${variant}`} disabled={!!busy || !!blocker} title={blocker} onClick={onClick}>
      {busy === label ? '…' : label}
    </button>
  );
  const hint = (blocker?: string) => (blocker ? <p className="text-xs text-[var(--muted)]">↳ {blocker}</p> : null);
  const roleWarn = (role: string, has: boolean) =>
    !has && setup ? <p className="text-xs text-amber-600">You are not connected as {role}. The contract will reject this — switch wallet unless that is the test.</p> : null;

  const walletBlock = need([isConnected, 'Connect a wallet'], [onBase, 'Switch to Base Sepolia']);
  const acctBlock = walletBlock ?? need([!!acct && !!setup, 'Deploy or load an account first']);

  const deployBlock =
    walletBlock ??
    need(
      [isAddress(form.broadcaster), 'Broadcaster address required'],
      [isAddress(form.recovery), 'Recovery address required'],
      [!eq(form.broadcaster, address) && !eq(form.recovery, address) && !eq(form.broadcaster, form.recovery), 'Owner, broadcaster and recovery must be three different wallets'],
      [BigInt(form.timelock || '0') >= B.MIN_TIMELOCK_SEC && BigInt(form.timelock || '0') <= B.MAX_TIMELOCK_SEC, 'Timelock must be 86400–604800 s (official BasicAccount minimum is 1 day)'],
    );

  const TESTS: { key: string; name: string; expect: string; how: ReactNode }[] = [
    {
      key: 'unauthApprover',
      name: 'Approve using an unauthorized wallet',
      expect: 'Rejected (SignerNotAuthorized)',
      how: selTx && Number(selTx.status) === 1 ? (
        <div className="flex flex-wrap gap-2">
          {btn(`1. Sign as current wallet`, () => signBadApproval(selTx.txId), acctBlock ?? (isReviewer ? 'Connect a NON-reviewer wallet' : undefined), 'btn-sm')}
          {btn(`2. Broadcaster submits`, () => testUnauthApprover(selected), acctBlock ?? need([!!st.badApprovals[selected], 'Do step 1 first'], [isBroadcaster, 'Connect the broadcaster']), 'btn-sm')}
        </div>
      ) : (
        <span className="text-xs text-[var(--muted)]">Select a PENDING tx</span>
      ),
    },
    {
      key: 'noApproval',
      name: 'Execute without approval',
      expect: 'Rejected (invalid reviewer signature)',
      how:
        selTx && Number(selTx.status) === 1
          ? btn('Run (broadcaster)', () => testNoApproval(selTx.txId), acctBlock ?? need([isBroadcaster, 'Connect the broadcaster'], [!!setup?.reviewers.length, 'Configure roles first']), 'btn-sm')
          : <span className="text-xs text-[var(--muted)]">Select a PENDING tx</span>,
    },
    {
      key: 'unauthExecutor',
      name: 'Execute using an unauthorized wallet',
      expect: 'Rejected (NoPermission)',
      how:
        selTx && Number(selTx.status) === 1
          ? btn('Run (non-broadcaster)', () => testUnauthExecutor(selected), acctBlock ?? need([!!st.approvals[selected], 'Reviewer must sign an approval first'], [!isBroadcaster, 'Connect a NON-broadcaster wallet']), 'btn-sm')
          : <span className="text-xs text-[var(--muted)]">Select a PENDING tx with a reviewer approval</span>,
    },
    {
      key: 'cancel',
      name: 'Cancel a pending transaction',
      expect: 'CANCELLED',
      how: <span className="text-xs text-[var(--muted)]">Use the reviewer-sign + broadcaster-submit cancel buttons below</span>,
    },
    {
      key: 'cancelled',
      name: 'Execute a cancelled transaction',
      expect: 'Rejected (TransactionStatusMismatch)',
      how:
        selTx && Number(selTx.status) === 4
          ? btn('Run (broadcaster)', () => testCancelled(selected), acctBlock ?? need([!!st.approvals[selected], 'Needs an approval signed BEFORE cancelling'], [isBroadcaster, 'Connect the broadcaster']), 'btn-sm')
          : <span className="text-xs text-[var(--muted)]">Select a CANCELLED tx that the reviewer approved before cancel</span>,
    },
    {
      key: 'success',
      name: 'Complete the authorized workflow',
      expect: 'COMPLETED + USDC received',
      how: <span className="text-xs text-[var(--muted)]">Recorded automatically by the Execute step</span>,
    },
    {
      key: 'twice',
      name: 'Execute the same transaction twice',
      expect: 'Rejected (TransactionStatusMismatch)',
      how:
        selTx && Number(selTx.status) === 5
          ? btn('Run (broadcaster)', () => testTwice(selected), acctBlock ?? need([!!st.approvals[selected], 'No stored approval for this tx'], [isBroadcaster, 'Connect the broadcaster']), 'btn-sm')
          : <span className="text-xs text-[var(--muted)]">Select a COMPLETED tx</span>,
    },
    {
      key: 'timelock',
      name: 'Execute before timelock expires',
      expect: 'Not enforced on meta-tx path',
      how: <span className="text-xs text-[var(--muted)]">Documented protocol limitation — recorded when you execute before releaseTime</span>,
    },
  ];

  // ------------------------------------------------------------ render
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Bloxchain multi-stage USDC transfer — test bench</h1>
          <p className="text-sm text-[var(--muted)]">
            Base Sepolia · official catalog <code>{off.catalogId}</code> (updated {off.catalogUpdated}) · BasicFactory <Addr a={off.factory} /> · @bloxchain/sdk 2.0.2
          </p>
        </div>
        <ConnectWallet />
      </header>

      {isConnected && (
        <div className="card flex flex-wrap items-center gap-3 text-sm">
          <span>Connected:</span>
          <Addr a={address} />
          <span>{bal.meEth !== undefined ? `${Number(formatEther(bal.meEth)).toFixed(5)} ETH` : ''}</span>
          <span>{usdc(bal.me)}</span>
          <span className="flex gap-1">
            {myRoles.length ? myRoles.map((r) => <Badge key={r} tone="info">{r}</Badge>) : <Badge>no role on this account</Badge>}
          </span>
          <span className="ml-auto text-xs text-[var(--muted)]">
            Faucets:{' '}
            <a className="link" href="https://portal.cdp.coinbase.com/products/faucet" target="_blank" rel="noreferrer">ETH (Coinbase)</a> ·{' '}
            <a className="link" href="https://www.alchemy.com/faucets/base-sepolia" target="_blank" rel="noreferrer">ETH (Alchemy)</a> ·{' '}
            <a className="link" href="https://faucet.circle.com" target="_blank" rel="noreferrer">USDC (Circle)</a>
          </span>
        </div>
      )}

      <div className="card border-amber-500/50 text-sm">
        <strong>Verified protocol constraints (read from source, confirmed on a Base Sepolia fork):</strong>
        <ul className="mt-1 list-disc pl-5 text-[var(--muted)]">
          <li>Official <code>BasicAccount</code> enforces a timelock of 1–90 days on-chain; a 60 s timelock reverts with <code>InvalidTimeLockPeriod</code>. This page uses 1 day (max 7 days).</li>
          <li>This page uses the <b>meta-transaction approval path</b>: reviewer signs off-chain, broadcaster submits. EngineBlox intentionally does <b>not</b> enforce <code>releaseTime</code> on this path, so “execute before timelock” is not blocked. The direct timelocked path is never granted.</li>
          <li>Approve, execute and settle happen in one on-chain call (the broadcaster submission). A mined tx can still have an inner <code>FAILED</code> record (e.g. not enough USDC) — the page shows the inner status.</li>
        </ul>
      </div>

      {/* ------------------------------------------------ 1. account */}
      <Section n="1" title="Governed account" right={acct ? <span className="text-sm">Account <Addr a={acct} /></span> : null}>
        <div className="grid gap-5 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <h3 className="font-medium">Deploy new (connected wallet = OWNER)</h3>
            <Field label="Broadcaster" value={form.broadcaster} onChange={set('broadcaster')} placeholder="0x…" />
            <Field label="Recovery" value={form.recovery} onChange={set('recovery')} placeholder="0x…" />
            <Field label="Timelock (seconds, 86400–604800)" value={form.timelock} onChange={set('timelock')} placeholder="86400" mono={false} />
            <div>{btn('Deploy BasicAccount', deploy, deployBlock)}</div>
            {hint(deployBlock)}
            <p className="text-xs text-[var(--muted)]">Calls official BasicFactory.cloneBlox with a ~16.2M gas limit (~0.0001 ETH on Base Sepolia).</p>
          </div>
          <div className="flex flex-col gap-2">
            <h3 className="font-medium">…or load existing</h3>
            <Field label="Account address" value={form.load} onChange={set('load')} placeholder="0x…" />
            <div className="flex gap-2">
              {btn('Load', () => setAccount(form.load), isAddress(form.load) ? undefined : 'Enter an address', 'btn')}
              {acct && btn('Forget', () => setAccount(''), undefined, 'btn')}
            </div>
            {loadError && <p className="text-xs text-red-600">{loadError}</p>}
            {setup && (
              <table className="kv mt-2">
                <tbody>
                  <tr><td>Owner</td><td><Addr a={setup.owner} /></td></tr>
                  <tr><td>Broadcaster</td><td>{setup.broadcasters.map((b) => <Addr key={b} a={b} />)}</td></tr>
                  <tr><td>Recovery</td><td><Addr a={setup.recovery} /></td></tr>
                  <tr><td>Timelock</td><td>{setup.timeLockPeriodSec.toString()} s ({Number(setup.timeLockPeriodSec) / 86400} d)</td></tr>
                  <tr><td>Protocol</td><td>v{setup.protocolVersion}</td></tr>
                  <tr><td>USDC balance</td><td><b>{usdc(bal.account)}</b></td></tr>
                </tbody>
              </table>
            )}
            {setup && (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Fund account (USDC)" value={form.fund} onChange={set('fund')} mono={false} />
                {btn('Send USDC to account', fundAccount, acctBlock, 'btn')}
              </div>
            )}
          </div>
        </div>
      </Section>

      {/* ------------------------------------------------ 2. configure */}
      <Section n="2" title="Roles & guardrails (on-chain RBAC + target whitelist)">
        <div className="grid gap-5 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Field label="Proposer (may only request USDC.transfer)" value={form.proposer} onChange={set('proposer')} placeholder="0x…" />
            <Field label="Reviewer (may only sign approve / cancel)" value={form.reviewer} onChange={set('reviewer')} placeholder="0x…" />
            <p className="text-xs text-[var(--muted)]">Broadcaster gets EXECUTE_META_APPROVE/CANCEL on transfer only. Recovery has no transfer permissions.</p>
          </div>
          <div className="flex flex-col gap-2">
            <ol className="flex flex-col gap-2 text-sm">
              <li className="flex flex-wrap items-center gap-2">
                {btn('2a. Owner signs RBAC batch', signRbac, acctBlock ?? need([isAddress(form.proposer) && isAddress(form.reviewer), 'Enter proposer & reviewer']), 'btn')}
                {st.rbac && <Badge tone="ok">signed</Badge>}
              </li>
              <li className="flex flex-wrap items-center gap-2">
                {btn('2b. Broadcaster submits RBAC batch', submitRbac, acctBlock ?? need([!!st.rbac, 'Sign 2a first']), 'btn')}
                {setup?.rolesConfigured && <Badge tone="ok">roles live</Badge>}
              </li>
              <li className="flex flex-wrap items-center gap-2">
                {btn('2c. Owner signs guard batch', signGuard, acctBlock, 'btn')}
                {st.guard && <Badge tone="ok">signed</Badge>}
              </li>
              <li className="flex flex-wrap items-center gap-2">
                {btn('2d. Broadcaster submits guard batch', submitGuard, acctBlock ?? need([!!st.guard, 'Sign 2c first']), 'btn')}
                {setup?.usdcWhitelisted && <Badge tone="ok">USDC whitelisted</Badge>}
              </li>
            </ol>
            {setup && (
              <table className="kv mt-2">
                <tbody>
                  <tr><td>Proposers</td><td>{setup.proposers.length ? setup.proposers.map((a) => <Addr key={a} a={a} />) : '—'}</td></tr>
                  <tr><td>Reviewers</td><td>{setup.reviewers.length ? setup.reviewers.map((a) => <Addr key={a} a={a} />) : '—'}</td></tr>
                  <tr><td>transfer() targets</td><td>{setup.transferWhitelist.length ? setup.transferWhitelist.map((a) => <Addr key={a} a={a} />) : '— (deny all)'}</td></tr>
                </tbody>
              </table>
            )}
          </div>
        </div>
      </Section>

      {/* ------------------------------------------------ 3. workflow */}
      <Section n="3" title="Transfer workflow" right={btn('Refresh', () => void refresh(), busy ? 'busy' : undefined, 'btn btn-sm')}>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[320px] flex-1"><Field label="Recipient" value={form.recipient} onChange={set('recipient')} placeholder="0x…" /></div>
          <div className="w-32"><Field label="Amount (USDC)" value={form.amount} onChange={set('amount')} mono={false} /></div>
          <div className="flex flex-col gap-1">
            {btn('Propose (PROPOSER)', propose, acctBlock ?? need([isAddress(form.recipient), 'Enter recipient'], [amountWei > 0n, 'Enter amount'], [!!setup?.usdcWhitelisted, 'Configure step 2 first']))}
          </div>
          <span className="text-sm">Recipient balance: <b>{usdc(bal.recipient)}</b></span>
        </div>
        {roleWarn('PROPOSER', myRoles.includes('PROPOSER'))}

        <div className="mt-4 overflow-x-auto">
          <table className="grid-table">
            <thead>
              <tr><th>#</th><th>Op</th><th>Recipient</th><th>Amount</th><th>Status</th><th>Release time</th><th>Approval</th><th>Cancel sig</th></tr>
            </thead>
            <tbody>
              {transferTxs.length === 0 && (
                <tr><td colSpan={8} className="text-center text-[var(--muted)]">No transfer requests yet</td></tr>
              )}
              {[...transferTxs].reverse().map((t) => {
                const id = t.txId.toString();
                const d = B.decodeTransfer(t.params.executionParams);
                const left = Number(t.releaseTime) - now;
                return (
                  <tr key={id} className={id === selected ? 'selected' : ''} onClick={() => setSelected(id)}>
                    <td>{id}</td>
                    <td>USDC.transfer</td>
                    <td><Addr a={d?.recipient} /></td>
                    <td>{d ? formatUnits(d.amount, 6) : '?'}</td>
                    <td><Badge tone={Number(t.status) === 5 ? 'ok' : Number(t.status) === 1 ? 'warn' : Number(t.status) === 6 || Number(t.status) === 4 ? 'bad' : 'neutral'}>{statusName(t.status)}</Badge></td>
                    <td className="font-mono text-xs">{Number(t.status) === 1 ? (left > 0 ? `${Math.floor(left / 3600)}h ${Math.floor((left % 3600) / 60)}m ${left % 60}s left` : 'elapsed') : new Date(Number(t.releaseTime) * 1000).toLocaleString()}</td>
                    <td>{st.approvals[id] ? <Badge tone="ok">signed</Badge> : '—'}</td>
                    <td>{st.cancels[id] ? <Badge tone="warn">signed</Badge> : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {selTx && (() => {
          const id = selTx.txId.toString();
          const s = Number(selTx.status);
          const pending = s === 1;
          const stages = [
            { k: 'Propose', done: true },
            { k: 'Hold', done: true },
            { k: 'Approve (sign)', done: !!st.approvals[id] || s === 5 },
            { k: 'Execute', done: s === 5 || s === 6 },
            { k: 'Settle', done: s === 5 },
          ];
          return (
            <div className="mt-4 rounded-lg border border-[var(--border)] p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                <b>Selected #{id}</b>
                {stages.map((x, i) => (
                  <span key={x.k} className="flex items-center gap-2">
                    <Badge tone={x.done ? 'ok' : 'neutral'}>{x.k}</Badge>
                    {i < stages.length - 1 && <span className="text-[var(--muted)]">→</span>}
                  </span>
                ))}
                {s === 4 && <Badge tone="bad">CANCELLED</Badge>}
                {s === 6 && <Badge tone="bad">FAILED (inner call reverted)</Badge>}
              </div>
              <p className="mb-2 text-xs text-[var(--muted)]">
                Requester <Addr a={selTx.params.requester} /> · target <Addr a={selTx.params.target} /> · releaseTime {new Date(Number(selTx.releaseTime) * 1000).toLocaleString()}
              </p>
              <div className="flex flex-wrap gap-2">
                {btn('Reviewer: sign approval', () => signApproval(selTx.txId), acctBlock ?? (pending ? undefined : 'Not pending'))}
                {btn('Broadcaster: execute', () => execute(selTx), acctBlock ?? need([pending, 'Not pending'], [!!st.approvals[id], 'Reviewer must sign first']))}
                {btn('Reviewer: sign cancel', () => signCancel(selTx.txId), acctBlock ?? (pending ? undefined : 'Not pending'), 'btn')}
                {btn('Broadcaster: submit cancel', () => submitCancel(selTx.txId), acctBlock ?? need([pending, 'Not pending'], [!!st.cancels[id], 'Reviewer must sign cancel first']), 'btn')}
              </div>
              {roleWarn('REVIEWER for signing / BROADCASTER for submitting', isReviewer || isBroadcaster)}
            </div>
          );
        })()}
      </Section>

      {/* ------------------------------------------------ 4. security tests */}
      <Section n="4" title="Security test cases (rejections are broadcast on-chain)">
        <p className="mb-3 text-xs text-[var(--muted)]">
          Rejection tests skip pre-flight simulation and send with an explicit gas limit, so the revert is mined and visible on the explorer. Your wallet will warn that the transaction is likely to fail — confirm it anyway. The decoded revert reason comes from an eth_call made just before sending.
        </p>
        <div className="overflow-x-auto">
          <table className="grid-table">
            <thead><tr><th>Test</th><th>Expected</th><th>Run</th><th>Result</th></tr></thead>
            <tbody>
              {TESTS.map((t) => {
                const r = st.tests[t.key];
                return (
                  <tr key={t.key}>
                    <td className="font-medium">{t.name}</td>
                    <td className="text-xs">{t.expect}</td>
                    <td>{t.how}</td>
                    <td className="text-xs">
                      {r ? (
                        <div className="flex flex-col gap-1">
                          <span><Badge tone={verdictTone(r.verdict)}>{r.verdict}</Badge> <Tx hash={r.hash} /></span>
                          <span className="text-[var(--muted)]">{r.detail}</span>
                        </div>
                      ) : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>

      {/* ------------------------------------------------ log */}
      <Section n="5" title="Activity log" right={btn('Clear', () => setLog([]), undefined, 'btn btn-sm')}>
        <div className="flex max-h-96 flex-col gap-2 overflow-y-auto text-xs">
          {log.length === 0 && <p className="text-[var(--muted)]">Nothing yet.</p>}
          {log.map((e, i) => (
            <div key={i} className="rounded border border-[var(--border)] p-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[var(--muted)]">{new Date(e.at).toLocaleTimeString()}</span>
                <b>{e.label}</b>
                {e.status && <Badge tone={e.status === 'success' ? 'ok' : 'bad'}>{e.status}</Badge>}
                {e.error && <Badge tone="bad">error</Badge>}
                <Tx hash={e.hash} />
              </div>
              {e.actor && <div className="text-[var(--muted)]">by {e.actor}</div>}
              {e.inner && <div>Engine records: {e.inner}</div>}
              {e.revert && <div className="text-red-600">Revert: {e.revert}</div>}
              {e.error && <div className="break-all text-red-600">{e.error}</div>}
            </div>
          ))}
        </div>
      </Section>
    </main>
  );
}
