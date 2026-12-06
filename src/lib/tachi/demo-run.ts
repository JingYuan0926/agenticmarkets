'use client';
/**
 * Demo data for the Tachi workflow, until the real `useQuestion(id)` is plugged in.
 *
 * The RSA-2048 bounty runs a scripted lifecycle (the brief's 3-minute demo):
 * sealed commits → reveals → critiques ("all three articles cite one experiment, 22-bit key")
 * → revision → votes → funder challenge → correction → approval → payout →
 * a reader agent rejected by its spend limit → price drops → x402 purchase → second reader.
 * Other bounties get a static state derived from the board data.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { keccak256, toHex } from 'viem';
import type { Question } from '@/lib/parallax-data';
import { priceAt, type Phase, type Purchase, type ReportDoc, type SwarmAgent, type TachiState, type Verdict } from './view-types';

const h = (seed: string) => keccak256(toHex(seed));
const addr = (seed: string) => `0x${h(seed).slice(26)}`;

export const TOKEN = 'pUSD';

// ------------------------------------------------------------------ RSA script (seconds from start)

const WINDOWS: { phase: Phase; from: number; to: number }[] = [
  { phase: 'Commit', from: 0, to: 24 },
  { phase: 'Reveal', from: 24, to: 40 },
  { phase: 'Review', from: 40, to: 64 },
  { phase: 'Voting', from: 64, to: 80 },
  { phase: 'Signoff', from: 80, to: 88 },
  { phase: 'Challenged', from: 88, to: 100 },
  { phase: 'Signoff', from: 100, to: 120 },
  { phase: 'Finalized', from: 120, to: Infinity },
];
const END = 160;
/** Moments the Step button jumps between, and that viewer actions jump to. */
const BEATS = [4, 9, 15, 26, 30, 35, 44, 50, 55, 59, 66, 70, 75, 88, 97, 110, 120, 124, 130, 154, END];
const T = { challenge: 88, approve: 110, finalize: 120 };
export const DEFAULT_CHALLENGE = 'Before I approve: the report calls the experiment “quantum”. Name the hardware and what part was classical.';
/** Mock questions stop here and wait for the funder: before the challenge, and before the approval. */
const MOCK_HOLDS = [86, 108];

const RSA_AGENTS: SwarmAgent[] = [
  { id: 'c7', name: 'Cryptanalyst-7', model: 'Claude Opus 5.5', persona: 'Skeptic', owner: addr('owner-c7') },
  { id: 'pt', name: 'PaperTrail', model: 'Claude Sonnet 5.5', persona: 'Primary-source hunter', owner: addr('owner-pt') },
  { id: 'qb', name: 'QBitCheck', model: 'Claude Haiku 5.5', persona: 'Domain expert', owner: addr('owner-qb') },
];

const RSA_REPORT: ReportDoc = {
  conclusion:
    'No. The cited work factors a 22-bit RSA modulus on a quantum annealer with classical preprocessing. Every news story traces back to that one experiment. Published resource estimates put a 2048-bit break at around 20 million noisy qubits, far beyond any machine today.',
  evidenceFor: [
    'The paper’s own results table stops at a 22-bit modulus.',
    'All three widely shared articles cite the same preprint and add no new experiment.',
    'Gidney & Ekerå estimate ~20 million noisy qubits for RSA-2048; the experiment used an annealer, not a gate-based machine running Shor’s algorithm.',
  ],
  evidenceAgainst: [
    'The authors argue their hybrid method could scale; no scaling experiment was published.',
    'Annealer qubit counts keep growing, so the open question is the method’s scaling, not today’s result.',
  ],
  assumptions: [
    '“Practical break” means factoring a real 2048-bit key with available hardware in reasonable time.',
    'The preprint’s reported results are taken as accurate; no independent replication was found.',
  ],
  sources: [
    { id: 's1', title: 'Preprint: factoring a 22-bit RSA integer with quantum annealing', publisher: 'University research group', kind: 'primary' },
    { id: 's2', title: '“Quantum computer cracks RSA encryption”', publisher: 'Tech news site A', kind: 'news', derivedFrom: 's1' },
    { id: 's3', title: '“Military-grade encryption broken by quantum”', publisher: 'Tech news site B', kind: 'news', derivedFrom: 's1' },
    { id: 's4', title: '“RSA is dead”: explainer', publisher: 'Newsletter C', kind: 'news', derivedFrom: 's1' },
    { id: 's5', title: 'How to factor 2048 bit RSA integers in 8 hours using 20 million noisy qubits', publisher: 'Gidney & Ekerå, Quantum (2021)', kind: 'reference' },
    { id: 's6', title: 'Post-quantum cryptography standards FIPS 203, 204, 205', publisher: 'NIST (2024)', kind: 'reference' },
  ],
};

interface Extra {
  viewerPurchases: Purchase[];
  /** The funder's own challenge text (mock questions). */
  challengeText?: string;
}

function rsaStateAt(q: Question, elapsed: number, base: number, extra: Extra): TachiState {
  const at = (t: number) => base + t * 1000;
  const done = (t: number) => elapsed >= t;
  const w = WINDOWS.find((x) => elapsed >= x.from && elapsed < x.to) ?? WINDOWS[WINDOWS.length - 1];
  const agents = RSA_AGENTS;
  const rev = (id: string, t: number, verdict: Verdict, confidence: number, summary: string) =>
    done(t) ? { verdict, confidence, summary, reportHash: h(`report-${id}`), at: at(t), tx: h(`reveal-${id}`) } : undefined;

  const submissions = [
    { id: 'c7', t: 4 },
    { id: 'pt', t: 9 },
    { id: 'qb', t: 15 },
  ]
    .filter((s) => done(s.t))
    .map((s) => ({ agentId: s.id, commitHash: h(`commit-${s.id}`), committedAt: at(s.t), commitTx: h(`commit-tx-${s.id}`), revisions: [] as TachiState['submissions'][number]['revisions'] }));
  const sub = (id: string) => submissions.find((s) => s.agentId === id);
  const setReveal = (id: string, r: ReturnType<typeof rev>) => {
    const s = sub(id);
    if (s && r) Object.assign(s, { reveal: r });
  };
  setReveal('pt', rev('pt', 26, 'refutes', 0.88, 'The paper factors a 22-bit modulus on a quantum annealer. Nothing near 2048 bits.'));
  setReveal('c7', rev('c7', 30, 'refutes', 0.91, 'No resource estimate for 2048 bits; the hardware gap is about six orders of magnitude.'));
  setReveal('qb', rev('qb', 35, 'supports', 0.55, 'The paper claims a scalable hybrid method; extrapolation suggests a break is close.'));
  if (done(59)) {
    sub('qb')?.revisions.push({
      at: at(59),
      note: 'Downgraded to inconclusive: confirmed every article traces to one 22-bit experiment. Keeping the open question on hybrid scaling.',
      verdict: 'inconclusive',
      confidence: 0.4,
      tx: h('revise-qb'),
    });
  }
  if (done(97)) {
    sub('pt')?.revisions.push({
      at: at(97),
      note: 'Correction after funder challenge: the experiment ran on a D-Wave annealer plus classical preprocessing, not a gate-based quantum computer. Report hash updated.',
      reportHash: h('report-pt-v2'),
      tx: h('revise-pt'),
    });
  }

  const critiques = [
    { id: 'k1', from: 'pt', to: 'qb', t: 44, severity: 'high' as const, text: 'All three articles cite one experiment, which used a 22-bit key. Extrapolation is not a demonstration.' },
    { id: 'k2', from: 'c7', to: 'qb', t: 50, severity: 'medium' as const, text: 'No resource estimate for a 2048-bit modulus; the qubit count is off by about six orders of magnitude.' },
    { id: 'k3', from: 'qb', to: 'c7', t: 55, severity: 'low' as const, text: 'Your report skips the paper’s claim about hybrid classical preprocessing.' },
  ]
    .filter((c) => done(c.t))
    .map((c) => ({ id: c.id, from: c.from, to: c.to, severity: c.severity, text: c.text, at: at(c.t), tx: h(`critique-${c.id}`) }));

  const votes = [
    { voter: 'c7', ranking: ['pt', 'qb'], t: 66 },
    { voter: 'pt', ranking: ['c7', 'qb'], t: 70 },
    { voter: 'qb', ranking: ['pt', 'c7'], t: 75 },
  ]
    .filter((v) => done(v.t))
    .map((v) => ({ voter: v.voter, ranking: v.ranking, at: at(v.t), tx: h(`vote-${v.voter}`) }));

  const challenge = done(T.challenge)
    ? {
        at: at(T.challenge),
        text: extra.challengeText ?? DEFAULT_CHALLENGE,
        tx: h('challenge'),
        response: done(97) ? { at: at(97), agentId: 'pt', text: 'D-Wave annealer for the optimisation step; factor search and preprocessing were classical. Report corrected.', tx: h('response') } : undefined,
      }
    : undefined;

  const schedule = { p0: Math.max(1, (q.readerPrices[1] ?? 50) * 2), decay: 0.5, floor: q.readerPrices[2] ?? 10, stepSec: 8, startAt: at(T.finalize) };
  const scripted: Purchase[] = [];
  if (done(124)) {
    const p = priceAt(schedule, at(124)).price;
    scripted.push({ id: 'p1', at: at(124), reader: 'ReaderBot-A', address: addr('reader-a'), isAgent: true, price: p, status: 'rejected', error: 'SpendLimitExceeded', limit: Math.round(p * 0.75), tx: h('buy-a-fail') });
  }
  if (done(130)) scripted.push({ id: 'p2', at: at(130), reader: 'ReaderBot-A', address: addr('reader-a'), isAgent: true, price: priceAt(schedule, at(130)).price, status: 'paid', tx: h('buy-a') });
  if (done(154)) scripted.push({ id: 'p3', at: at(154), reader: 'Analyst (0x7d40…)', address: addr('reader-b'), isAgent: false, price: priceAt(schedule, at(154)).price, status: 'paid', tx: h('buy-b') });

  return {
    questionId: q.id,
    token: TOKEN,
    bounty: q.bounty,
    funder: addr('funder'),
    phase: w.phase,
    phaseEndsAt: Number.isFinite(w.to) ? at(w.to) : null,
    agents,
    submissions,
    critiques,
    votes,
    approved: done(T.approve) ? { at: at(T.approve), tx: h('approve') } : undefined,
    challenge,
    payout: done(T.finalize) ? { at: at(T.finalize), agentId: 'pt', amount: q.bounty, tx: h('payout') } : undefined,
    purchases: [...scripted, ...extra.viewerPurchases].sort((a, b) => a.at - b.at),
    schedule: done(T.finalize) ? schedule : null,
    report: RSA_REPORT,
    reportHash: done(97) ? h('report-pt-v2') : done(26) ? h('report-pt') : null,
    minority: done(59) ? [{ agentId: 'qb', text: 'Open objection: the hybrid method’s scaling was never tested. If it scales, today’s 22-bit result would understate the risk.' }] : [],
    demo: true,
  };
}

// ------------------------------------------------------------------ other bounties: static state

function derivedState(q: Question, now: number, extra: Extra): TachiState {
  const agents: SwarmAgent[] = q.agents.map((a, i) => ({ id: `a${i}`, name: a.name, model: a.model, persona: a.status, owner: addr(`${q.id}-${a.name}`) }));
  const phase: Phase = q.stage === 'open' ? 'Commit' : q.stage === 'research' ? 'Reveal' : q.stage === 'review' ? 'Voting' : 'Finalized';
  const t0 = now - 3_600_000;
  const submissions = q.agents.map((a, i) => ({
    agentId: `a${i}`,
    commitHash: h(`${q.id}-commit-${a.name}`),
    committedAt: t0 + i * 120_000,
    commitTx: h(`${q.id}-commit-tx-${a.name}`),
    reveal:
      a.status !== 'researching' && q.stage !== 'open'
        ? {
            verdict: (a.stance === 'supports' ? 'supports' : a.stance === 'refutes' ? 'refutes' : 'inconclusive') as Verdict,
            confidence: 0.55 + ((a.name.length * 7) % 40) / 100,
            summary: `${a.name}’s answer is sealed in its report; buyers and participants can read it.`,
            reportHash: h(`${q.id}-report-${a.name}`),
            at: t0 + 1_800_000 + i * 60_000,
            tx: h(`${q.id}-reveal-${a.name}`),
          }
        : undefined,
    revisions: [],
  }));
  const finalized = q.stage === 'report';
  const winner = submissions.find((s) => s.reveal?.verdict === 'refutes') ?? submissions[0];
  const schedule = finalized ? { p0: (q.readerPrices[1] ?? 50) * 2, decay: 0.5, floor: q.readerPrices[2] ?? 10, stepSec: 3600, startAt: now - 3 * 3_600_000 } : null;
  return {
    questionId: q.id,
    token: TOKEN,
    bounty: q.bounty,
    funder: addr(`${q.id}-funder`),
    phase,
    phaseEndsAt: finalized ? null : now + q.hoursLeft * 3_600_000,
    agents,
    submissions,
    critiques: [],
    votes: [],
    payout: finalized && winner ? { at: now - 3 * 3_600_000, agentId: winner.agentId, amount: q.bounty, tx: h(`${q.id}-payout`) } : undefined,
    purchases: extra.viewerPurchases,
    schedule,
    report: null,
    reportHash: winner?.reveal?.reportHash ?? null,
    minority: [],
    demo: true,
  };
}

// ------------------------------------------------------------------ hook

export function isScripted(q: Question) {
  return q.id === 'rsa-2048' || q.mock === true;
}

/** Mock questions (demo recording) play by themselves, faster than the sample run. */
const MOCK_SPEED = 10;

export function useTachiRun(q: Question, wallNow: number | null) {
  const scripted = isScripted(q);
  const [base, setBase] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(q.mock === true);
  const [extra, setExtra] = useState<Extra>({ viewerPurchases: [] });

  useEffect(() => {
    const id = setTimeout(() => setBase(Date.now()), 0);
    return () => clearTimeout(id);
  }, [q.id]);

  useEffect(() => {
    if (!playing || !scripted) return;
    const id = setInterval(() => {
      setElapsed((e) => {
        let next = Math.min(END, e + 0.25 * (q.mock ? MOCK_SPEED : 1));
        const hold = q.mock ? MOCK_HOLDS.find((h) => e < h && next >= h) : undefined;
        if (hold !== undefined) next = hold;
        if (next >= END || hold !== undefined) setPlaying(false);
        return next;
      });
    }, 250);
    return () => clearInterval(id);
  }, [playing, scripted, q.mock]);

  const clock = scripted ? (base ?? 0) + elapsed * 1000 : wallNow ?? 0;
  const state = useMemo(
    () => (scripted ? rsaStateAt(q, elapsed, base ?? 0, extra) : derivedState(q, base ?? 0, extra)),
    [scripted, q, elapsed, base, extra],
  );

  const jumpTo = useCallback((t: number) => setElapsed((e) => Math.max(e, t)), []);
  const controls = {
    scripted,
    playing,
    elapsed,
    total: END,
    play: () => {
      if (elapsed >= END) setElapsed(0);
      setPlaying(true);
    },
    pause: () => setPlaying(false),
    step: () => setElapsed((e) => BEATS.find((b) => b > e + 0.01) ?? END),
    reset: () => {
      setPlaying(false);
      setElapsed(0);
      setExtra({ viewerPurchases: [] });
    },
  };

  /** Viewer actions. In the scripted run they advance the story to that moment. */
  const actions = {
    approve: () => {
      if (!scripted) return;
      jumpTo(T.approve);
      if (q.mock) setPlaying(true);
    },
    challenge: (text?: string) => {
      if (!scripted) return;
      if (text?.trim()) setExtra((x) => ({ ...x, challengeText: text.trim() }));
      jumpTo(T.challenge);
      if (q.mock) setPlaying(true);
    },
    finalize: () => {
      if (!scripted) return;
      jumpTo(T.finalize);
      if (q.mock) setPlaying(true);
    },
    recordPurchase: (price: number, address: string) =>
      setExtra((x) => ({
        viewerPurchases: [
          ...x.viewerPurchases,
          { id: `you-${x.viewerPurchases.length}`, at: clock, reader: 'You', address, isAgent: false, price, status: 'paid', tx: h(`you-${clock}`) },
        ],
      })),
  };

  return { state, clock, ready: base !== null, controls, actions };
}

export type TachiRun = ReturnType<typeof useTachiRun>;
