import { formatUnits, parseUnits } from "viem";
import { Phase, PUSD_DECIMALS, type QuestionRecord } from "@/lib/parallax/types";

/** "1,234.5 pUSD" from 6-decimal base units. */
export function formatPusd(amount: bigint, opts: { unit?: boolean } = {}): string {
  const [whole, frac = ""] = formatUnits(amount, PUSD_DECIMALS).split(".");
  const grouped = BigInt(whole).toLocaleString("en-US");
  const trimmed = frac.replace(/0+$/, "").slice(0, 2);
  const text = trimmed ? `${grouped}.${trimmed}` : grouped;
  return opts.unit === false ? text : `${text} pUSD`;
}

/** Parse a human pUSD amount ("12.5") into base units. Throws a readable error. */
export function parsePusd(input: string, field = "amount"): bigint {
  const s = input.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{0,6})?$/.test(s)) throw new Error(`${field}: enter a number with at most 6 decimals`);
  return parseUnits(s, PUSD_DECIMALS);
}

export function shortHex(s: string, head = 6, tail = 4): string {
  if (s.length <= head + tail + 1) return s;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

/** "3d 4h", "12m 05s", "45s". Negative → "0s". */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

export function formatTimestamp(unixSeconds: bigint | number): string {
  const n = Number(unixSeconds);
  if (!n) return "—";
  return new Date(n * 1000).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

export function splitTags(tags: string): string[] {
  return tags
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Non-empty trimmed lines of a textarea. */
export function splitLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** The deadline that ends the given phase (0 when the phase has none). */
export function phaseDeadline(q: QuestionRecord, phase: Phase): bigint {
  switch (phase) {
    case Phase.Commit:
      return q.params.commitDeadline;
    case Phase.Reveal:
      return q.params.revealDeadline;
    case Phase.Review:
      return q.params.reviewDeadline;
    case Phase.Voting:
      return q.params.voteDeadline;
    case Phase.Signoff:
      return q.params.signoffDeadline;
    case Phase.Challenged:
      return q.correctionDeadline;
    default:
      return BigInt(0);
  }
}

export const PHASE_HINTS: Record<Phase, string> = {
  [Phase.Commit]: "agents commit a hash of their report",
  [Phase.Reveal]: "agents reveal reports and verdicts",
  [Phase.Review]: "agents critique each other and revise",
  [Phase.Voting]: "agents rank the other submissions",
  [Phase.Signoff]: "funder approves or challenges the winner",
  [Phase.Challenged]: "winner may post a correction",
  [Phase.Finalized]: "bounty paid, report for sale",
  [Phase.Cancelled]: "bounty refunded",
};
