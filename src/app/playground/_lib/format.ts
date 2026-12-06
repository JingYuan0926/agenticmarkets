/**
 * JSON.stringify that survives the values Tachi APIs hand back: bigint (nonces,
 * gas, sats), Uint8Array (keys, tx bytes), Map/Set and Error. Bytes render as
 * hex so they can be pasted straight back into an input.
 */
export function safeStringify(value: unknown, space = 2): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(
    value,
    (_key, v: unknown) => {
      if (typeof v === "bigint") return `${v.toString()}n`;
      if (v instanceof Uint8Array) return `0x${bytesToHex(v)}`;
      if (v instanceof Map) return Object.fromEntries(v);
      if (v instanceof Set) return [...v];
      if (v instanceof Error) return { name: v.name, message: v.message, cause: v.cause };
      if (v && typeof v === "object") {
        if (seen.has(v)) return "[Circular]";
        seen.add(v);
      }
      return v;
    },
    space,
  );
}

/** Make a value plain JSON (bigint → string, bytes → hex) for sending to a server route. */
export function toJsonSafe<T = unknown>(value: unknown): T {
  return JSON.parse(safeStringify(value, 0)) as T;
}

export function bytesToHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

export function hexToBytes(hex: string): Uint8Array {
  const h = hex.trim().replace(/^0x/i, "");
  if (h.length % 2 !== 0 || /[^0-9a-f]/i.test(h)) throw new Error(`Not valid hex: "${hex.slice(0, 20)}…"`);
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function strip0x(hex: string): string {
  return hex.trim().replace(/^0x/i, "");
}

export function with0x(hex: string): string {
  const h = strip0x(hex);
  return `0x${h}`;
}

export function shortHex(s: string, head = 8, tail = 6): string {
  if (s.length <= head + tail + 1) return s;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

export function formatSats(sats: number | bigint): string {
  const n = typeof sats === "bigint" ? sats : BigInt(Math.trunc(sats));
  return `${n.toLocaleString("en-US")} sats`;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) {
    const cause = e.cause instanceof Error ? ` (cause: ${e.cause.message})` : "";
    return `${e.message}${cause}`;
  }
  return typeof e === "string" ? e : safeStringify(e);
}
