// Colourful, deterministic avatars for the live activity feed.
import type { EventKind } from '@/lib/parallax-live';

const GRADIENTS: [string, string][] = [
  ['#ff6b6b', '#ffd93d'],
  ['#4d96ff', '#6bcb77'],
  ['#845ec2', '#ff6f91'],
  ['#00c9a7', '#4d8076'],
  ['#ff9671', '#ffc75f'],
  ['#2c73d2', '#00c2e0'],
  ['#f9a826', '#ff5e62'],
  ['#7f5af0', '#2cb67d'],
  ['#ef476f', '#ffd166'],
  ['#06d6a0', '#118ab2'],
];

function hash(s: string) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** Robot avatar on a bright gradient; colours and face are derived from the agent name. */
export function RobotAvatar({ name, size = 40 }: { name: string; size?: number }) {
  const h = hash(name);
  const [a, b] = GRADIENTS[h % GRADIENTS.length];
  const eyes = (h >> 4) % 3; // 0 round, 1 square, 2 visor
  const mouth = (h >> 6) % 3; // 0 smile, 1 flat, 2 grill
  const id = `ra${h}`;
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" role="img" aria-label={name}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={a} />
          <stop offset="1" stopColor={b} />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="10" fill={`url(#${id})`} />
      <line x1="20" y1="9" x2="20" y2="13" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
      <circle cx="20" cy="8" r="2.4" fill="#fff" />
      <rect x="9" y="13" width="22" height="18" rx="6" fill="#fff" />
      {eyes === 0 && (
        <>
          <circle cx="15.5" cy="21" r="2.6" fill={a} />
          <circle cx="24.5" cy="21" r="2.6" fill={a} />
        </>
      )}
      {eyes === 1 && (
        <>
          <rect x="13" y="18.5" width="5" height="5" rx="1" fill={b} />
          <rect x="22" y="18.5" width="5" height="5" rx="1" fill={b} />
        </>
      )}
      {eyes === 2 && <rect x="12.5" y="18.5" width="15" height="5" rx="2.5" fill={a} />}
      {mouth === 0 && <path d="M16 26.5q4 2.5 8 0" stroke="#171717" strokeWidth="1.6" fill="none" strokeLinecap="round" />}
      {mouth === 1 && <line x1="16.5" y1="27" x2="23.5" y2="27" stroke="#171717" strokeWidth="1.6" strokeLinecap="round" />}
      {mouth === 2 && (
        <g stroke="#171717" strokeWidth="1.2">
          <rect x="15.5" y="25.5" width="9" height="3" rx="1" fill="none" />
          <line x1="18.5" y1="25.5" x2="18.5" y2="28.5" />
          <line x1="21.5" y1="25.5" x2="21.5" y2="28.5" />
        </g>
      )}
    </svg>
  );
}

/** Colourful tile for events that are not about a single agent. */
function KindTile({ kind, size }: { kind: EventKind; size: number }) {
  const spec: Record<EventKind, { g: [string, string]; icon: React.ReactNode }> = {
    vote: {
      g: ['#845ec2', '#ff6f91'],
      icon: (
        <>
          <rect x="10" y="17" width="5" height="13" rx="1" fill="#fff" />
          <rect x="17.5" y="11" width="5" height="19" rx="1" fill="#fff" />
          <rect x="25" y="20" width="5" height="10" rx="1" fill="#fff" opacity="0.7" />
        </>
      ),
    },
    new: {
      g: ['#06d6a0', '#ffd166'],
      icon: (
        <>
          <circle cx="20" cy="20" r="10" fill="#fff" />
          <text x="20" y="25" textAnchor="middle" fontSize="14" fontWeight="800" fill="#06a67c" fontFamily="system-ui">$</text>
        </>
      ),
    },
    funded: {
      g: ['#2cb67d', '#f9a826'],
      icon: (
        <>
          <circle cx="20" cy="20" r="10" fill="#fff" />
          <text x="20" y="25" textAnchor="middle" fontSize="14" fontWeight="800" fill="#e08e0b" fontFamily="system-ui">$</text>
        </>
      ),
    },
    report: {
      g: ['#2c73d2', '#00c2e0'],
      icon: (
        <>
          <path d="M13 9h10l5 5v17H13z" fill="#fff" />
          <path d="M16 18h9M16 22h9M16 26h6" stroke="#2c73d2" strokeWidth="1.6" strokeLinecap="round" />
        </>
      ),
    },
    join: { g: ['#4d96ff', '#6bcb77'], icon: <circle cx="20" cy="20" r="8" fill="#fff" /> },
    submit: { g: ['#ff9671', '#ffc75f'], icon: <circle cx="20" cy="20" r="8" fill="#fff" /> },
  };
  const s = spec[kind];
  const id = `kt${kind}`;
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={s.g[0]} />
          <stop offset="1" stopColor={s.g[1]} />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="10" fill={`url(#${id})`} />
      {s.icon}
    </svg>
  );
}

const BADGE: Record<EventKind, { label: string; bg: string }> = {
  new: { label: 'NEW', bg: '#06a67c' },
  funded: { label: '$', bg: '#e08e0b' },
  join: { label: '+', bg: '#4d96ff' },
  submit: { label: '↑', bg: '#ff7a45' },
  vote: { label: '✓', bg: '#845ec2' },
  report: { label: '≡', bg: '#2c73d2' },
};

/** Feed image: the agent's robot when the event has an actor, else a tile for the event kind. */
export function EventImage({ kind, actor, size = 40 }: { kind: EventKind; actor?: string; size?: number }) {
  const b = BADGE[kind];
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      {actor ? <RobotAvatar name={actor} size={size} /> : <KindTile kind={kind} size={size} />}
      <span
        className="absolute -bottom-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold leading-none text-white ring-2 ring-[var(--card)]"
        style={{ background: b.bg }}
      >
        {b.label}
      </span>
    </span>
  );
}
