/**
 * Data for the 3D agent graph: the question, each agent with its verdict, and each agent's
 * evidence (cited sources, evidence for, evidence against). Pure; no three.js here, so the
 * wrapper can use it without loading WebGL code.
 */
import { bordaTally, type Source, type TachiState, type Verdict } from '@/lib/tachi/view-types';

export type EvidenceKind = 'source' | 'for' | 'against';

export interface EvidenceItem {
  kind: EvidenceKind;
  /** Short text for the 3D label. */
  label: string;
  /** Full text: the evidence sentence or the source title. */
  text: string;
  publisher?: string;
  url?: string;
}

export interface GraphAgent {
  id: string;
  name: string;
  model: string;
  verdict?: Verdict;
  verdictText?: string;
  confidence?: number;
  winner: boolean;
  evidence: EvidenceItem[];
}

export interface GraphCritique {
  from: number;
  to: number;
  count: number;
  texts: string[];
}

export interface GraphModel {
  questionId: string;
  title: string;
  agents: GraphAgent[];
  critiques: GraphCritique[];
  /** 'WINNER' after the payout, 'LEADING' while votes are in, else null. */
  winnerLabel: 'WINNER' | 'LEADING' | null;
  winnerVerdict?: Verdict;
  evidenceCount: number;
}

export const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

export const hostOf = (url?: string) => {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

const sourceItem = (s: Source): EvidenceItem => ({
  kind: 'source',
  label: clip(s.publisher || hostOf(s.url) || s.title, 20),
  text: s.title,
  publisher: s.publisher || hostOf(s.url) || undefined,
  url: s.url,
});

export function buildGraphModel(st: TachiState, questionTitle: string): GraphModel {
  const winnerId = st.payout?.agentId ?? (st.votes.length ? bordaTally(st.agents, st.votes)[0]?.agent.id : undefined);
  const indexOf = new Map(st.agents.map((a, i) => [a.id, i]));

  const agents: GraphAgent[] = st.agents.map((a) => {
    const sub = st.submissions.find((s) => s.agentId === a.id);
    // The latest verdict: the last revision that carries one, else the reveal.
    const rev = [...(sub?.revisions ?? [])].reverse().find((r) => r.verdict);
    const evidence: EvidenceItem[] = [
      ...(sub?.sources ?? []).map(sourceItem),
      ...(sub?.evidenceFor ?? []).map((t): EvidenceItem => ({ kind: 'for', label: clip(t, 22), text: t })),
      ...(sub?.evidenceAgainst ?? []).map((t): EvidenceItem => ({ kind: 'against', label: clip(t, 22), text: t })),
    ];
    return {
      id: a.id,
      name: a.name,
      model: a.model,
      verdict: rev?.verdict ?? sub?.reveal?.verdict,
      verdictText: rev?.verdictText ?? sub?.reveal?.verdictText,
      confidence: rev?.confidence ?? sub?.reveal?.confidence,
      winner: a.id === winnerId,
      evidence,
    };
  });

  // One link per (from, to) pair; repeated critiques add to the count.
  const pairs = new Map<string, GraphCritique>();
  for (const c of st.critiques) {
    const from = indexOf.get(c.from);
    const to = indexOf.get(c.to);
    if (from === undefined || to === undefined || from === to) continue;
    const key = `${from}>${to}`;
    const p = pairs.get(key) ?? { from, to, count: 0, texts: [] };
    p.count += 1;
    if (c.text) p.texts.push(c.text);
    pairs.set(key, p);
  }

  const winner = agents.find((a) => a.winner);
  return {
    questionId: st.questionId,
    title: questionTitle,
    agents,
    critiques: [...pairs.values()],
    winnerLabel: winner ? (st.payout ? 'WINNER' : 'LEADING') : null,
    winnerVerdict: winner?.verdict,
    evidenceCount: agents.reduce((n, a) => n + a.evidence.length, 0),
  };
}

export const KIND_LABEL: Record<EvidenceKind, string> = { source: 'Cited source', for: 'Evidence for', against: 'Evidence against' };

export const VERDICT_LABEL: Record<Verdict, string> = { supports: 'YES', refutes: 'NO', inconclusive: 'INCONCLUSIVE' };
