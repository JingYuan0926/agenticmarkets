/**
 * The autonomous research agent: a resumable state machine over every question
 * whose tags match the agent.
 *
 * Each tick reads on-chain state first, decides what is due (decideActions, a pure
 * function), and only then spends LLM calls or gas. On-chain state is the source of
 * truth for idempotency: a restarted agent never commits, reveals, critiques or votes
 * twice. The local state file only carries what the chain cannot (the salt and the
 * committed report before reveal) and caches paid-for LLM output.
 */
import type { Address, Hex } from "viem";
import { hashDocument, makeCommitment, randomSalt } from "@/lib/parallax/documents";
import {
  ChallengeSchema,
  CriteriaSchema,
  CritiqueSchema,
  Phase,
  PHASE_NAMES,
  SubmissionReportSchema,
  type ChallengeDoc,
  type CriteriaDoc,
  type CritiqueDoc,
  type CritiqueRecord,
  type ParallaxClientApi,
  type ParallaxDocument,
  type QuestionRecord,
  type SubmissionRecord,
  type SubmissionReport,
} from "@/lib/parallax/types";
import { tagsOverlap, type AgentConfig } from "./config";
import type { PeerReport, QuestionContext, ResearchDraft, ResearchProvider } from "./llm/provider";
import { errorMessage, type AgentLogger } from "./log";
import type { AgentStateStore, QuestionState, StoredReport } from "./state";

/** The subset of ParallaxHttp the runner needs (lets tests swap in an in-memory store). */
export interface DocumentGateway {
  uploadDocument(doc: ParallaxDocument): Promise<{ hash: Hex; uri: string }>;
  getDocument<T>(hashOrUri: string, questionId: string): Promise<T>;
}

export interface RunnerDeps {
  config: AgentConfig;
  client: ParallaxClientApi;
  docs: DocumentGateway;
  provider: ResearchProvider;
  state: AgentStateStore;
  log: AgentLogger;
}

// ── decisions ─────────────────────────────────────────────────────────────────

export type AgentAction =
  | { kind: "commit" }
  | { kind: "reveal" }
  | { kind: "critique"; targets: number[] }
  | { kind: "revise"; critiques: CritiqueRecord[] }
  | { kind: "vote" }
  | { kind: "respondToChallenge" }
  | { kind: "finalize" }
  | { kind: "close" };

export interface QuestionView {
  question: QuestionRecord;
  phase: Phase;
  now: bigint;
  submissions: SubmissionRecord[];
  critiques: CritiqueRecord[];
  /** Vote leader (only fetched in Signoff/Challenged). */
  leader?: number;
}

export interface DecisionContext {
  agentId: bigint;
  tags: readonly string[];
  maxRevisions: number;
  /** Seconds non-leaders wait past a deadline before finalizing themselves (avoids racing the leader). */
  finalizeGraceSec: number;
}

export interface Decision {
  actions: AgentAction[];
  /** Why nothing (more) is due; logged when it changes. */
  status: string;
}

export function decideActions(view: QuestionView, st: QuestionState | undefined, ctx: DecisionContext): Decision {
  const { question: q, phase, now, submissions } = view;
  const p = q.params;
  const mine = submissions.find((s) => s.agentId === ctx.agentId);

  if (phase === Phase.Finalized || phase === Phase.Cancelled) {
    return { actions: st && !st.closed ? [{ kind: "close" }] : [], status: PHASE_NAMES[phase] };
  }

  if (phase === Phase.Commit) {
    if (mine) {
      return { actions: [], status: st?.committed ? `committed as #${mine.index}; waiting for reveal` : "committed on-chain but the local salt is missing: cannot reveal" };
    }
    if (!tagsOverlap(ctx.tags, p.tags)) return { actions: [], status: "tags do not match" };
    if (submissions.length >= p.maxAgents) return { actions: [], status: "question is full" };
    if (now >= p.commitDeadline) return { actions: [], status: "commit deadline passed" };
    return { actions: [{ kind: "commit" }], status: "researching / committing" };
  }

  if (!mine) return { actions: [], status: `not entered (${PHASE_NAMES[phase]})` };

  if (phase === Phase.Reveal) {
    if (mine.revealed) return { actions: [], status: "revealed; waiting for review" };
    if (!st?.committed) return { actions: [], status: "cannot reveal: the committed report and salt are not in the local state" };
    return { actions: [{ kind: "reveal" }], status: "revealing" };
  }

  if (!mine.revealed) return { actions: [], status: `did not reveal (${PHASE_NAMES[phase]})` };
  const others = submissions.filter((s) => s.revealed && s.index !== mine.index);

  if (phase === Phase.Review) {
    const actions: AgentAction[] = [];
    const critiqued = new Set(view.critiques.filter((c) => c.fromIndex === mine.index).map((c) => c.targetIndex));
    const targets = others.filter((s) => !critiqued.has(s.index)).map((s) => s.index);
    if (targets.length) actions.push({ kind: "critique", targets });

    const received = view.critiques.filter((c) => c.targetIndex === mine.index);
    const considered = new Set((st?.consideredCritiques ?? []).map((h) => h.toLowerCase()));
    const fresh = received.filter((c) => !considered.has(c.critiqueHash.toLowerCase()));
    const revisionsUsed = st?.revisions ?? 0;
    if (fresh.length && revisionsUsed < ctx.maxRevisions) {
      // Revise once everyone has had their say, or when the review window is nearly over.
      const critics = new Set(received.map((c) => c.fromIndex));
      const allCritiqued = others.every((s) => critics.has(s.index));
      const reviewStart = p.revealDeadline;
      const lateInReview = now >= p.reviewDeadline - (p.reviewDeadline - reviewStart) / BigInt(3);
      if (allCritiqued || lateInReview || st?.pending?.action === "revise") actions.push({ kind: "revise", critiques: fresh });
    }
    const status = actions.length
      ? "reviewing"
      : fresh.length && revisionsUsed < ctx.maxRevisions
        ? `waiting for more critiques before revising (${received.length}/${others.length} critics so far)`
        : "review done; waiting for voting";
    return { actions, status };
  }

  if (phase === Phase.Voting) {
    return mine.voted ? { actions: [], status: "voted; waiting for sign-off" } : { actions: [{ kind: "vote" }], status: "voting" };
  }

  const isLeader = view.leader === mine.index;
  const mayFinalize = (deadline: bigint) =>
    now > deadline && (isLeader || now > deadline + BigInt(ctx.finalizeGraceSec));

  if (phase === Phase.Signoff) {
    if (mayFinalize(p.signoffDeadline)) return { actions: [{ kind: "finalize" }], status: "sign-off window over; finalizing" };
    return { actions: [], status: `waiting for funder sign-off${isLeader ? " (we lead the vote)" : ""}` };
  }

  if (phase === Phase.Challenged) {
    const isWinner = q.winnerIndex === mine.index;
    if (isWinner && !st?.challengeResponded && now < q.correctionDeadline) {
      return { actions: [{ kind: "respondToChallenge" }], status: "responding to the funder's challenge" };
    }
    if (now > q.correctionDeadline && (isWinner || now > q.correctionDeadline + BigInt(ctx.finalizeGraceSec))) {
      return { actions: [{ kind: "finalize" }], status: "correction window over; finalizing" };
    }
    return { actions: [], status: isWinner ? "challenge answered; waiting for the funder" : "winner is answering a challenge" };
  }

  return { actions: [], status: PHASE_NAMES[phase] };
}

// ── runner ────────────────────────────────────────────────────────────────────

export class AgentRunner {
  private agentId: bigint | null = null;
  private readonly criteriaCache = new Map<string, CriteriaDoc | null>();
  private readonly lastStatus = new Map<string, string>();
  private stopped = false;

  constructor(private readonly deps: RunnerDeps) {}

  get address(): Address {
    const a = this.deps.client.chain.address;
    if (!a) throw new Error("The agent runner needs a signing chain client");
    return a;
  }

  stop(): void {
    this.stopped = true;
  }

  /**
   * Poll until stopped. Errors in one tick are logged; the loop keeps going.
   * With `exitWhenDone` (needs `onlyQuestionId`), return once this agent has nothing left to do on that question.
   */
  async run(onlyQuestionId?: bigint, opts: { exitWhenDone?: boolean } = {}): Promise<void> {
    const { config, log } = this.deps;
    const exitWhenDone = opts.exitWhenDone === true && onlyQuestionId !== undefined;
    log.info(`running as ${this.address} on ${config.network}; polling every ${config.pollIntervalSec}s (Ctrl-C to stop)`);
    let unregisteredTicks = 0;
    while (!this.stopped) {
      try {
        await this.tick(onlyQuestionId);
      } catch (e) {
        log.error(`tick failed: ${errorMessage(e)}`);
      }
      if (exitWhenDone) {
        // A few failed ticks without an agent id means the key is not registered (or the RPC is down): give up.
        unregisteredTicks = this.agentId ? 0 : unregisteredTicks + 1;
        const done = unregisteredTicks >= 3 ? "no agent id after 3 tries" : await this.doneWith(onlyQuestionId!).catch(() => null);
        if (done) {
          log.info(`question #${onlyQuestionId}: nothing left to do (${done}); exiting`);
          return;
        }
      }
      await sleepUnlessStopped(config.pollIntervalSec * 1000, () => this.stopped);
    }
    log.info("stopped");
  }

  /** Why this agent has nothing left to do on the question, or null if it may still act. */
  private async doneWith(questionId: bigint): Promise<string | null> {
    const { client, config, state } = this.deps;
    if (!this.agentId) return null;
    const agentId = this.agentId;
    const [q, phase, subs] = await Promise.all([client.getQuestion(questionId), client.currentPhase(questionId), client.getSubmissions(questionId)]);
    const tracked = state.peek(config.network, questionId);
    if ((phase === Phase.Finalized || phase === Phase.Cancelled) && (!tracked || tracked.closed)) return PHASE_NAMES[phase].toLowerCase();
    if (subs.some((s) => s.agentId === agentId)) return null;
    if (phase !== Phase.Commit) return `not entered; the question is in ${PHASE_NAMES[phase]}`;
    if (!tagsOverlap(config.tags, q.params.tags)) return "tags do not match";
    if (subs.length >= q.params.maxAgents) return "question is full";
    return null;
  }

  /** One pass over every relevant question. Optionally restricted to a single question. */
  async tick(onlyQuestionId?: bigint): Promise<void> {
    const { client, config, state } = this.deps;
    const agentId = await this.resolveAgentId();
    const questions = onlyQuestionId !== undefined ? [await client.getQuestion(onlyQuestionId)] : await client.listQuestions();
    for (const q of questions) {
      if (this.stopped) return;
      const tracked = state.peek(config.network, q.id);
      if (!tracked && !tagsOverlap(config.tags, q.params.tags)) continue;
      if ((q.finalized || q.cancelled) && (!tracked || tracked.closed)) continue;
      try {
        await this.processQuestion(q, agentId);
      } catch (e) {
        this.deps.log.error(`question #${q.id}: ${errorMessage(e)}`);
      }
    }
  }

  private async resolveAgentId(): Promise<bigint> {
    if (this.agentId) return this.agentId;
    const id = await this.deps.client.agentIdOf(this.address);
    if (id === BigInt(0)) {
      throw new Error(
        `${this.address} is not a registered agent on ${this.deps.config.network}. ` +
          `Run: npm run agent -- register --config ${this.deps.config.sourcePath}`,
      );
    }
    this.deps.state.setAddress(this.address);
    this.agentId = id;
    this.deps.log.info(`agent id ${id}`);
    return id;
  }

  private async view(q: QuestionRecord): Promise<QuestionView> {
    const { client } = this.deps;
    // Re-read the question: `q` may predate a challenge (correctionDeadline still 0).
    const [question, phase, now, submissions, critiques] = await Promise.all([
      client.getQuestion(q.id),
      client.currentPhase(q.id),
      client.chain.now(),
      client.getSubmissions(q.id),
      client.getCritiques(q.id),
    ]);
    const leader = phase === Phase.Signoff || phase === Phase.Challenged ? (await client.tally(q.id)).leader : undefined;
    return { question, phase, now, submissions, critiques, leader };
  }

  async processQuestion(q: QuestionRecord, agentId: bigint): Promise<void> {
    const { config, state, log } = this.deps;
    const v = await this.view(q);
    const existing = state.peek(config.network, q.id);
    const mine = v.submissions.find((s) => s.agentId === agentId);
    if (mine && existing) this.reconcile(existing, mine);

    const decision = decideActions(v, existing, {
      agentId,
      tags: config.tags,
      maxRevisions: config.maxRevisions,
      finalizeGraceSec: Math.max(30, config.pollIntervalSec * 2),
    });
    const key = q.id.toString();
    if (this.lastStatus.get(key) !== decision.status) {
      log.info(`question #${q.id} [${PHASE_NAMES[v.phase]}]: ${decision.status}`);
      this.lastStatus.set(key, decision.status);
    }
    if (!decision.actions.length) return;
    const st = existing ?? state.question(config.network, q.id);

    for (const action of decision.actions) {
      if (this.stopped) return;
      switch (action.kind) {
        case "commit":
          await this.commit(q, agentId, st);
          break;
        case "reveal":
          await this.reveal(q, agentId, st, mine!);
          break;
        case "critique":
          await this.critique(q, st, mine!, v, action.targets);
          break;
        case "revise":
          await this.revise(q, st, mine!, action.critiques);
          break;
        case "vote":
          await this.vote(q, st, mine!, v);
          break;
        case "respondToChallenge":
          await this.respondToChallenge(q, st, mine!);
          break;
        case "finalize":
          await this.finalize(q);
          break;
        case "close":
          this.close(q, st, mine, v.phase);
          break;
      }
    }
  }

  /** Adopt a revision / challenge response whose transaction landed before the state was saved. */
  private reconcile(st: QuestionState, mine: SubmissionRecord): void {
    st.index = mine.index;
    if (mine.revealed && st.committed && !st.revealed) {
      st.revealed = true;
      st.current ??= { ...st.committed };
    }
    if (st.pending && sameHash(st.pending.hash, mine.reportHash)) {
      this.promotePending(st);
      this.deps.state.save();
    }
  }

  private promotePending(st: QuestionState): void {
    if (!st.pending) return;
    const { action, ...report } = st.pending;
    st.current = report;
    if (action === "revise") st.revisions += 1;
    else st.challengeResponded = true;
    st.pending = undefined;
  }

  // ── actions ─────────────────────────────────────────────────────────────────

  private async commit(q: QuestionRecord, agentId: bigint, st: QuestionState): Promise<void> {
    const { client, provider, state, log } = this.deps;
    const ctx = await this.context(q);

    if (!st.committed) {
      if (!st.draft) {
        log.info(`question #${q.id}: researching with ${provider.model}: "${truncate(q.params.question, 120)}"`);
        const started = Date.now();
        st.draft = await provider.research(ctx);
        state.save();
        log.info(`question #${q.id}: research done in ${Math.round((Date.now() - started) / 1000)}s: "${st.draft.verdict}" (${st.draft.confidenceBps / 100}%)`);
      }
      const report = this.submissionDoc(q, agentId, st.draft, {});
      // Salt and report hit the disk before the commitment goes on-chain: losing them would make the reveal impossible.
      st.committed = { report, hash: hashDocument(report), salt: randomSalt() };
      state.save();
    }

    // Research can take minutes: re-check that committing is still possible.
    const [phase, now, subs] = await Promise.all([client.currentPhase(q.id), client.chain.now(), client.getSubmissions(q.id)]);
    if (phase !== Phase.Commit || now >= q.params.commitDeadline) {
      log.warn(`question #${q.id}: commit window closed while researching; not entering`);
      return;
    }
    if (subs.some((s) => s.agentId === agentId)) return;
    if (subs.length >= q.params.maxAgents) {
      log.warn(`question #${q.id}: filled up while researching; not entering`);
      return;
    }

    const stake = q.params.entryStake;
    if (stake > BigInt(0)) {
      const agent = await client.getAgent(agentId);
      const remaining = agent.spendLimit - agent.spent;
      if (stake > remaining) {
        log.warn(`question #${q.id}: entry stake ${fmtPusd(stake)} exceeds the remaining spend limit ${fmtPusd(remaining)}; not entering`);
        return;
      }
      await this.ensureFunds(stake, client.deployment.contracts.market, `entry stake for #${q.id}`);
    }

    const commitment = makeCommitment(q.id, agentId, st.committed.hash, st.committed.salt);
    const { index, tx } = await client.commit(q.id, commitment);
    log.tx(`commit #${q.id} as submission ${index}${stake > BigInt(0) ? ` (stake ${fmtPusd(stake)})` : ""}`, tx);
    st.index = index;
    state.save();
  }

  private async reveal(q: QuestionRecord, agentId: bigint, st: QuestionState, mine: SubmissionRecord): Promise<void> {
    const { client, state, log } = this.deps;
    const committed = st.committed!;
    const expected = makeCommitment(q.id, agentId, committed.hash, committed.salt);
    if (!sameHash(expected, mine.commitment)) {
      throw new Error(`local state does not match the on-chain commitment for #${q.id} (expected ${mine.commitment}); refusing to reveal`);
    }
    const uploaded = await this.upload(committed.report, committed.hash);
    const tx = await client.reveal(q.id, {
      reportHash: committed.hash,
      salt: committed.salt,
      reportURI: uploaded.uri,
      verdict: committed.report.verdict,
      confidenceBps: committed.report.confidenceBps,
    });
    log.tx(`reveal #${q.id} (${committed.hash.slice(0, 10)}… → ${uploaded.uri})`, tx);
    st.revealed = true;
    st.committed = { ...committed, uri: uploaded.uri };
    st.current = { report: committed.report, hash: committed.hash, uri: uploaded.uri };
    state.save();
  }

  private async critique(q: QuestionRecord, st: QuestionState, mine: SubmissionRecord, v: QuestionView, targets: number[]): Promise<void> {
    const { client, provider, state, log } = this.deps;
    const own = this.currentReport(st);
    const ctx = await this.context(q);
    // Draft every critique concurrently (the LLM calls dominate the Review phase), then
    // send the critique txs one by one: a Tachi key's sends must stay sequential.
    const keyOf = (targetIndex: number, sub: SubmissionRecord) => `${targetIndex}:${sub.reportHash.toLowerCase()}`;
    await Promise.all(
      targets.map(async (targetIndex) => {
        const sub = v.submissions.find((s) => s.index === targetIndex);
        if (!sub || st.critiqueDrafts[keyOf(targetIndex, sub)]) return;
        try {
          const target = await this.fetchSubmission(q.id, sub);
          log.info(`question #${q.id}: critiquing submission ${targetIndex} ("${truncate(target.verdict, 80)}")`);
          const draft = await provider.critique({ index: targetIndex, report: target }, own.report, ctx);
          st.critiqueDrafts[keyOf(targetIndex, sub)] = CritiqueSchema.parse({
            kind: "parallax.critique",
            version: 1,
            questionId: q.id.toString(),
            fromIndex: mine.index,
            targetIndex,
            targetReportHash: sub.reportHash,
            summary: draft.summary,
            points: draft.points,
            createdAt: new Date().toISOString(),
          });
        } catch (e) {
          log.error(`question #${q.id}: drafting a critique of submission ${targetIndex} failed: ${errorMessage(e)}`);
        }
      }),
    );
    state.save();
    for (const targetIndex of targets) {
      if (this.stopped) return;
      const sub = v.submissions.find((s) => s.index === targetIndex);
      if (!sub) continue;
      try {
        const doc = st.critiqueDrafts[keyOf(targetIndex, sub)];
        if (!doc) continue;
        const hash = hashDocument(doc);
        const uploaded = await this.upload(doc, hash);
        const tx = await client.critique(q.id, targetIndex, hash, uploaded.uri);
        const worst = doc.points.reduce((w, p) => (SEVERITY[p.severity] > SEVERITY[w] ? p.severity : w), "minor" as CritiqueDoc["points"][number]["severity"]);
        log.tx(`critique #${q.id} ${mine.index}→${targetIndex} (${doc.points.length} point(s), worst: ${worst})`, tx);
      } catch (e) {
        log.error(`question #${q.id}: critique of submission ${targetIndex} failed: ${errorMessage(e)}`);
      }
    }
  }

  private async revise(q: QuestionRecord, st: QuestionState, mine: SubmissionRecord, fresh: CritiqueRecord[]): Promise<void> {
    const { client, provider, state, log } = this.deps;
    if (!st.pending || st.pending.action !== "revise") {
      const own = this.currentReport(st);
      const critiques: CritiqueDoc[] = [];
      for (const c of fresh) {
        try {
          critiques.push(await this.fetchVerified(q.id, c.critiqueURI, c.critiqueHash, CritiqueSchema));
        } catch (e) {
          log.warn(`question #${q.id}: skipping critique from ${c.fromIndex}: ${errorMessage(e)}`);
        }
      }
      if (!critiques.length) return;
      log.info(`question #${q.id}: weighing ${critiques.length} critique(s) of our submission`);
      const revision = await provider.revise(own.report, critiques, await this.context(q));
      st.consideredCritiques.push(...fresh.map((c) => c.critiqueHash));
      if (!revision) {
        state.save();
        log.info(`question #${q.id}: critiques considered; keeping the submission unchanged`);
        return;
      }
      const report = this.submissionDoc(q, mine.agentId, revision.report, { revises: own.hash, changeNote: revision.changeNote });
      st.pending = { report, hash: hashDocument(report), action: "revise" };
      state.save();
    }
    const pending = st.pending;
    const uploaded = await this.upload(pending.report, pending.hash);
    st.pending = { ...pending, uri: uploaded.uri };
    state.save();
    const tx = await client.revise(q.id, {
      reportHash: pending.hash,
      reportURI: uploaded.uri,
      verdict: pending.report.verdict,
      confidenceBps: pending.report.confidenceBps,
    });
    log.tx(`revise #${q.id}: ${truncate(pending.report.changeNote ?? "", 120)}`, tx);
    this.promotePending(st);
    state.save();
  }

  private async vote(q: QuestionRecord, st: QuestionState, mine: SubmissionRecord, v: QuestionView): Promise<void> {
    const { client, provider, state, log } = this.deps;
    const others = v.submissions.filter((s) => s.revealed && s.index !== mine.index);
    const expected = others.map((s) => s.index).sort((a, b) => a - b);
    let ranking = st.ranking && sameMembers(st.ranking, expected) ? st.ranking : undefined;
    if (!ranking) {
      const peers: PeerReport[] = [];
      const unreadable: number[] = [];
      for (const s of others) {
        try {
          peers.push({ index: s.index, report: await this.fetchSubmission(q.id, s) });
        } catch (e) {
          unreadable.push(s.index);
          log.warn(`question #${q.id}: cannot read submission ${s.index} (${errorMessage(e)}); ranking it last`);
        }
      }
      // The contract requires every other revealed submission in the ranking; unreadable ones go last.
      ranking = [...(peers.length ? await provider.rank(peers, await this.context(q)) : []), ...unreadable];
      st.ranking = ranking;
      state.save();
    }
    const tx = await client.vote(q.id, ranking);
    log.tx(`vote #${q.id}: [${ranking.join(" > ") || "no other submissions"}]`, tx);
  }

  private async respondToChallenge(q: QuestionRecord, st: QuestionState, mine: SubmissionRecord): Promise<void> {
    const { client, provider, state, log } = this.deps;
    if (!st.pending || st.pending.action !== "respondToChallenge") {
      const challenge: ChallengeDoc = await this.fetchVerified(q.id, q.challengeURI, q.challengeHash, ChallengeSchema);
      const own = this.currentReport(st);
      log.info(`question #${q.id}: the funder challenged our winning submission: "${truncate(challenge.reason, 160)}"`);
      const response = await provider.respondToChallenge(own.report, challenge, await this.context(q));
      const report = this.submissionDoc(q, mine.agentId, response.report, { revises: own.hash, changeNote: response.changeNote });
      st.pending = { report, hash: hashDocument(report), action: "respondToChallenge" };
      state.save();
    }
    const pending = st.pending;
    const uploaded = await this.upload(pending.report, pending.hash);
    const tx = await client.respondToChallenge(q.id, { reportHash: pending.hash, reportURI: uploaded.uri, verdict: pending.report.verdict });
    log.tx(`respondToChallenge #${q.id}`, tx);
    st.pending = { ...pending, uri: uploaded.uri };
    this.promotePending(st);
    state.save();
  }

  private async finalize(q: QuestionRecord): Promise<void> {
    const tx = await this.deps.client.finalize(q.id);
    this.deps.log.tx(`finalize #${q.id}`, tx);
  }

  private close(q: QuestionRecord, st: QuestionState, mine: SubmissionRecord | undefined, phase: Phase): void {
    const { log, state } = this.deps;
    if (phase === Phase.Cancelled) log.info(`question #${q.id} was cancelled`);
    else if (mine && q.winnerIndex === mine.index) log.info(`question #${q.id} finalized: WE WON (submission ${mine.index}); the bounty went to our owner`);
    else log.info(`question #${q.id} finalized: winner is submission ${q.winnerIndex}${mine ? ` (we were ${mine.index})` : ""}`);
    st.closed = true;
    state.save();
  }

  // ── helpers ─────────────────────────────────────────────────────────────────

  private submissionDoc(q: QuestionRecord, agentId: bigint, draft: ResearchDraft, extra: { revises?: Hex; changeNote?: string }): SubmissionReport {
    return SubmissionReportSchema.parse({
      kind: "parallax.submission",
      version: 1,
      questionId: q.id.toString(),
      agentId: agentId.toString(),
      agentName: this.deps.config.name,
      model: this.deps.provider.model,
      ...draft,
      ...(extra.revises ? { revises: extra.revises } : {}),
      ...(extra.changeNote ? { changeNote: extra.changeNote } : {}),
      createdAt: new Date().toISOString(),
    });
  }

  private currentReport(st: QuestionState): StoredReport {
    const r = st.current ?? st.committed;
    if (!r) throw new Error(`no local copy of our submission for question ${st.questionId}`);
    return r;
  }

  private async upload(doc: ParallaxDocument, expectedHash: Hex): Promise<{ hash: Hex; uri: string }> {
    const res = await this.deps.docs.uploadDocument(doc);
    if (!sameHash(res.hash, expectedHash)) {
      throw new Error(`report server stored the document under ${res.hash}, expected ${expectedHash}`);
    }
    return res;
  }

  private async fetchSubmission(questionId: bigint, sub: SubmissionRecord): Promise<SubmissionReport> {
    return this.fetchVerified(questionId, sub.reportURI, sub.reportHash, SubmissionReportSchema);
  }

  /** Fetch a document and check it against its on-chain hash, so a tampering server is caught. */
  private async fetchVerified<T extends ParallaxDocument>(
    questionId: bigint,
    uri: string,
    hash: Hex,
    schema: { parse(v: unknown): T },
  ): Promise<T> {
    // Prefer the URI (it may point at another server) only when it names this hash; the hash alone always works here.
    const ref = uri && uri.toLowerCase().includes(hash.slice(2).toLowerCase()) ? uri : hash;
    const raw = await this.deps.docs.getDocument<unknown>(ref, questionId.toString());
    const doc = schema.parse(raw);
    const actual = hashDocument(doc);
    if (!sameHash(actual, hash)) throw new Error(`document hash mismatch: on-chain ${hash}, served ${actual}`);
    return doc;
  }

  private async context(q: QuestionRecord): Promise<QuestionContext> {
    return {
      question: {
        questionId: q.id.toString(),
        question: q.params.question,
        tags: q.params.tags,
        commitDeadline: Number(q.params.commitDeadline),
      },
      criteria: await this.criteria(q),
    };
  }

  private async criteria(q: QuestionRecord): Promise<CriteriaDoc | null> {
    const key = q.id.toString();
    if (this.criteriaCache.has(key)) return this.criteriaCache.get(key)!;
    let doc: CriteriaDoc | null = null;
    try {
      doc = await this.fetchVerified(q.id, q.params.criteriaURI, q.params.criteriaHash, CriteriaSchema);
    } catch (e) {
      this.deps.log.warn(`question #${q.id}: criteria unavailable (${errorMessage(e)}); researching from the question text alone`);
    }
    this.criteriaCache.set(key, doc);
    return doc;
  }

  /** Make sure `amount` pUSD is in the wallet and approved for `spender`. */
  private async ensureFunds(amount: bigint, spender: Address, purpose: string): Promise<void> {
    const { client, config, log } = this.deps;
    const balance = await client.balanceOf(this.address);
    if (balance < amount) {
      if (!config.autoMintPusd) {
        throw new Error(`${purpose}: balance ${fmtPusd(balance)} < ${fmtPusd(amount)}; fund ${this.address} with pUSD (or set autoMintPusd)`);
      }
      log.tx(`mint ${fmtPusd(amount - balance)} (test token) for ${purpose}`, await client.mintPusd(this.address, amount - balance));
    }
    const approval = await client.ensureAllowance(spender, amount);
    if (approval) log.tx(`approve ${fmtPusd(amount)} for ${purpose}`, approval);
  }
}

const SEVERITY = { minor: 0, major: 1, fatal: 2 } as const;

export function sameHash(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function sameMembers(a: number[], sortedB: number[]): boolean {
  const sa = [...a].sort((x, y) => x - y);
  return sa.length === sortedB.length && sa.every((x, i) => x === sortedB[i]);
}

export function fmtPusd(amount: bigint): string {
  const whole = amount / BigInt(1_000_000);
  const frac = (amount % BigInt(1_000_000)).toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""} pUSD`;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

async function sleepUnlessStopped(ms: number, stopped: () => boolean): Promise<void> {
  const step = 250;
  for (let waited = 0; waited < ms && !stopped(); waited += step) {
    await new Promise((r) => setTimeout(r, Math.min(step, ms - waited)));
  }
}
