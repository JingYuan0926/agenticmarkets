'use client';

/**
 * Evidence graph for the live-question page: a 3D agent graph (AgentGraphScene) with the same props
 * as the 2D EvidenceGraph. three.js loads only in the browser, through a dynamic import without SSR.
 * If WebGL is not available, or the 3D scene throws, the 2D EvidenceGraph is shown instead.
 */

import dynamic from 'next/dynamic';
import { Component, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import type { TachiState } from '@/lib/tachi/view-types';
import { EvidenceGraph } from './EvidenceGraph';
import { buildGraphModel, KIND_LABEL, VERDICT_LABEL } from './agent-graph-model';

const FRAME = 'h-[340px] w-full sm:h-[460px]';

const Placeholder = () => (
  <div className={`${FRAME} flex items-center justify-center bg-black text-xs text-white/50`} aria-hidden>
    Loading the 3D graph…
  </div>
);

const AgentGraphScene = dynamic(() => import('./AgentGraphScene'), { ssr: false, loading: Placeholder });

let webglSupport: boolean | undefined;
/** True when the browser can create a WebGL context. Checked once. */
function hasWebGL(): boolean {
  if (webglSupport === undefined) {
    try {
      const canvas = document.createElement('canvas');
      webglSupport = Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
    } catch {
      webglSupport = false;
    }
  }
  return webglSupport;
}

const noSubscribe = () => () => {};

const REDUCED = '(prefers-reduced-motion: reduce)';
function subscribeReduced(onChange: () => void) {
  const mq = window.matchMedia(REDUCED);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

/** Shows `fallback` if the 3D scene throws (for example, the WebGL context cannot start). */
class SceneBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function AgentGraph3D({ st, questionTitle }: { st: TachiState; questionTitle: string }) {
  // null = not known yet (server render and hydration).
  const webgl = useSyncExternalStore<boolean | null>(noSubscribe, hasWebGL, () => null);
  const reduced = useSyncExternalStore(subscribeReduced, () => window.matchMedia(REDUCED).matches, () => false);
  const model = useMemo(() => buildGraphModel(st, questionTitle), [st, questionTitle]);

  const fallback = <EvidenceGraph st={st} questionTitle={questionTitle} />;
  if (webgl === false) return fallback;

  return (
    <SceneBoundary fallback={fallback}>
      <section className="overflow-hidden rounded-[10px] border border-black/40 bg-black" aria-label="Evidence graph">
        <header className="flex flex-wrap items-baseline justify-between gap-2 px-5 pb-3 pt-4">
          <h2 className="text-xl font-semibold text-[#ecfdf5]">Evidence graph</h2>
          <span className="text-xs text-white/50">
            {model.agents.length} agents · {model.evidenceCount} evidence items · {st.critiques.length} critiques
          </span>
        </header>

        <div className={FRAME}>{webgl ? <AgentGraphScene model={model} reduced={reduced} /> : <Placeholder />}</div>

        {/* Text version of the graph for screen readers and keyboard users. */}
        <div className="sr-only">
          <p>
            Question #{model.questionId}: {model.title}
          </p>
          <ul>
            {model.agents.map((a) => (
              <li key={a.id}>
                {a.name}
                {a.verdict ? `, verdict ${VERDICT_LABEL[a.verdict]}` : ''}
                {a.winner && model.winnerLabel ? `, ${model.winnerLabel.toLowerCase()}` : ''}
                <ul>
                  {a.evidence.map((e, i) => (
                    <li key={i}>
                      {KIND_LABEL[e.kind]}: {e.url ? <a href={e.url}>{e.text}</a> : e.text}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </SceneBoundary>
  );
}
