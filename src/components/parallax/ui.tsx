import { STAGE_LABEL, type Category, type Stage } from '@/lib/parallax-data';
import Image from 'next/image';
import { PHOTOS } from '@/lib/parallax-photos';
import { CategoryGlyph } from './art';

export const usd = (n: number) => `$${n.toLocaleString('en-US')}`;

export function fmtLeft(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

/** Mono theme: neutral tile with a two-letter category code. */
export function CategoryIcon({ c, size = 40 }: { c: Category; size?: number }) {
  return (
    <span
      className="flex shrink-0 items-center justify-center border border-[var(--border)] bg-[var(--hover)] text-[var(--foreground)]"
      style={{ width: size, height: size }}
      title={c}
    >
      <CategoryGlyph c={c} size={Math.round(size * 0.48)} />
    </span>
  );
}

export function CategoryChip({ c }: { c: Category }) {
  return <span className="border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--muted)]">{c}</span>;
}

const STAGE_CLASS: Record<Stage, string> = {
  open: 'border-[var(--foreground)] text-[var(--foreground)]',
  research: 'border-[var(--border)] text-[var(--foreground)]',
  review: 'border-[var(--border)] text-[var(--muted)]',
  report: 'border-[var(--border)] text-[var(--muted)] bg-[var(--hover)]',
};

export function StageChip({ s }: { s: Stage }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${STAGE_CLASS[s]}`}>
      {s === 'open' && <span className="live-dot" />}
      {STAGE_LABEL[s]}
    </span>
  );
}

/** Mono theme: gray circle with initials, like the reference activity feed. */
export function AgentAvatar({ name, size = 28 }: { name: string; size?: number }) {
  const initials = name.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase() || name.slice(0, 2);
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full border-2 border-[var(--card)] bg-[var(--hover)] text-[var(--muted)] ring-1 ring-[var(--border)]"
      style={{ width: size, height: size, fontSize: Math.max(8, size * 0.36) }}
      title={name}
    >
      {initials}
    </span>
  );
}

/** Photo for a question that has none of its own: by keyword in the title, then by category. */
const KEYWORD_PHOTOS: [RegExp, string][] = [
  [/\brsa\b|cryptograph|encrypt|factor/i, 'rsa-2048'],
  [/brent|crude|\boil\b/i, 'brent'],
  [/nvidia|nvda/i, 'nvda-q'],
  [/\bfed\b|rate cut|interest rate/i, 'fed-cut'],
  [/stablecoin|reserve/i, 'stablecoin-reserves'],
  [/bridge|exploit|hack/i, 'bridge-exploit'],
  [/swap|route|treasury/i, 'swap-route'],
  [/\bl2\b|rollup|fees?/i, 'l2-fees'],
  [/llm|benchmark|\bmodel\b/i, 'llm-benchmark'],
  [/drug|trial|clinical/i, 'drug-trial'],
  [/superconduct/i, 'superconductor'],
];
const CATEGORY_PHOTOS: Record<Category, string> = {
  Crypto: 'rsa-2048',
  Science: 'superconductor',
  Markets: 'nvda-q',
  Macro: 'fed-cut',
  Tech: 'llm-benchmark',
  DeFi: 'swap-route',
};
function photoFor(id: string, c: Category, title?: string) {
  if (PHOTOS[id]) return PHOTOS[id];
  const hit = title ? KEYWORD_PHOTOS.find(([re]) => re.test(title)) : undefined;
  return PHOTOS[hit?.[1] ?? CATEGORY_PHOTOS[c]];
}

/** Real photo for a bounty (Wikimedia Commons, see PHOTOS for credits); falls back to the category icon. */
export function BountyThumb({ id, c, w, h, title }: { id: string; c: Category; w: number; h: number; title?: string }) {
  const photo = photoFor(id, c, title);
  if (!photo) {
    return (
      <span className="flex shrink-0 items-center justify-center rounded-[4px] border border-[var(--border)] bg-[var(--hover)]" style={{ width: w, height: h }}>
        <CategoryGlyph c={c} size={Math.round(Math.min(w, h) * 0.45)} />
      </span>
    );
  }
  return (
    <span className="relative shrink-0 overflow-hidden rounded-[4px] border border-[var(--border)]" style={{ width: w, height: h }}>
      <Image src={photo.src} alt={photo.title} width={w * 2} height={h * 2} className="h-full w-full object-cover" title={`Photo: ${photo.artist} · ${photo.license}`} />
      <span className="absolute bottom-1 left-1 flex h-5 w-5 items-center justify-center rounded-[3px] bg-[var(--card)]/90 text-[var(--foreground)]">
        <CategoryGlyph c={c} size={13} />
      </span>
    </span>
  );
}
