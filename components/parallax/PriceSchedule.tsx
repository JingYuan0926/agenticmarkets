"use client";

import { useState } from "react";
import { formatDuration, formatPusd } from "./format";
import type { ScheduleRow } from "./pricing";

const W = 560;
const H = 170;
const PAD = { left: 52, right: 12, top: 12, bottom: 26 };

/**
 * Step chart of the report price after finalization (single series, so no legend:
 * the title names it). Hover a step for its price; `nowOffsetSec` marks "now".
 */
export function PriceChart({ rows, stepSeconds, nowOffsetSec }: { rows: ScheduleRow[]; stepSeconds: number; nowOffsetSec?: number | null }) {
  const [hover, setHover] = useState<number | null>(null);
  if (rows.length === 0) return null;

  const span = Math.max(stepSeconds, 1) * rows.length;
  const maxPrice = rows.reduce((m, r) => (r.price > m ? r.price : m), BigInt(1));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const x = (sec: number) => PAD.left + (sec / span) * plotW;
  const y = (price: bigint) => PAD.top + plotH - (Number(price) / Number(maxPrice)) * plotH;
  const stepW = plotW / rows.length;

  let d = "";
  rows.forEach((r, i) => {
    const x0 = x(i * stepSeconds);
    const x1 = x((i + 1) * stepSeconds);
    d += `${i === 0 ? "M" : "L"}${x0.toFixed(1)},${y(r.price).toFixed(1)} L${x1.toFixed(1)},${y(r.price).toFixed(1)} `;
  });

  const yTicks = [maxPrice, maxPrice / BigInt(2), BigInt(0)];
  const xTickEvery = Math.max(1, Math.ceil(rows.length / 6));
  const hovered = hover === null ? null : rows[hover];
  const nowX = nowOffsetSec != null && nowOffsetSec >= 0 ? x(Math.min(nowOffsetSec, span)) : null;

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Report price after finalization, per step">
        {yTicks.map((t, i) => (
          <g key={i}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke="#27272a" strokeWidth={1} />
            <text x={PAD.left - 6} y={y(t) + 3} textAnchor="end" className="fill-zinc-500 font-mono" fontSize={10}>
              {formatPusd(t, { unit: false })}
            </text>
          </g>
        ))}
        {rows.map((r, i) =>
          i % xTickEvery === 0 ? (
            <text key={i} x={x(i * stepSeconds)} y={H - 8} textAnchor="middle" className="fill-zinc-500 font-mono" fontSize={10}>
              {i === 0 ? "final" : `+${formatDuration(i * stepSeconds)}`}
            </text>
          ) : null,
        )}
        <path d={d} fill="none" stroke="#fb923c" strokeWidth={2} strokeLinejoin="round" />
        {rows.map((r, i) => (
          <circle
            key={i}
            cx={x(i * stepSeconds)}
            cy={y(r.price)}
            r={hover === i ? 5 : 3}
            fill="#fb923c"
            stroke="#18181b"
            strokeWidth={2}
          />
        ))}
        {nowX !== null ? (
          <g>
            <line x1={nowX} x2={nowX} y1={PAD.top} y2={PAD.top + plotH} stroke="#a1a1aa" strokeDasharray="3 3" strokeWidth={1} />
            <text x={nowX + 4} y={PAD.top + 10} className="fill-zinc-400" fontSize={10}>
              now
            </text>
          </g>
        ) : null}
        {rows.map((_, i) => (
          <rect
            key={i}
            x={PAD.left + i * stepW}
            y={PAD.top}
            width={stepW}
            height={plotH}
            fill="transparent"
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
          />
        ))}
      </svg>
      {hovered ? (
        <div
          className="pointer-events-none absolute top-0 rounded-md border border-zinc-700 bg-zinc-950/95 px-2 py-1 text-[11px] shadow-lg"
          style={{ left: `${((PAD.left + ((hover ?? 0) + 0.5) * stepW) / W) * 100}%`, transform: "translateX(-50%)" }}
        >
          <div className="text-zinc-400">{hovered.step === 0 ? "at finalization" : `after ${formatDuration(hovered.offsetSec)}`}</div>
          <div className="font-mono text-zinc-100">{formatPusd(hovered.price)}</div>
        </div>
      ) : null}
    </div>
  );
}

/** The schedule as a table, with the funder's net cost if one reader buys at each step. */
export function ScheduleTable({ rows, bounty, currentStep }: { rows: ScheduleRow[]; bounty: bigint; currentStep?: number | null }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-zinc-500">
          <tr className="border-b border-zinc-800">
            <th className="py-1.5 pr-3 font-medium">Reader #</th>
            <th className="py-1.5 pr-3 font-medium">Buys at</th>
            <th className="py-1.5 pr-3 text-right font-medium">Pays</th>
            <th className="py-1.5 pr-3 text-right font-medium">Funder reimbursed</th>
            <th className="py-1.5 pr-3 text-right font-medium">Funder net cost</th>
            <th className="py-1.5 text-right font-medium">Beyond bounty</th>
          </tr>
        </thead>
        <tbody className="font-mono text-zinc-300">
          <tr className="border-b border-zinc-900 text-zinc-500">
            <td className="py-1.5 pr-3">funder</td>
            <td className="py-1.5 pr-3">creation</td>
            <td className="py-1.5 pr-3 text-right">{formatPusd(bounty, { unit: false })}</td>
            <td className="py-1.5 pr-3 text-right">0</td>
            <td className="py-1.5 pr-3 text-right">{formatPusd(bounty, { unit: false })}</td>
            <td className="py-1.5 text-right">0</td>
          </tr>
          {rows.map((r) => (
            <tr key={r.step} className={`border-b border-zinc-900 ${currentStep === r.step ? "bg-orange-500/10" : ""}`}>
              <td className="py-1.5 pr-3">{r.step + 1}</td>
              <td className="py-1.5 pr-3">{r.step === 0 ? "finalization" : `+${formatDuration(r.offsetSec)}`}</td>
              <td className="py-1.5 pr-3 text-right text-zinc-100">{formatPusd(r.price, { unit: false })}</td>
              <td className="py-1.5 pr-3 text-right">{formatPusd(r.reimbursed, { unit: false })}</td>
              <td className="py-1.5 pr-3 text-right text-orange-300">{formatPusd(r.funderNet, { unit: false })}</td>
              <td className="py-1.5 text-right">{formatPusd(r.toOther, { unit: false })}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-zinc-500">
        Assumes one reader per price step. Later readers keep paying the floor price; all amounts in pUSD.
      </p>
    </div>
  );
}
