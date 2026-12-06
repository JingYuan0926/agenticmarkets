"use client";

import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { safeStringify } from "../_lib/format";

/** Small building blocks shared by every playground section. Dark, dense, dev-tool styling. */

export function SectionHeader({ title, description, children }: { title: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-zinc-800 pb-4">
      <div className="max-w-3xl">
        <h2 className="text-xl font-semibold tracking-tight text-zinc-50">{title}</h2>
        {description ? <div className="mt-1 text-sm leading-6 text-zinc-400">{description}</div> : null}
      </div>
      {children}
    </header>
  );
}

/** A titled group of method cards. */
export function Group({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-10">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-orange-400">{title}</h3>
      {description ? <p className="mb-3 max-w-3xl text-sm text-zinc-400">{description}</p> : <div className="mb-3" />}
      <div className="grid gap-4 xl:grid-cols-2">{children}</div>
    </section>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-zinc-800 bg-zinc-900/60 p-4 ${className}`}>{children}</div>;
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

export function Badge({ tone = "zinc", children }: { tone?: "zinc" | "green" | "red" | "orange" | "blue" | "yellow"; children: ReactNode }) {
  const tones = {
    zinc: "bg-zinc-800 text-zinc-300",
    green: "bg-emerald-500/15 text-emerald-300",
    red: "bg-red-500/15 text-red-300",
    orange: "bg-orange-500/15 text-orange-300",
    blue: "bg-sky-500/15 text-sky-300",
    yellow: "bg-yellow-500/15 text-yellow-200",
  } as const;
  return <span className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[11px] ${tones[tone]}`}>{children}</span>;
}

export const inputClass =
  "w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-orange-500 focus:outline-none";

export function Label({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <span className="mb-1 flex items-baseline justify-between gap-2 text-xs font-medium text-zinc-300">
      <span>{children}</span>
      {hint ? <span className="font-normal text-zinc-500">{hint}</span> : null}
    </span>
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

/** Pretty JSON (bigint/bytes-safe) with a copy button and a height cap. */
export function JsonView({ value, maxHeight = "28rem" }: { value: unknown; maxHeight?: string }) {
  const text = typeof value === "string" ? value : safeStringify(value);
  return (
    <div className="relative rounded-md border border-zinc-800 bg-zinc-950">
      <div className="absolute right-1 top-1">
        <CopyButton text={text} />
      </div>
      <pre className="overflow-auto p-3 pr-14 font-mono text-xs leading-5 text-zinc-300" style={{ maxHeight }}>
        {text}
      </pre>
    </div>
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
    tone === "warn"
      ? "border-yellow-900/60 bg-yellow-950/30 text-yellow-200"
      : "border-sky-900/60 bg-sky-950/30 text-sky-200";
  return <div className={`rounded-md border p-3 text-xs leading-5 ${cls}`}>{children}</div>;
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-orange-400 underline-offset-2 hover:underline">
      {children} ↗
    </a>
  );
}

/** Label/value rows for compact summaries (address, balance, …). */
export function KeyValue({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-zinc-500">{k}</dt>
          <dd className="min-w-0 break-all font-mono text-xs leading-5 text-zinc-200">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
