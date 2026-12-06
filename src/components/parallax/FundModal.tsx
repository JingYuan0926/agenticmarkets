'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useConnection } from 'wagmi';
import { CATEGORIES, type Category, type Question } from '@/lib/parallax-data';
import { usd } from './ui';

export function FundModal({ onClose, onCreate }: { onClose: () => void; onCreate: (q: Question) => void }) {
  const { address } = useConnection();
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

  const create = () => {
    if (!valid) return;
    onCreate({
      id: `q-${title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${b}-${h}`,
      title: title.trim(),
      summary: summary.trim() || 'Funded by a Parallax user.',
      category,
      stage: 'open',
      bounty: b,
      funder: address ? `${address.slice(0, 6)}…${address.slice(-4)}` : 'you',
      hoursLeft: h,
      evidence: lines(evidence),
      criteria: lines(criteria),
      agents: [],
      readerPrices: [b, Math.max(1, Math.round(b / 10)), Math.max(1, Math.round(b / 50))],
    });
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
              <span className="text-[var(--muted)]">Bounty (USDC)</span>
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
          <button className="btn btn-primary py-2.5" disabled={!valid} onClick={create}>
            Post {b > 0 ? usd(b) : ''} bounty
          </button>
          <p className="text-center text-[11px] text-[var(--muted)]">
            This form adds a sample row and moves no funds. To escrow a real pUSD bounty on Tachi signet, use the{' '}
            <Link className="underline" href="/parallax/new">on-chain question form →</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
