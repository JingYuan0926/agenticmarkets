"use client";

import { useMemo } from "react";
import {
  fetchDeploymentEvents,
  fetchQuestionEvents,
  fetchRefusedPurchases,
  registrations,
  type ParallaxEvent,
  type RefusedPurchase,
} from "@/lib/parallax/events";
import { useParallax } from "./ParallaxProvider";
import { useAsyncData } from "./useAsyncData";

export interface QuestionEvents {
  /** This question's events in chain order, with block times; null until the first scan returns. */
  events: ParallaxEvent[] | null;
  /** agentId → AgentRegistered event (name, owner, operator, registration tx). */
  agents: Map<string, ParallaxEvent>;
  /** Refused (reverted) purchases of this question. Signet only, best effort. */
  refused: RefusedPurchase[];
  error: string | null;
  loading: boolean;
}

const NONE = new Map<string, ParallaxEvent>();

/**
 * Event logs of one question (txs for every on-chain step), re-scanned every `intervalMs`.
 * The scan is shared and incremental (see lib/parallax/events.ts), so several components can call this.
 */
export function useQuestionEvents(questionId: string | null, intervalMs = 10_000): QuestionEvents {
  const { deployment, network } = useParallax();
  const base = deployment && questionId && /^\d+$/.test(questionId) ? `${network}:${deployment.contracts.market}:${questionId}` : null;

  const res = useAsyncData(
    base ? `${base}:events` : null,
    async () => {
      const [all, question] = await Promise.all([fetchDeploymentEvents(deployment!), fetchQuestionEvents(deployment!, questionId!)]);
      return { agents: registrations(all), question };
    },
    intervalMs,
  );
  const refused = useAsyncData(
    base ? `${base}:refused` : null,
    async () => (await fetchRefusedPurchases(deployment!)).filter((r) => r.questionId === questionId),
    30_000,
  );

  return useMemo(
    () => ({
      events: res.data?.question ?? null,
      agents: res.data?.agents ?? NONE,
      refused: refused.data ?? [],
      error: res.error,
      loading: res.loading,
    }),
    [res.data, res.error, res.loading, refused.data],
  );
}
