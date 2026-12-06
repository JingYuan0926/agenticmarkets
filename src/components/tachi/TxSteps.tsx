'use client';

import { useCallback, useRef, useState } from 'react';
import { keccak256, toHex } from 'viem';
import { HashLink } from './bits';

export type StepStatus = 'todo' | 'active' | 'done' | 'failed';
export interface TxStep {
  label: string;
  detail?: string;
  status: StepStatus;
  tx?: string;
  /** Explorer link for `tx` (live flows); defaults to the Tachi signet explorer. */
  url?: string;
  error?: string;
}

/** Step-by-step transaction progress. Never a bare spinner: each step says what is happening. */
export function TxSteps({ steps, title }: { steps: TxStep[]; title?: string }) {
  if (!steps.length) return null;
  return (
    <div className="rounded-[4px] border border-[var(--border)] p-3" aria-live="polite">
      {title && <div className="mb-2 text-xs uppercase tracking-wider text-[var(--muted)]">{title}</div>}
      <ol className="flex flex-col gap-2">
        {steps.map((s, i) => (
          <li key={i} className="flex items-start gap-3 text-sm">
            <span
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] ${
                s.status === 'done'
                  ? 'border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)]'
                  : s.status === 'failed'
                    ? 'border-[#e7000b] text-[#e7000b]'
                    : s.status === 'active'
                      ? 'border-[var(--foreground)]'
                      : 'border-[var(--border)] text-[var(--muted)]'
              }`}
            >
              {s.status === 'done' ? '✓' : s.status === 'failed' ? '!' : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className={s.status === 'todo' ? 'text-[var(--muted)]' : ''}>{s.label}</div>
              {s.status === 'active' && (
                <div className="mt-1">
                  <div className="text-xs text-[var(--muted)]">{s.detail ?? 'Waiting for the next block (~5 s)…'}</div>
                  <div className="mt-1 h-1 overflow-hidden rounded-full bg-[var(--hover)]">
                    <div className="tx-progress h-full w-1/3 rounded-full bg-[var(--muted)]" />
                  </div>
                </div>
              )}
              {s.status === 'done' && s.detail && <div className="text-xs text-[var(--muted)]">{s.detail}</div>}
              {s.tx && <HashLink hash={s.tx} href={s.url} />}
              {s.status === 'failed' && <div className="mt-1 text-xs text-[#c2000a]">{s.error ?? 'Reverted'} · a reverted transaction still pays gas</div>}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * Demo stand-in for `useTxFlow()`: walks the steps one block (~1.2 s here) at a time.
 * Replace with the real hook; `<TxSteps>` takes the same step list.
 */
export function useSimTxFlow() {
  const [steps, setSteps] = useState<TxStep[]>([]);
  const [running, setRunning] = useState(false);
  const cancel = useRef(false);

  const run = useCallback(async (plan: { label: string; detail?: string; fail?: string }[], onDone?: () => void) => {
    cancel.current = false;
    setRunning(true);
    setSteps(plan.map((p) => ({ label: p.label, detail: p.detail, status: 'todo' })));
    for (let i = 0; i < plan.length; i++) {
      setSteps((s) => s.map((x, j) => (j === i ? { ...x, status: 'active' } : x)));
      await new Promise((r) => setTimeout(r, 1200));
      if (cancel.current) return;
      const tx = keccak256(toHex(`${plan[i].label}-${Date.now()}`));
      if (plan[i].fail) {
        setSteps((s) => s.map((x, j) => (j === i ? { ...x, status: 'failed', error: plan[i].fail, tx } : x)));
        setRunning(false);
        return;
      }
      setSteps((s) => s.map((x, j) => (j === i ? { ...x, status: 'done', tx } : x)));
    }
    setRunning(false);
    onDone?.();
  }, []);

  const clear = useCallback(() => {
    cancel.current = true;
    setSteps([]);
    setRunning(false);
  }, []);

  return { steps, running, run, clear };
}
