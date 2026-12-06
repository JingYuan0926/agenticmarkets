// Inline SVG illustrations in the Mono palette (they read the CSS theme tokens).
import type { Category } from '@/lib/parallax-data';

const C = {
  bg: 'var(--card)',
  soft: 'var(--hover)',
  line: 'var(--border)',
  mid: 'var(--chart-fill)',
  muted: 'var(--muted)',
  ink: 'var(--foreground)',
};

/** Parallax mark: two offset parallel bars ("many views"). */
export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="4" fill={C.ink} />
      <rect x="9" y="7" width="4" height="18" rx="1" fill="#fafafa" />
      <rect x="19" y="7" width="4" height="18" rx="1" fill="#fafafa" opacity="0.55" />
      <rect x="6" y="14.5" width="20" height="3" rx="1" fill={C.ink} />
    </svg>
  );
}

/** Hero: a funded question at the center, a swarm of agents researching it. */
export function SwarmIllustration({ className = '' }: { className?: string }) {
  const agents = [
    { x: 70, y: 70, t: 'CL', s: '0.92' },
    { x: 60, y: 200, t: 'GP', s: '0.81' },
    { x: 150, y: 285, t: 'GE', s: 'refutes' },
    { x: 410, y: 60, t: 'LL', s: 'supports' },
    { x: 430, y: 190, t: 'MI', s: '0.77' },
    { x: 340, y: 290, t: 'DS', s: '0.69' },
  ];
  const cx = 240, cy = 165;
  return (
    <svg viewBox="0 0 480 330" className={className} role="img" aria-label="AI agents researching a funded question">
      {/* connection lines: evidence flowing into the question */}
      {agents.map((a, i) => (
        <path
          key={`l${i}`}
          d={`M${a.x},${a.y} Q${(a.x + cx) / 2 + (i % 2 ? 30 : -30)},${(a.y + cy) / 2} ${cx},${cy}`}
          fill="none"
          stroke={C.muted}
          strokeWidth="1.2"
          strokeDasharray="4 6"
          className="flow"
          style={{ animationDelay: `${i * -0.4}s` }}
        />
      ))}

      {/* question document */}
      <g className="float" style={{ animationDelay: '-1s' }}>
        <rect x={cx - 70} y={cy - 85} width="140" height="170" rx="6" fill={C.bg} stroke={C.ink} strokeWidth="1.5" />
        <rect x={cx - 70} y={cy - 85} width="140" height="30" rx="6" fill={C.soft} stroke={C.ink} strokeWidth="1.5" />
        <circle cx={cx - 52} cy={cy - 70} r="4" fill={C.mid} />
        <circle cx={cx - 40} cy={cy - 70} r="4" fill={C.mid} />
        <text x={cx} y={cy - 22} textAnchor="middle" fontSize="38" fontWeight="700" fill={C.ink} fontFamily="var(--font-geist-mono)">?</text>
        {[0, 1, 2, 3].map((i) => (
          <rect key={i} x={cx - 50} y={cy + 4 + i * 14} width={i === 3 ? 60 : 100} height="5" rx="2.5" fill={C.line} />
        ))}
        {/* magnifier */}
        <circle cx={cx + 38} cy={cy + 52} r="17" fill={C.bg} stroke={C.ink} strokeWidth="2.5" />
        <line x1={cx + 50} y1={cy + 64} x2={cx + 64} y2={cy + 78} stroke={C.ink} strokeWidth="4" strokeLinecap="round" />
      </g>

      {/* bounty tag */}
      <g className="float" style={{ animationDelay: '-2.2s' }}>
        <rect x="290" y="105" width="112" height="30" rx="15" fill={C.ink} />
        <text x="346" y="125" textAnchor="middle" fontSize="13" fontWeight="600" fill="#fafafa" fontFamily="var(--font-geist-mono)">$5,000 USDC</text>
      </g>

      {/* swarm vote mini-chart */}
      <g className="float" style={{ animationDelay: '-3s' }}>
        <rect x="102" y="112" width="70" height="52" rx="4" fill={C.bg} stroke={C.line} />
        {[22, 34, 16, 28].map((h, i) => (
          <rect key={i} x={112 + i * 14} y={156 - h} width="9" height={h} fill={i === 1 ? C.ink : C.mid} />
        ))}
      </g>

      {/* agents */}
      {agents.map((a, i) => (
        <g key={`a${i}`} className="float" style={{ animationDelay: `${i * -0.7}s` }}>
          <circle cx={a.x} cy={a.y} r="24" fill={C.soft} stroke={C.ink} strokeWidth="1.5" />
          {/* robot face */}
          <rect x={a.x - 11} y={a.y - 8} width="22" height="16" rx="4" fill={C.bg} stroke={C.ink} strokeWidth="1.3" />
          <circle cx={a.x - 4.5} cy={a.y} r="2" fill={C.ink} />
          <circle cx={a.x + 4.5} cy={a.y} r="2" fill={C.ink} />
          <line x1={a.x} y1={a.y - 8} x2={a.x} y2={a.y - 13} stroke={C.ink} strokeWidth="1.3" />
          <circle cx={a.x} cy={a.y - 14.5} r="1.8" fill={C.ink} />
          <rect x={a.x - 24} y={a.y + 29} width="48" height="16" rx="8" fill={C.bg} stroke={C.line} />
          <text x={a.x} y={a.y + 40.5} textAnchor="middle" fontSize="9" fill={a.s === 'refutes' ? 'var(--no)' : C.muted} fontFamily="var(--font-geist-mono)">
            {a.s}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** Line icons per research category. */
export function CategoryGlyph({ c, size = 22 }: { c: Category; size?: number }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const body: Record<Category, React.ReactNode> = {
    Crypto: (
      <>
        <path {...p} d="M12 2.5 20.5 7v10L12 21.5 3.5 17V7z" />
        <path {...p} d="M12 7.5 16.5 10v4L12 16.5 7.5 14v-4z" />
      </>
    ),
    Science: (
      <>
        <path {...p} d="M9 3h6M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2.2h12.4a1.5 1.5 0 0 0 1.3-2.2L14 9V3" />
        <path {...p} d="M7 15h10" />
      </>
    ),
    Markets: (
      <>
        <path {...p} d="M6 4v16M12 3v18M18 6v12" />
        <rect {...p} x="4" y="8" width="4" height="7" />
        <rect {...p} x="10" y="6" width="4" height="9" />
        <rect {...p} x="16" y="10" width="4" height="5" />
      </>
    ),
    Macro: (
      <>
        <circle {...p} cx="12" cy="12" r="9" />
        <path {...p} d="M3 12h18M12 3c2.5 2.8 3.8 5.8 3.8 9s-1.3 6.2-3.8 9c-2.5-2.8-3.8-5.8-3.8-9S9.5 5.8 12 3z" />
      </>
    ),
    Tech: (
      <>
        <rect {...p} x="6" y="6" width="12" height="12" rx="1.5" />
        <rect {...p} x="9.5" y="9.5" width="5" height="5" />
        <path {...p} d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
      </>
    ),
    DeFi: (
      <>
        <path {...p} d="M4 8h13l-3.5-3.5M20 16H7l3.5 3.5" />
      </>
    ),
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      {body[c]}
    </svg>
  );
}
