"use client";

import { useState, type ReactNode } from "react";
import { errorMessage } from "../_lib/format";
import { usePlayground, type LogSource, type PlaygroundContext } from "../_lib/store";
import { Badge, Button, Card, ErrorBox, ExternalLink, JsonView, Label, inputClass } from "./ui";

/**
 * One callable function rendered as a form. Every section describes its
 * functions as `MethodSpec`s and renders them with <MethodRunner>, so all
 * calls share the same input parsing, timing, logging and result display.
 */

export type FieldType =
  | "text" // string ("" → undefined when optional)
  | "textarea" // multi-line string
  | "number" // JS number
  | "bigint" // bigint (accepts decimal or 0x hex)
  | "bool" // checkbox → boolean
  | "select" // one of `options`
  | "json"; // JSON.parse'd value

/** Shortcut that fills a field from the active playground key. */
export type Prefill = "address" | "pubkey" | "evmAddress";

export interface FieldSpec {
  name: string;
  label?: string;
  type?: FieldType;
  placeholder?: string;
  /** Initial value, as the string the input shows ("true"/"false" for bool). */
  defaultValue?: string;
  required?: boolean;
  help?: ReactNode;
  options?: { value: string; label?: string }[];
  prefill?: Prefill;
}

export type FieldValues = Record<string, unknown>;

export interface MethodSpec {
  /** Function name as the library exposes it, e.g. "getBlockByHeight". */
  name: string;
  /** Short signature/endpoint shown under the name, e.g. "GET /tachi_block". */
  signature?: string;
  description?: ReactNode;
  fields?: FieldSpec[];
  /** Perform the call. `values` are parsed per field type; empty optionals are undefined. */
  run: (values: FieldValues, ctx: PlaygroundContext) => Promise<unknown>;
  /** Log category. Defaults to the <MethodRunner source> prop. */
  source?: LogSource;
  /** Extra links derived from a successful result (explorer, etc). */
  links?: (result: unknown, values: FieldValues, ctx: PlaygroundContext) => { label: string; href: string }[];
  /** Custom rendering above the raw JSON for a successful result. */
  renderResult?: (result: unknown, values: FieldValues, ctx: PlaygroundContext) => ReactNode;
  /** Marks state-changing calls (broadcasts, signatures) with a warning badge. */
  writes?: boolean;
  /** Label for the run button (default "Run"). */
  actionLabel?: string;
  /** Called after a successful run, e.g. to store a deployed address. */
  onSuccess?: (result: unknown, values: FieldValues, ctx: PlaygroundContext) => void;
}

function parseField(f: FieldSpec, raw: string): unknown {
  const type = f.type ?? "text";
  if (type === "bool") return raw === "true";
  const trimmed = raw.trim();
  if (trimmed === "") {
    if (f.required) throw new Error(`${f.label ?? f.name} is required`);
    return undefined;
  }
  switch (type) {
    case "number": {
      const n = Number(trimmed);
      if (!Number.isFinite(n)) throw new Error(`${f.label ?? f.name} must be a number`);
      return n;
    }
    case "bigint":
      try {
        return BigInt(trimmed);
      } catch {
        throw new Error(`${f.label ?? f.name} must be an integer`);
      }
    case "json":
      try {
        return JSON.parse(trimmed);
      } catch (e) {
        throw new Error(`${f.label ?? f.name} is not valid JSON: ${errorMessage(e)}`);
      }
    case "textarea":
      return raw;
    default:
      return trimmed;
  }
}

export function MethodRunner({ spec, source = "rpc" }: { spec: MethodSpec; source?: LogSource }) {
  const ctx = usePlayground();
  const fields = spec.fields ?? [];
  const [raw, setRaw] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.name, f.defaultValue ?? (f.type === "bool" ? "false" : "")])),
  );
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<{ ok: true; result: unknown; values: FieldValues; ms: number } | { ok: false; error: string } | null>(null);

  const prefillValue = (p: Prefill): string | undefined =>
    !ctx.key ? undefined : p === "address" ? ctx.key.address : p === "pubkey" ? ctx.key.pubKeyHex : ctx.key.evmAddress;

  async function run() {
    let values: FieldValues;
    try {
      values = Object.fromEntries(fields.map((f) => [f.name, parseField(f, raw[f.name] ?? "")]));
    } catch (e) {
      setState({ ok: false, error: errorMessage(e) });
      return;
    }
    setBusy(true);
    const t0 = performance.now();
    try {
      const result = await ctx.track(spec.source ?? source, spec.name, values, () => spec.run(values, ctx));
      setState({ ok: true, result, values, ms: Math.round(performance.now() - t0) });
      spec.onSuccess?.(result, values, ctx);
    } catch (e) {
      setState({ ok: false, error: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  const links = state?.ok && spec.links ? spec.links(state.result, state.values, ctx) : [];

  return (
    <Card className="flex min-w-0 flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <code className="font-mono text-sm font-semibold text-zinc-50">{spec.name}</code>
            {spec.writes ? <Badge tone="yellow">writes</Badge> : null}
          </div>
          {spec.signature ? <div className="mt-0.5 font-mono text-[11px] text-zinc-500">{spec.signature}</div> : null}
        </div>
        <Button onClick={run} busy={busy} variant={spec.writes ? "secondary" : "primary"}>
          {spec.actionLabel ?? "Run"}
        </Button>
      </div>
      {spec.description ? <div className="text-xs leading-5 text-zinc-400">{spec.description}</div> : null}

      {fields.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.map((f) => {
            const type = f.type ?? "text";
            const wide = type === "textarea" || type === "json";
            const value = raw[f.name] ?? "";
            const set = (v: string) => setRaw((r) => ({ ...r, [f.name]: v }));
            const pre = f.prefill ? prefillValue(f.prefill) : undefined;
            return (
              <label key={f.name} className={`block min-w-0 ${wide ? "sm:col-span-2" : ""}`}>
                <Label
                  hint={
                    pre ? (
                      <button type="button" className="text-orange-400 hover:underline" onClick={() => set(pre)}>
                        use my {f.prefill === "evmAddress" ? "EVM address" : f.prefill}
                      </button>
                    ) : f.required ? (
                      "required"
                    ) : undefined
                  }
                >
                  {f.label ?? f.name}
                </Label>
                {type === "bool" ? (
                  <input
                    type="checkbox"
                    className="size-4 accent-orange-500"
                    checked={value === "true"}
                    onChange={(e) => set(e.target.checked ? "true" : "false")}
                  />
                ) : type === "select" ? (
                  <select className={inputClass} value={value} onChange={(e) => set(e.target.value)}>
                    {(f.options ?? []).map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label ?? o.value}
                      </option>
                    ))}
                  </select>
                ) : wide ? (
                  <textarea
                    className={`${inputClass} min-h-20`}
                    placeholder={f.placeholder}
                    value={value}
                    spellCheck={false}
                    onChange={(e) => set(e.target.value)}
                  />
                ) : (
                  <input
                    className={inputClass}
                    placeholder={f.placeholder}
                    value={value}
                    spellCheck={false}
                    inputMode={type === "number" || type === "bigint" ? "numeric" : undefined}
                    onChange={(e) => set(e.target.value)}
                  />
                )}
                {f.help ? <span className="mt-1 block text-[11px] leading-4 text-zinc-500">{f.help}</span> : null}
              </label>
            );
          })}
        </div>
      ) : null}

      {state ? (
        state.ok ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-500">
              <Badge tone="green">ok</Badge>
              <span>{state.ms} ms</span>
              {links.map((l) => (
                <ExternalLink key={l.href} href={l.href}>
                  {l.label}
                </ExternalLink>
              ))}
            </div>
            {spec.renderResult ? spec.renderResult(state.result, state.values, ctx) : null}
            <JsonView value={state.result === undefined ? "(no return value)" : state.result} />
          </div>
        ) : (
          <ErrorBox message={state.error} />
        )
      ) : null}
    </Card>
  );
}

/** Render a list of specs in a responsive grid (used inside <Group>). */
export function MethodList({ specs, source }: { specs: MethodSpec[]; source?: LogSource }) {
  return (
    <>
      {specs.map((s) => (
        <MethodRunner key={s.name} spec={s} source={source} />
      ))}
    </>
  );
}
