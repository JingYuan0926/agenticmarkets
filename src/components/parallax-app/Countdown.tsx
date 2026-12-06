"use client";

import { formatDuration } from "./format";
import { useChainNow } from "./ParallaxProvider";

/** "ends in 4m 10s" / "ended 30s ago", ticking against chain time. */
export function Countdown({ deadline, endedLabel = "ended" }: { deadline: bigint; endedLabel?: string }) {
  const now = useChainNow();
  if (now === null || deadline === BigInt(0)) return <span className="font-mono text-xs text-zinc-500">…</span>;
  const left = Number(deadline) - now;
  if (left > 0) return <span className="font-mono text-xs text-zinc-300">ends in {formatDuration(left)}</span>;
  return (
    <span className="font-mono text-xs text-zinc-500">
      {endedLabel} {formatDuration(-left)} ago
    </span>
  );
}
