"use client";

import { useCallback, useRef, useState } from "react";
import { explorerTx } from "@/lib/parallax/config";
import type { TxResult } from "@/lib/parallax/types";
import { errorMessage, shortHex } from "./format";
import { useParallax } from "./ParallaxProvider";
import { ErrorBox, ExternalLink, Spinner } from "./ui";

export type StepStatus = "pending" | "running" | "done" | "skipped" | "error";

export interface FlowStep {
  label: string;
  status: StepStatus;
  tx?: TxResult;
  note?: string;
  error?: string;
}

export interface StepOutcome {
  tx?: TxResult | null;
  note?: string;
  /** Mark the step as not needed (e.g. allowance already sufficient). */
  skipped?: boolean;
}

export interface ManualFlow {
  begin: (index: number) => void;
  done: (index: number, outcome?: StepOutcome) => void;
}

export interface StepDef {
  label: string;
  run: () => Promise<StepOutcome | void>;
}

/**
 * Sequential multi-step chain actions with per-step status. `run` stops at the
 * first failure (thrown error or reverted receipt) and resolves to success.
 */
export function useTxFlow() {
  const [steps, setSteps] = useState<FlowStep[]>([]);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);

  const patch = useCallback((i: number, p: Partial<FlowStep>) => {
    setSteps((prev) => prev.map((s, j) => (j === i ? { ...s, ...p } : s)));
  }, []);

  const run = useCallback(
    async (defs: StepDef[]): Promise<boolean> => {
      if (runningRef.current) return false;
      runningRef.current = true;
      setRunning(true);
      setSteps(defs.map((d) => ({ label: d.label, status: "pending" })));
      try {
        for (let i = 0; i < defs.length; i++) {
          patch(i, { status: "running" });
          try {
            const out = (await defs[i].run()) ?? {};
            const tx = out.tx ?? undefined;
            if (tx && tx.status === "reverted") {
              patch(i, { status: "error", tx, error: tx.error ?? "Transaction reverted" });
              return false;
            }
            patch(i, { status: out.skipped ? "skipped" : "done", tx, note: out.note });
          } catch (e) {
            patch(i, { status: "error", error: errorMessage(e) });
            return false;
          }
        }
        return true;
      } finally {
        runningRef.current = false;
        setRunning(false);
      }
    },
    [patch],
  );

  /**
   * For flows whose steps happen inside someone else's control flow (the x402
   * pay callback): `body` advances steps itself; a throw marks the active step failed.
   */
  const runManual = useCallback(
    async (labels: string[], body: (ctl: ManualFlow) => Promise<void>): Promise<boolean> => {
      if (runningRef.current) return false;
      runningRef.current = true;
      setRunning(true);
      setSteps(labels.map((label) => ({ label, status: "pending" })));
      let active = -1;
      const ctl: ManualFlow = {
        begin: (i) => {
          active = i;
          patch(i, { status: "running" });
        },
        done: (i, out = {}) => {
          const tx = out.tx ?? undefined;
          if (tx && tx.status === "reverted") throw new Error(tx.error ?? "Transaction reverted");
          patch(i, { status: out.skipped ? "skipped" : "done", tx, note: out.note });
          if (active === i) active = -1;
        },
      };
      try {
        await body(ctl);
        return true;
      } catch (e) {
        const message = errorMessage(e);
        if (active >= 0) patch(active, { status: "error", error: message });
        else setSteps((prev) => [...prev, { label: "Failed", status: "error", error: message }]);
        return false;
      } finally {
        runningRef.current = false;
        setRunning(false);
      }
    },
    [patch],
  );

  const reset = useCallback(() => setSteps([]), []);
  return { steps, running, run, runManual, reset };
}

const ICON: Record<StepStatus, string> = { pending: "○", running: "", done: "✓", skipped: "–", error: "✗" };
const ICON_TONE: Record<StepStatus, string> = {
  pending: "text-zinc-600",
  running: "text-orange-400",
  done: "text-emerald-400",
  skipped: "text-zinc-500",
  error: "text-red-400",
};

export function TxSteps({ steps }: { steps: FlowStep[] }) {
  const { network } = useParallax();
  if (steps.length === 0) return null;
  return (
    <ol className="space-y-2 rounded-md border border-zinc-800 bg-zinc-950/60 p-3">
      {steps.map((s, i) => {
        const link = s.tx ? (s.tx.explorerUrl ?? explorerTx(network, s.tx.hash)) : null;
        return (
          <li key={i} className="text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`w-4 text-center font-mono ${ICON_TONE[s.status]}`}>{s.status === "running" ? <Spinner /> : ICON[s.status]}</span>
              <span className={s.status === "pending" ? "text-zinc-500" : "text-zinc-200"}>{s.label}</span>
              {s.tx ? (
                <span className="font-mono text-[11px] text-zinc-500">
                  {link ? <ExternalLink href={link}>{shortHex(s.tx.hash, 10, 6)}</ExternalLink> : shortHex(s.tx.hash, 10, 6)}
                  {s.tx.gasUsed ? ` · gas ${s.tx.gasUsed.toLocaleString("en-US")}` : null}
                </span>
              ) : null}
              {s.note ? <span className="text-xs text-zinc-500">{s.note}</span> : null}
            </div>
            {s.error ? (
              <div className="ml-6 mt-1">
                <ErrorBox message={s.error} />
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
