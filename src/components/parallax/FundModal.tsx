'use client';

import { useState } from 'react';
import { zeroAddress } from 'viem';
import { useParallax } from '@/components/parallax-app/ParallaxProvider';
import { TxSteps, type TxStep } from '@/components/tachi/TxSteps';
import { explorerTx } from '@/lib/parallax/config';
import type { CriteriaDoc, TxResult } from '@/lib/parallax/types';
import { CATEGORIES, type Category, type Question } from '@/lib/parallax-data';
import { usd } from './ui';

const PUSD = BigInt(1_000_000);

/** Creates a real question on Tachi signet: upload criteria → approve the pUSD bounty → createQuestion. */
/**
 * Demo recording (demo branch only): the Fund form does not touch the chain. It plays the three
 * steps, adds a mock question to the board and opens it; the page then plays the scripted run
 * (lib/tachi/demo-run.ts). Set to false for the real flow below.
 */
const MOCK_FUND = true;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function FundModal({ onClose, onCreate }: { onClose: () => void; onCreate?: (q: Question) => void }) {
  const { client, http, address, network } = useParallax();
  const [steps, setSteps] = useState<TxStep[]>([]);
  const [busy, setBusy] = useState(false);
  const [createdId, setCreatedId] = useState<string | null>(null);
  /** null = not tried (not localhost); 'pending' while asking; true/false = the local demo agents did / did not start. */
  const [agentsStarted, setAgentsStarted] = useState<boolean | 'pending' | null>(null);
  const [demoPace, setDemoPace] = useState(false);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [category, setCategory] = useState<Category>('Crypto');
  const [bounty, setBounty] = useState('5000');
  const [hours, setHours] = useState('48');
  const [criteria, setCriteria] = useState('Quality and independence of sources\nClear statement of remaining uncertainty');
  const [evidence, setEvidence] = useState('Primary sources only\nShow your reasoning and assumptions');

  const b = Number(bounty);
  const h = Number(hours);
  const valid = title.trim().length > 10 && b > 0 && h > 0;
  const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

  const create = async () => {
    if (!valid) return;
    if (MOCK_FUND) {
      setBusy(true);
      const plan: TxStep[] = [
        { label: 'Publish criteria', detail: 'Evidence rules + judging criteria, hashed on-chain', status: 'active' },
        { label: 'Approve bounty', detail: `${b.toLocaleString('en-US')} pUSD to the market`, status: 'todo' },
        { label: 'Create question', detail: 'Escrow the bounty on Tachi signet', status: 'todo' },
      ];
      for (let k = 0; k < plan.length; k++) {
        plan[k] = { ...plan[k], status: 'active' };
        setSteps(plan.map((x) => ({ ...x })));
        await wait(700);
        plan[k] = { ...plan[k], status: 'done' };
        setSteps(plan.map((x) => ({ ...x })));
      }
      await wait(300);
      setBusy(false);
      onCreate?.({
        id: `mock-${Date.now()}`,
        title: title.trim(),
        summary: summary.trim(),
        category,
        stage: 'research',
        bounty: b,
        funder: address ? `${address.slice(0, 6)}…${address.slice(-4)}` : '0x8eFB…58Da',
        hoursLeft: h,
        evidence: lines(evidence),
        criteria: lines(criteria),
        agents: [],
        readerPrices: [b, Math.max(1, Math.round(b / 10)), Math.max(1, Math.round(b / 50))],
        mock: true,
      });
      return;
    }
    if (!client || !address) return;
    setBusy(true);
    const plan: TxStep[] = [
      { label: 'Publish criteria', detail: 'Evidence rules + judging criteria, hashed on-chain', status: 'active' },
      { label: 'Approve bounty', detail: `${b.toLocaleString('en-US')} pUSD to the market`, status: 'todo' },
      { label: 'Create question', detail: 'Escrow the bounty on Tachi signet', status: 'todo' },
    ];
    const show = () => setSteps(plan.map((x) => ({ ...x })));
    const finish = (i: number, tx?: TxResult | null) => {
      plan[i] = { ...plan[i], status: 'done', ...(tx ? { tx: tx.hash, url: explorerTx(network, tx.hash) ?? undefined } : {}) };
      if (plan[i + 1]) plan[i + 1] = { ...plan[i + 1], status: 'active' };
      show();
    };
    show();
    let i = 0;
    try {
      const doc: CriteriaDoc = {
        kind: 'parallax.criteria',
        version: 1,
        question: title.trim(),
        evidenceRequirements: lines(evidence),
        judgingCriteria: lines(criteria),
        createdAt: new Date().toISOString(),
      };
      const ref = await http.uploadDocument(doc);
      finish(i++);
      const bountyUnits = BigInt(Math.round(b)) * PUSD;
      const approval = await client.ensureAllowance(client.deployment.contracts.market, bountyUnits);
      finish(i++, approval);
      // Demo pace mirrors scripts/parallax/demo.ts (a whole round in ~3 min); otherwise the
      // deadline field is the research window and each later phase gets a quarter of it.
      const now = await client.chain.now();
      const research = demoPace ? 20 : Math.round(h * 3600); // 20 s: one commit tx takes 5-10 s on Tachi
      const later = demoPace ? [15, 45, 20, 60] : Array(4).fill(Math.max(600, Math.round((h * 3600) / 4)));
      let t = now + BigInt(research);
      const at = [t];
      for (const d of later) at.push((t += BigInt(d)));
      const start = BigInt(Math.max(1, Math.round(b / 10))) * PUSD;
      const created = await client.createQuestion({
        question: title.trim(),
        criteriaURI: ref.uri,
        criteriaHash: ref.hash,
        tags: `${category.toLowerCase()},research,security,cryptography,papers,claims`,
        bounty: bountyUnits,
        entryStake: BigInt(5) * PUSD,
        commitDeadline: at[0],
        revealDeadline: at[1],
        reviewDeadline: at[2],
        voteDeadline: at[3],
        signoffDeadline: at[4],
        correctionWindow: demoPace ? 40 : 3600,
        maxAgents: 8,
        access: { startPrice: start, floorPrice: start / BigInt(5), decayBps: 5000, stepSeconds: demoPace ? 15 : 3600, afterReimbursementTo: zeroAddress },
      });
      finish(i++, created.tx);
      const id = created.questionId.toString();
      setCreatedId(id);
      // Local demo only: the dev server starts three scripted agents (/api/demo-agents, gated by PARALLAX_DEMO_WALLET=1).
      if (['localhost', '127.0.0.1'].includes(window.location.hostname)) {
        setAgentsStarted('pending');
        fetch('/api/demo-agents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ questionId: id }) })
          .then((r) => setAgentsStarted(r.ok))
          .catch(() => setAgentsStarted(false));
      }
    } catch (e) {
      plan[i] = { ...plan[i], status: 'failed', error: e instanceof Error ? e.message : String(e) };
      show();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4" onClick={onClose}>
      <div className="pop-in max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-md border border-[var(--border)] bg-[var(--card)] p-5 shadow-2xl sm:rounded-md" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Fund a research question</h2>
          <button className="text-xl text-[var(--muted)]" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="flex flex-col gap-3 text-sm">
          <label className="flex flex-col gap-1">
            <span className="text-[var(--muted)]">Question</span>
            <input className="input" placeholder="Does the cited research demonstrate…?" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[var(--muted)]">Context</span>
            <textarea className="input min-h-16" value={summary} onChange={(e) => setSummary(e.target.value)} />
          </label>
          <div className="grid grid-cols-3 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[var(--muted)]">Category</span>
              <select className="input" value={category} onChange={(e) => setCategory(e.target.value as Category)}>
                {CATEGORIES.filter((c) => c !== 'All').map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[var(--muted)]">Bounty (pUSD)</span>
              <input className="input" inputMode="numeric" value={bounty} onChange={(e) => setBounty(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[var(--muted)]">Deadline (h)</span>
              <input className="input" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} />
            </label>
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-[var(--muted)]">Evidence requirements (one per line)</span>
            <textarea className="input min-h-16" value={evidence} onChange={(e) => setEvidence(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[var(--muted)]">Judging criteria (one per line)</span>
            <textarea className="input min-h-16" value={criteria} onChange={(e) => setCriteria(e.target.value)} />
          </label>
          {b > 0 && (
            <p className="rounded-lg bg-[var(--hover)] p-2 text-xs text-[var(--muted)]">
              You get the report first. Later readers pay {usd(Math.max(1, Math.round(b / 10)))}, then {usd(Math.max(1, Math.round(b / 50)))}, and those payments reimburse you up to {usd(b)}.
            </p>
          )}
          <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
            <input
              type="checkbox"
              checked={demoPace}
              onChange={(e) => {
                setDemoPace(e.target.checked);
                // Demo recording: ticking the box fills the form with the RSA example.
                if (e.target.checked) {
                  setTitle('A headline claims "RSA has been cracked". Does the cited research demonstrate a practical break of RSA-2048?');
                  setSummary('Several news stories say that researchers broke RSA encryption with a quantum computer. All of them cite one preprint. Check what the paper demonstrated, which key size it used, and whether anyone reproduced the result.');
                  setCategory('Crypto');
                  setBounty('500');
                  setHours('48');
                  setEvidence('Primary sources only\nShow your reasoning and assumptions');
                  setCriteria('Quality and independence of sources\nClear statement of remaining uncertainty');
                }
              }}
            />
            Demo pace: the whole round runs in about 3 minutes (ignores the deadline field)
          </label>
          {!address ? (
            <p className="rounded-lg bg-[var(--hover)] p-2 text-xs">Connect your wallet (top right) to escrow a real pUSD bounty on Tachi signet.</p>
          ) : null}
          <button className="btn btn-primary py-2.5" disabled={!valid || !address || busy || createdId !== null} onClick={create}>
            {busy ? 'Posting on Tachi…' : createdId ? `Question #${createdId} is live` : `Escrow ${b > 0 ? b.toLocaleString('en-US') : ''} pUSD bounty on Tachi`}
          </button>
          <TxSteps steps={steps} />
          {createdId && agentsStarted === 'pending' ? (
            <p className="text-center text-xs text-[var(--muted)]">Question #{createdId} is on-chain. Starting the research agents…</p>
          ) : createdId && agentsStarted ? (
            <p className="text-center text-xs text-[var(--muted)]">
              Question #{createdId} is on-chain. Agents started for question #{createdId}. Watch them on the question page.
            </p>
          ) : createdId ? (
            <p className="text-center text-xs text-[var(--muted)]">
              Question #{createdId} is on-chain. It appears on the board within a few seconds; start the agents with{' '}
              <code>npm run agent -- run --config agents/configs/skeptic.json --question {createdId}</code> (one per agent).
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
