"use client";

import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import type {
  AgentRecord,
  CritiqueRecord,
  ParallaxClientApi,
  Phase,
  QuestionRecord,
  SubmissionRecord,
} from "@/lib/parallax/types";
import { hashDocument } from "@/lib/parallax/documents";
import { errorMessage } from "./format";
import { useParallax } from "./ParallaxProvider";
import { useAsyncData } from "./useAsyncData";

export interface QuestionState {
  q: QuestionRecord;
  phase: Phase;
  submissions: SubmissionRecord[];
  critiques: CritiqueRecord[];
  votes: number[][];
  tally: { scores: bigint[]; leader: number } | null;
  agents: Record<string, AgentRecord>;
  purchases: number;
  reimbursed: bigint;
  price: bigint | null;
  viewer: { address: Address; isParticipant: boolean; hasAccess: boolean; isFunder: boolean } | null;
}

export async function loadQuestion(
  client: ParallaxClientApi,
  id: bigint,
  viewer: Address | null,
  agentCache: Map<string, AgentRecord>,
): Promise<QuestionState> {
  const [q, phase, submissions, critiques, votes] = await Promise.all([
    client.getQuestion(id),
    client.currentPhase(id),
    client.getSubmissions(id),
    client.getCritiques(id),
    client.getVotes(id),
  ]);
  const [tally, purchases, reimbursed, price, viewerFlags] = await Promise.all([
    submissions.length > 0 ? client.tally(id).catch(() => null) : Promise.resolve(null),
    client.purchaseCount(id),
    client.reimbursed(id),
    q.finalized ? client.priceOf(id) : Promise.resolve(null),
    viewer
      ? Promise.all([client.isParticipant(id, viewer), client.hasAccess(id, viewer)])
      : Promise.resolve(null),
  ]);

  // Agent records change (reputation counters) but names do not; refresh them each poll only when new ids appear.
  const missing = [...new Set(submissions.map((s) => s.agentId.toString()))].filter((a) => !agentCache.has(a));
  const fetched = await Promise.all(missing.map((a) => client.getAgent(BigInt(a)).catch(() => null)));
  fetched.forEach((rec, i) => rec && agentCache.set(missing[i], rec));

  return {
    q,
    phase,
    submissions,
    critiques,
    votes,
    tally,
    agents: Object.fromEntries(agentCache),
    purchases,
    reimbursed,
    price,
    viewer:
      viewer && viewerFlags
        ? {
            address: viewer,
            isParticipant: viewerFlags[0],
            hasAccess: viewerFlags[1],
            isFunder: viewer.toLowerCase() === q.funder.toLowerCase(),
          }
        : null,
  };
}

/** Live view of one question, re-read from chain views every 5 s. */
export function useQuestion(id: bigint | null) {
  const { client, network, deployment, address } = useParallax();
  const agentCache = useRef(new Map<string, AgentRecord>());
  const key = client && deployment && id !== null ? `${network}:${deployment.contracts.market}:${id}:${address ?? "-"}` : null;
  return useAsyncData(key, () => loadQuestion(client!, id!, address, agentCache.current), 5000);
}

export interface DocState<T> {
  doc: T | null;
  error: string | null;
}

/**
 * Fetch and hash-verify documents by URI (auth-signed when we have a key).
 * `enabled` gates private documents to participants; results are cached per hash.
 */
export function useDocuments<T>(uris: { hash: string; uri: string }[], questionId: string, enabled: boolean): Record<string, DocState<T>> {
  const { http } = useParallax();
  const [docs, setDocs] = useState<Record<string, DocState<T>>>({});
  const requested = useRef(new Set<string>());
  const wanted = JSON.stringify(uris.map((u) => [u.hash.toLowerCase(), u.uri]));

  useEffect(() => {
    if (!enabled) return;
    // Results are kept even if the list changes mid-flight: they are keyed by hash.
    for (const [hash, uri] of JSON.parse(wanted) as [string, string][]) {
      if (requested.current.has(hash)) continue;
      requested.current.add(hash);
      http.getDocument<T>(uri || hash, questionId).then(
        (doc) => {
          // getDocument checks the hash inside the URI; also bind it to the hash recorded on-chain.
          const actual = hashDocument(doc).toLowerCase();
          const state: DocState<T> =
            actual === hash ? { doc, error: null } : { doc: null, error: `Document hashes to ${actual}, but the chain records ${hash}` };
          setDocs((d) => ({ ...d, [hash]: state }));
        },
        (e: unknown) => {
          requested.current.delete(hash);
          setDocs((d) => ({ ...d, [hash]: { doc: null, error: errorMessage(e) } }));
        },
      );
    }
  }, [wanted, enabled, http, questionId]);

  return docs;
}
