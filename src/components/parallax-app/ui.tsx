"use client";

import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Phase, PHASE_NAMES } from "@/lib/parallax/types";

/** Parallax UI primitives: dark zinc surfaces with an orange accent (matches the Tachi playground). */

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-zinc-800 bg-zinc-900/60 p-4 ${className}`}>{children}</div>;
}

export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-orange-400">{children}</h2>
      {aside ? <div className="text-xs text-zinc-500">{aside}</div> : null}
    </div>
  );
}

type Variant = "primary" | "secondary" | "danger" | "ghost";

export function Button({
  variant = "primary",
  busy,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  const styles: Record<Variant, string> = {
    primary: "bg-orange-500 text-zinc-950 hover:bg-orange-400",
    secondary: "border border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700",
    danger: "bg-red-600 text-white hover:bg-red-500",
    ghost: "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100",
  };
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={`inline-flex items-center justify-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${styles[variant]} ${className}`}
    >
      {busy ? <Spinner /> : null}
      {children}
    </button>
  );
}

export function Spinner() {
  return <span className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />;
}

export type Tone = "zinc" | "green" | "red" | "orange" | "blue" | "yellow" | "violet";

export function Badge({ tone = "zinc", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  const tones: Record<Tone, string> = {
    zinc: "bg-zinc-800 text-zinc-300",
    green: "bg-emerald-500/15 text-emerald-300",
    red: "bg-red-500/15 text-red-300",
    orange: "bg-orange-500/15 text-orange-300",
    blue: "bg-sky-500/15 text-sky-300",
    yellow: "bg-yellow-500/15 text-yellow-200",
    violet: "bg-violet-500/15 text-violet-300",
  };
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] ${tones[tone]}`}>
      {children}
    </span>
  );
}

const PHASE_TONES: Record<Phase, Tone> = {
  [Phase.Commit]: "blue",
  [Phase.Reveal]: "violet",
  [Phase.Review]: "yellow",
  [Phase.Voting]: "orange",
  [Phase.Signoff]: "orange",
  [Phase.Challenged]: "red",
  [Phase.Finalized]: "green",
  [Phase.Cancelled]: "zinc",
};

export function PhaseBadge({ phase }: { phase: Phase }) {
  return <Badge tone={PHASE_TONES[phase]}>{PHASE_NAMES[phase]}</Badge>;
}

export function TagList({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((t) => (
        <span key={t} className="rounded-full border border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-400">
          {t}
        </span>
      ))}
    </span>
  );
}

export const inputClass =
  "w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-orange-500 focus:outline-none";

export function Field({ label, hint, children, className = "" }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 flex items-baseline justify-between gap-2 text-xs font-medium text-zinc-300">
        <span>{label}</span>
        {hint ? <span className="font-normal text-zinc-500">{hint}</span> : null}
      </span>
      {children}
    </label>
  );
}

export function ErrorBox({ message }: { message: string }) {
  return (
    <div className="whitespace-pre-wrap break-words rounded-md border border-red-900/60 bg-red-950/40 p-3 font-mono text-xs text-red-300">
      {message}
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn"; children: ReactNode }) {
  const cls =
    tone === "warn" ? "border-yellow-900/60 bg-yellow-950/30 text-yellow-200" : "border-sky-900/60 bg-sky-950/30 text-sky-200";
  return <div className={`rounded-md border p-3 text-xs leading-5 ${cls}`}>{children}</div>;
}

export function ExternalLink({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`text-orange-400 underline-offset-2 hover:underline ${className}`}>
      {children} ↗
    </a>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

/** Label/value rows for compact summaries. */
export function KeyValue({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-zinc-500">{k}</dt>
          <dd className="min-w-0 break-words text-zinc-200">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Thin horizontal meter (0..1). */
export function Meter({ value, tone = "orange" }: { value: number; tone?: "orange" | "green" | "zinc" }) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  const fill = tone === "green" ? "bg-emerald-400" : tone === "zinc" ? "bg-zinc-400" : "bg-orange-400";
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
      <div className={`h-full rounded-full ${fill}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed border-zinc-800 p-6 text-center text-sm text-zinc-500">{children}</div>;
}
