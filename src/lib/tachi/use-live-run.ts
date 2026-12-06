'use client';
/**
 * Live data for the Tachi workflow components and the market board.
 *
 * `useLiveRun(q, wallNow)` returns the shape `TachiWorkflow` gets from the demo's `useTachiRun`
 * ({ state, clock, ready, controls, actions }) plus `live`: the viewer's on-chain role and the real
 * transaction flows (approve / challenge / finalize / x402 purchase). It reads through
 * `ParallaxProvider` + `useQuestion` (polled every 5 s) and maps with `live-adapter.ts`. Transaction
 * hashes, vote times and the purchase list come from the event logs (`useQuestionEvents`, every 10 s).
 *
 * `useLiveQuestions()` lists the on-chain questions as board rows.
 *
 * The signing key is the browser key from /playground (localStorage "tachi.secretKey");
 * without it everything is read-only.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import type { Hex } from 'viem';
import { useChainNow, useParallax } from '@/components/parallax-app/ParallaxProvider';
import { useTxFlow, type FlowStep } from '@/components/parallax-app/TxFlow';
import { useAsyncData } from '@/components/parallax-app/useAsyncData';
import { useQuestionEvents } from '@/components/parallax-app/useEvents';
import { useDocuments, useQuestion, type DocState } from '@/components/parallax-app/useQuestion';
import type { TxStep } from '@/components/tachi/TxSteps';
import type { Question } from '@/lib/parallax-data';
import { explorerTx } from '@/lib/parallax/config';
import type { ParallaxEvent, RefusedPurchase } from '@/lib/parallax/events';
import type {
  AgentRecord,
  AssembledReport,
  ChallengeDoc,
  CriteriaDoc,
  CritiqueDoc,
  ParallaxNetwork,
  SubmissionReport,
  X402Requirement,
} from '@/lib/parallax/types';
import { LIVE_TOKEN, pusd, toBoardQuestion, toTachiState, viewerAgentId, viewerRole } from './live-adapter';
import type { Purchase, Role, TachiState } from './view-types';

export interface LiveBindings {
  network: ParallaxNetwork;
  questionId: string;
  /** The browser key's EVM address; undefined = read-only. */
  address?: string;
  canSign: boolean;
  role: Role;
  /** The agent in this question that the viewer operates or owns. */
  myAgentId?: string;
  /** Participant, buyer, or the report was just bought in this session. */
  hasAccess: boolean;
  /** The funder's window has lapsed: anyone may call finalize(). */
  finalizeDue: boolean;
  actionSteps: TxStep[];
  actionRunning: boolean;
  buySteps: TxStep[];
  buyRunning: boolean;
  approve: () => void;
  challenge: (reason: string) => void;
  finalize: () => void;
  /** x402 purchase; `maxPrice` (pUSD) aborts before paying when the quoted price is higher. */
  buy: (maxPrice?: number) => void;
  /** Why the full report text is not shown yet (loading, not final, or an error). */
  reportNote: string | null;
  /** Last polling error, if the chain could not be read. */
  error: string | null;
  /** This question's event logs (null until read), for the on-chain record. */
  events: ParallaxEvent[] | null;
  /** agentId → AgentRegistered event (owner, operator, registration tx). */
  registrations: Map<string, ParallaxEvent>;
  /** Refused (reverted) purchases of this question, found from the buyers' transactions. */
  refused: RefusedPurchase[];
  /** Last event-log read error. */
  eventsError: string | null;
}

const STATUS: Record<FlowStep['status'], TxStep['status']> = { pending: 'todo', running: 'active', done: 'done', skipped: 'done', error: 'failed' };

function toTxSteps(steps: FlowStep[], network: ParallaxNetwork): TxStep[] {
  return steps.map((s) => ({
    label: s.label,
    detail: s.note ?? (s.status === 'skipped' ? 'not needed' : s.status === 'running' ? 'Waiting for the next Tachi block…' : undefined),
    status: STATUS[s.status],
    tx: s.tx?.hash,
    url: s.tx ? (s.tx.explorerUrl ?? explorerTx(network, s.tx.hash) ?? undefined) : undefined,
    error: s.error,
  }));
}

function docsByHash<T>(docs: Record<string, DocState<T>>): Record<string, T | null> {
  return Object.fromEntries(Object.entries(docs).map(([hash, d]) => [hash, d.doc]));
}

const noop = () => {};
const LIVE_CONTROLS = { scripted: false, playing: false, elapsed: 0, total: 0, play: noop, pause: noop, step: noop, reset: noop };

export function useLiveRun(q: Question, wallNow: number | null) {
  const { client, http, signer, address, network, refreshBalance } = useParallax();
  const chainNow = useChainNow();
  const questionId = q.live?.questionId ?? null;
  const id = useMemo(() => (questionId && /^\d+$/.test(questionId) ? BigInt(questionId) : null), [questionId]);
  const { data: s, error, refresh } = useQuestion(id);
  const logs = useQuestionEvents(id === null ? null : id.toString());

  const actionFlow = useTxFlow();
  const buyFlow = useTxFlow();
  const scope = `${network}:${questionId}:${address ?? '-'}`;
  const [bought, setBought] = useState<{ scope: string; report: AssembledReport; purchase: Purchase } | null>(null);
  const mine = bought && bought.scope === scope ? bought : null;

  const canRead = Boolean(s?.viewer && (s.viewer.isParticipant || s.viewer.hasAccess));
  const finalized = Boolean(s?.q.finalized);

  // Participants and buyers read the assembled report straight from the report server once it exists.
  const fetched = useAsyncData<AssembledReport>(canRead && finalized && questionId ? `${scope}:report` : null, () => http.getReport(questionId!));
  const assembled = mine?.report ?? fetched.data;

  // Readers also fetch the individual documents after finalization: the assembled report keeps only
  // each agent's latest version, and the discussion view needs the first reveal and every revision.
  const wantDocs = canRead;
  const idText = questionId ?? '0';
  // Latest reports, plus earlier versions named by Revealed / Revised / ChallengeResponded logs.
  const reportRefs = useMemo(() => {
    const refs = s ? s.submissions.filter((x) => x.revealed).map((x) => ({ hash: x.reportHash, uri: x.reportURI })) : [];
    for (const e of logs.events ?? []) {
      if ((e.kind === 'Revealed' || e.kind === 'Revised' || e.kind === 'ChallengeResponded') && e.hash && !refs.some((r) => r.hash.toLowerCase() === e.hash!.toLowerCase())) {
        refs.push({ hash: e.hash, uri: e.uri ?? '' });
      }
    }
    return refs;
  }, [s, logs.events]);
  const reportDocs = useDocuments<SubmissionReport>(reportRefs, idText, wantDocs);
  const critiqueDocs = useDocuments<CritiqueDoc>(s ? s.critiques.map((c) => ({ hash: c.critiqueHash, uri: c.critiqueURI })) : [], idText, wantDocs);
  const challengeDocs = useDocuments<ChallengeDoc>(s && s.q.challenged ? [{ hash: s.q.challengeHash, uri: s.q.challengeURI }] : [], idText, wantDocs);

  const state: TachiState | null = useMemo(() => {
    if (!s) return null;
    return toTachiState(
      s,
      {
        reports: docsByHash(reportDocs),
        critiques: docsByHash(critiqueDocs),
        challenge: challengeDocs[s.q.challengeHash.toLowerCase()]?.doc ?? null,
        assembled,
      },
      {
        viewerPurchases: mine ? [mine.purchase] : [],
        events: logs.events ?? undefined,
        refused: logs.refused,
        agentNames: Object.fromEntries([...logs.agents].map(([agentId, e]) => [agentId, e.name ?? ''])),
        viewer: address ?? undefined,
      },
    );
  }, [s, reportDocs, critiqueDocs, challengeDocs, assembled, mine, logs, address]);

  const clock = chainNow !== null ? chainNow * 1000 : (wallNow ?? 0);

  const { run: runAction } = actionFlow;
  const { runManual: runBuy } = buyFlow;
  const leader = s?.tally?.leader ?? 0;

  const approve = useCallback(async () => {
    if (!client || !signer || id === null) return;
    if (await runAction([{ label: `Approve the winner and pay the bounty · approve(#${id})`, run: async () => ({ tx: await client.approve(id) }) }])) refresh();
  }, [client, signer, id, runAction, refresh]);

  const challenge = useCallback(
    async (reason: string) => {
      if (!client || !signer || id === null || !reason.trim()) return;
      const doc: ChallengeDoc = {
        kind: 'parallax.challenge',
        version: 1,
        questionId: id.toString(),
        targetIndex: leader,
        reason: reason.trim(),
        requestedCorrections: [],
        createdAt: new Date().toISOString(),
      };
      let uploaded: { hash: Hex; uri: string } | null = null;
      const ok = await runAction([
        {
          label: 'Publish the challenge document',
          run: async () => {
            uploaded = await http.uploadDocument(doc);
            return { note: `hash ${uploaded.hash.slice(0, 18)}…` };
          },
        },
        {
          label: `Record the challenge on-chain · challenge(#${id})`,
          run: async () => {
            if (!uploaded) throw new Error('challenge document missing');
            return { tx: await client.challenge(id, uploaded.hash, uploaded.uri) };
          },
        },
      ]);
      if (ok) refresh();
    },
    [client, signer, http, id, leader, runAction, refresh],
  );

  const finalize = useCallback(async () => {
    if (!client || !signer || id === null) return;
    if (await runAction([{ label: `Finalize and pay out · finalize(#${id})`, run: async () => ({ tx: await client.finalize(id) }) }])) refresh();
  }, [client, signer, id, runAction, refresh]);

  const buy = useCallback(
    async (maxPrice?: number) => {
      if (!client || !signer || !address || !questionId) return;
      let paid: { price: number; tx: string } | null = null;
      await runBuy(
        ['Request the report · GET → 402 Payment Required', `Approve ${LIVE_TOKEN} for ReportAccess`, 'Pay on-chain · ReportAccess.buy', 'Retry with the payment receipt · X-PAYMENT'],
        async (ctl) => {
          ctl.begin(0);
          const report = await http.getReport(questionId, {
            pay: async (req: X402Requirement) => {
              const amount = BigInt(req.maxAmountRequired);
              const price = pusd(amount);
              if (maxPrice !== undefined && maxPrice > 0 && price > maxPrice) {
                throw new Error(`Price ${price} ${LIVE_TOKEN} is above your max of ${maxPrice} ${LIVE_TOKEN}. Nothing was paid.`);
              }
              ctl.done(0, { note: `price ${price} ${LIVE_TOKEN}` });
              ctl.begin(1);
              const approval = await client.ensureAllowance(req.payTo, amount);
              ctl.done(1, approval ? { tx: approval } : { skipped: true, note: 'allowance already sufficient' });
              ctl.begin(2);
              const tx = await client.buyReport(BigInt(req.extra.questionId), amount);
              ctl.done(2, { tx });
              paid = { price, tx: tx.hash };
              ctl.begin(3);
              return tx.hash;
            },
          });
          const p = paid as { price: number; tx: string } | null;
          if (p) ctl.done(3, { note: '200 OK · report unlocked' });
          else {
            ctl.done(0, { skipped: true, note: 'you already have access' });
            for (const i of [1, 2, 3]) ctl.done(i, { skipped: true });
          }
          setBought({
            scope,
            report,
            purchase: { id: `you-${p?.tx ?? 'access'}`, at: Date.now(), reader: 'You', address, isAgent: false, price: p?.price ?? 0, status: 'paid', tx: p?.tx ?? '' },
          });
        },
      );
      refresh();
      refreshBalance();
    },
    [client, signer, address, http, questionId, scope, runBuy, refresh, refreshBalance],
  );

  const finalizeAt = s ? (s.q.challenged ? s.q.correctionDeadline : s.q.params.signoffDeadline) : null;
  const finalizeDue = Boolean(s && !s.q.finalized && !s.q.cancelled && chainNow !== null && finalizeAt !== null && chainNow >= Number(finalizeAt));
  const hasAccess = canRead || mine !== null;

  const reportNote = assembled
    ? null
    : !s
      ? null
      : !finalized
        ? 'The assembled report is published when the question is finalized.'
        : fetched.error
          ? `Could not load the report: ${fetched.error}`
          : hasAccess
            ? 'Loading the report from the report server…'
            : null;

  const live: LiveBindings = {
    network,
    questionId: idText,
    address: address ?? undefined,
    canSign: Boolean(client && signer),
    role: s ? viewerRole(s) : 'observer',
    myAgentId: s ? viewerAgentId(s) : undefined,
    hasAccess,
    finalizeDue,
    actionSteps: useMemo(() => toTxSteps(actionFlow.steps, network), [actionFlow.steps, network]),
    actionRunning: actionFlow.running,
    buySteps: useMemo(() => toTxSteps(buyFlow.steps, network), [buyFlow.steps, network]),
    buyRunning: buyFlow.running,
    approve,
    challenge,
    finalize,
    buy,
    reportNote,
    error,
    events: logs.events,
    registrations: logs.agents,
    refused: logs.refused,
    eventsError: logs.error,
  };

  // Same keys as the demo's ViewerActions; the components call `live.*` for real transactions.
  const actions = { approve, challenge: noop, finalize, recordPurchase: noop as (price: number, address: string) => void };

  return { state, clock, ready: state !== null, controls: LIVE_CONTROLS, actions, live };
}

export type LiveRun = ReturnType<typeof useLiveRun>;

// ── market board ──────────────────────────────────────────────────────────────

/**
 * On-chain questions as board rows (newest first), re-read every 15 s. Cancelled questions are left out.
 * `owned` maps a row id to true when the browser wallet can read that question's report
 * (funder, revealed agent or buyer: ReportAccess.hasAccess or ResearchMarket.isParticipant).
 */
export function useLiveQuestions() {
  const { client, http, network, deployment, address } = useParallax();
  const agentCache = useRef(new Map<string, AgentRecord>());
  const criteriaCache = useRef(new Map<string, CriteriaDoc>());
  const key = client && deployment ? `${network}:${deployment.contracts.market}:board` : null;

  // `address` is read inside the fetcher (useAsyncData always calls the latest one), so a newly
  // connected wallet shows up at the next poll without resetting the board.
  const res = useAsyncData<{ rows: Question[]; owned: Record<string, boolean> }>(
    key,
    async () => {
      const all = (await client!.listQuestions()).filter((q) => !q.cancelled);
      const owned: Record<string, boolean> = {};
      const rows = await Promise.all(
        all.map(async (q) => {
          const [phase, submissions, price, access] = await Promise.all([
            client!.currentPhase(q.id),
            client!.getSubmissions(q.id),
            q.finalized ? client!.priceOf(q.id).catch(() => null) : Promise.resolve(null),
            q.finalized && address
              ? Promise.all([client!.hasAccess(q.id, address), client!.isParticipant(q.id, address)]).catch(() => [false, false])
              : Promise.resolve([false, false]),
          ]);
          const agents = agentCache.current;
          const missing = [...new Set(submissions.map((x) => x.agentId.toString()))].filter((a) => !agents.has(a));
          const recs = await Promise.all(missing.map((a) => client!.getAgent(BigInt(a)).catch(() => null)));
          recs.forEach((rec, i) => rec && agents.set(missing[i], rec));

          // Criteria documents are public; a failed fetch just leaves the lists empty.
          const hash = q.params.criteriaHash.toLowerCase();
          if (!criteriaCache.current.has(hash)) {
            const doc = await http.getDocument<CriteriaDoc>(q.params.criteriaURI || hash, q.id.toString()).catch(() => null);
            if (doc) criteriaCache.current.set(hash, doc);
          }
          const row = toBoardQuestion({ network, q, phase, submissions, agents: Object.fromEntries(agents), price, criteria: criteriaCache.current.get(hash) ?? null });
          if (access[0] || access[1]) owned[row.id] = true;
          return row;
        }),
      );
      return { rows: rows.sort((a, b) => Number(b.live!.questionId) - Number(a.live!.questionId)), owned };
    },
    15_000,
  );

  return { questions: res.data?.rows ?? EMPTY, owned: res.data?.owned ?? NONE, loading: res.loading, error: res.error, network, connected: key !== null };
}

const EMPTY: Question[] = [];
const NONE: Record<string, boolean> = {};
