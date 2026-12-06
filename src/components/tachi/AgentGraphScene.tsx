'use client';

/**
 * 3D agent graph, ported from the teammate's AgentDiscussionGraph (cannes2026): dark space with
 * stars, glowing spheres, billboarded labels, curved links, slow auto-rotation and orbit controls.
 *
 * Mapping: the question is the central node, each agent is a main node around it, and each piece
 * of an agent's evidence (cited source, evidence for, evidence against) is a small satellite behind
 * that agent. Critiques are amber curved links between agents. Hover a node to see its details;
 * click it to pin the panel (so its links can be clicked).
 *
 * This module imports three.js. Load it only in the browser (see AgentGraph3D.tsx).
 */

import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Billboard, Line, OrbitControls, Stars, Text } from '@react-three/drei';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type CSSProperties, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import * as THREE from 'three';
import { clip, KIND_LABEL, VERDICT_LABEL, type EvidenceItem, type EvidenceKind, type GraphAgent, type GraphModel } from './agent-graph-model';
import type { Verdict } from '@/lib/tachi/view-types';

/* ── colours (teammate palette) ───────────────────────────────────────────── */

const YES_COLORS = ['#00ff88', '#22ffaa', '#44ff66', '#33ff99', '#55ff77', '#66ffaa'];
const NO_COLORS = ['#ff4455', '#ff6644', '#ff3333', '#ee5544'];
const INCONCLUSIVE_COLORS = ['#7fb2ff', '#8fa8ff', '#6fc3ff'];
const PENDING = '#cccccc';
const CRITIQUE = '#ffaa22';
const GOLD = '#ffd54a';
const QUESTION_NEUTRAL = '#c8f7dc';
const KIND_COLOR: Record<Exclude<EvidenceKind, 'source'>, string> = { for: '#7dffb8', against: '#ff8a95' };
/** At most this many satellites per agent; the hover panel still lists every item. */
const MAX_SATELLITES = 14;
/** Agents with more items than this show satellite labels only on hover. */
const ALWAYS_LABEL_MAX = 4;

function agentColor(verdict: Verdict | undefined, i: number): string {
  if (verdict === 'supports') return YES_COLORS[i % YES_COLORS.length];
  if (verdict === 'refutes') return NO_COLORS[i % NO_COLORS.length];
  if (verdict === 'inconclusive') return INCONCLUSIVE_COLORS[i % INCONCLUSIVE_COLORS.length];
  return PENDING;
}

function questionColor(verdict: Verdict | undefined): string {
  if (verdict === 'supports') return '#00ff88';
  if (verdict === 'refutes') return '#ff4455';
  if (verdict === 'inconclusive') return '#7fb2ff';
  return QUESTION_NEUTRAL;
}

function satelliteColor(item: EvidenceItem, agentCol: string): string {
  if (item.kind !== 'source') return KIND_COLOR[item.kind];
  return new THREE.Color(agentCol).lerp(new THREE.Color('#ffffff'), 0.35).getStyle();
}

/* ── helpers ──────────────────────────────────────────────────────────────── */

function seeded(seed: number): number {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/* ── layout ───────────────────────────────────────────────────────────────── */

interface Layout {
  center: THREE.Vector3;
  agents: THREE.Vector3[];
  satellites: THREE.Vector3[][];
}

function computeLayout(agents: GraphAgent[]): Layout {
  const center = new THREE.Vector3(0, 0, 0);
  const n = agents.length;
  const positions = agents.map((_, i) => {
    const angle = (i / Math.max(1, n)) * Math.PI * 2 + (seeded(i * 7 + 1) - 0.5) * 0.5;
    const radius = 8 + seeded(i * 13 + 3) * 3;
    const y = (seeded(i * 19 + 7) - 0.5) * 4;
    return new THREE.Vector3(radius * Math.cos(angle), y, radius * Math.sin(angle));
  });

  // Satellites sit on a small disc behind each agent (away from the centre), spread by the golden angle.
  const satellites = agents.map((a, i) => {
    const p = positions[i];
    const out = new THREE.Vector3(p.x, 0, p.z).normalize();
    const perp = new THREE.Vector3(-out.z, 0, out.x);
    return a.evidence.slice(0, MAX_SATELLITES).map((_, j) => {
      const theta = j * 2.39996 + seeded(i * 31 + 5) * Math.PI;
      const r = 0.9 + 0.6 * Math.sqrt(j);
      const depth = 3 + seeded(i * 23 + j * 11 + 9) * 0.9;
      return new THREE.Vector3(
        p.x + out.x * depth + perp.x * Math.cos(theta) * r,
        p.y + Math.sin(theta) * r * 0.85,
        p.z + out.z * depth + perp.z * Math.cos(theta) * r,
      );
    });
  });

  return { center, agents: positions, satellites };
}

/* ── hover target ─────────────────────────────────────────────────────────── */

type Target = { kind: 'question' } | { kind: 'agent'; a: number } | { kind: 'ev'; a: number; j: number };
const same = (x: Target | null, y: Target | null) => JSON.stringify(x) === JSON.stringify(y);

/* ── 3D pieces ────────────────────────────────────────────────────────────── */

type Clock = RefObject<number>;

const SCALE_NORMAL = new THREE.Vector3(1, 1, 1);
const SCALE_HOVERED = new THREE.Vector3(1.2, 1.2, 1.2);

/** Shows its children once the scene has run for `delay` seconds (staggered pop-in). */
function DelayedGroup({ clock, delay, children }: { clock: Clock; delay: number; children: ReactNode }) {
  const ref = useRef<THREE.Group>(null!);
  useFrame(() => {
    ref.current.visible = clock.current >= delay;
  });
  return (
    <group ref={ref} visible={false}>
      {children}
    </group>
  );
}

function QuestionNode({ position, color, clock, reduced, onOver, onOut, onClick }: { position: THREE.Vector3; color: string; clock: Clock; reduced: boolean; onOver: () => void; onOut: () => void; onClick: () => void }) {
  const meshRef = useRef<THREE.Mesh>(null!);
  const ringRef = useRef<THREE.Mesh>(null!);
  useFrame((state) => {
    const scaleIn = smoothstep(Math.min(clock.current / 0.8, 1));
    const t = reduced ? 0 : state.clock.elapsedTime;
    meshRef.current.scale.setScalar(scaleIn * (1 + Math.sin(t * 1.5) * 0.06));
    ringRef.current.scale.setScalar(scaleIn);
    ringRef.current.rotation.x = Math.PI / 2 + Math.sin(t * 0.5) * 0.1;
    ringRef.current.rotation.z = t * 0.2;
  });
  return (
    <group>
      <mesh
        ref={meshRef}
        position={position}
        onPointerOver={(e) => {
          e.stopPropagation();
          onOver();
        }}
        onPointerOut={onOut}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
      >
        <sphereGeometry args={[1.5, 48, 48]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={1.2} roughness={0.15} metalness={0.8} transparent opacity={0.92} />
      </mesh>
      <mesh ref={ringRef} position={position}>
        <torusGeometry args={[2.2, 0.03, 16, 64]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.8} transparent opacity={0.5} />
      </mesh>
    </group>
  );
}

function AgentSphere({ position, radius, color, hovered, clock, onOver, onOut, onClick }: { position: THREE.Vector3; radius: number; color: string; hovered: boolean; clock: Clock; onOver: () => void; onOut: () => void; onClick: () => void }) {
  const ref = useRef<THREE.Mesh>(null!);
  const matRef = useRef<THREE.MeshStandardMaterial>(null!);
  const target = useMemo(() => new THREE.Color(color), [color]);
  const white = useMemo(() => new THREE.Color('#eeeeee'), []);
  useFrame(() => {
    const cp = smoothstep(Math.min(clock.current / 1.5, 1));
    matRef.current.color.copy(white).lerp(target, cp);
    matRef.current.emissive.copy(white).lerp(target, cp);
    matRef.current.emissiveIntensity = 0.4 + (hovered ? 0.5 : 0) * cp;
    ref.current.scale.lerp(hovered ? SCALE_HOVERED : SCALE_NORMAL, 0.1);
  });
  return (
    <mesh
      ref={ref}
      position={position}
      onPointerOver={(e) => {
        e.stopPropagation();
        onOver();
      }}
      onPointerOut={onOut}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <sphereGeometry args={[radius, 32, 32]} />
      <meshStandardMaterial ref={matRef} color="#eeeeee" emissive="#eeeeee" emissiveIntensity={0.5} roughness={0.2} metalness={0.7} transparent opacity={0.9} />
    </mesh>
  );
}

/** Gold ring around the winning (or leading) agent. */
function WinnerRing({ position, radius, reduced }: { position: THREE.Vector3; radius: number; reduced: boolean }) {
  const ref = useRef<THREE.Mesh>(null!);
  useFrame((state) => {
    const t = reduced ? 0 : state.clock.elapsedTime;
    ref.current.rotation.x = Math.PI / 2 + Math.sin(t * 0.7) * 0.25;
    ref.current.rotation.z = t * 0.4;
  });
  return (
    <mesh ref={ref} position={position}>
      <torusGeometry args={[radius + 0.45, 0.05, 16, 64]} />
      <meshStandardMaterial color={GOLD} emissive={GOLD} emissiveIntensity={1.1} transparent opacity={0.85} />
    </mesh>
  );
}

function Satellite({ position, color, hovered, onOver, onOut, onClick }: { position: THREE.Vector3; color: string; hovered: boolean; onOver: () => void; onOut: () => void; onClick: () => void }) {
  const ref = useRef<THREE.Mesh>(null!);
  useFrame(() => {
    ref.current.scale.lerp(hovered ? SCALE_HOVERED : SCALE_NORMAL, 0.15);
  });
  return (
    <mesh
      ref={ref}
      position={position}
      onPointerOver={(e) => {
        e.stopPropagation();
        onOver();
      }}
      onPointerOut={onOut}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <sphereGeometry args={[0.2, 16, 16]} />
      <meshStandardMaterial color={color} emissive={color} emissiveIntensity={hovered ? 1 : 0.45} roughness={0.3} metalness={0.5} />
    </mesh>
  );
}

function NodeLabel({ position, text, color = '#ffffff', fontSize = 0.4, yOffset = 1.2 }: { position: THREE.Vector3; text: string; color?: string; fontSize?: number; yOffset?: number }) {
  const labelPos = useMemo(() => new THREE.Vector3(position.x, position.y + yOffset, position.z), [position, yOffset]);
  return (
    <Billboard position={labelPos}>
      <Text fontSize={fontSize} color={color} anchorX="center" anchorY="middle" outlineWidth={0.04} outlineColor="#000000">
        {text}
      </Text>
    </Billboard>
  );
}

function Connection({ start, end, color = '#ffffff', opacity = 0.3, lineWidth = 1 }: { start: THREE.Vector3; end: THREE.Vector3; color?: string; opacity?: number; lineWidth?: number }) {
  const points = useMemo(() => [start.toArray(), end.toArray()] as [number, number, number][], [start, end]);
  return <Line points={points} color={color} lineWidth={lineWidth} transparent opacity={opacity} />;
}

/** Quadratic curve that bows upwards; `lift` separates A→B from B→A. */
function curveOf(start: THREE.Vector3, end: THREE.Vector3, lift: number) {
  const mid = start.clone().add(end).multiplyScalar(0.5);
  mid.y += start.distanceTo(end) * lift;
  return new THREE.QuadraticBezierCurve3(start, mid, end);
}

function CurvedConnection({ start, end, lift, color, opacity = 0.2, lineWidth = 0.8 }: { start: THREE.Vector3; end: THREE.Vector3; lift: number; color: string; opacity?: number; lineWidth?: number }) {
  const points = useMemo(() => curveOf(start, end, lift).getPoints(24).map((p) => p.toArray() as [number, number, number]), [start, end, lift]);
  return <Line points={points} color={color} lineWidth={lineWidth} transparent opacity={opacity} />;
}

function FlowParticle({ start, end, color, speed = 0.4, offset = 0 }: { start: THREE.Vector3; end: THREE.Vector3; color: string; speed?: number; offset?: number }) {
  const ref = useRef<THREE.Mesh>(null!);
  useFrame((state) => {
    const t = (((state.clock.elapsedTime * speed + offset) % 1) + 1) % 1;
    ref.current.position.lerpVectors(start, end, t);
    (ref.current.material as THREE.MeshBasicMaterial).opacity = Math.sin(t * Math.PI) * 0.8;
  });
  return (
    <mesh ref={ref}>
      <sphereGeometry args={[0.06, 8, 8]} />
      <meshBasicMaterial color={color} transparent opacity={0.6} />
    </mesh>
  );
}

function CurvedFlowParticle({ start, end, lift, color, speed = 0.3, offset = 0 }: { start: THREE.Vector3; end: THREE.Vector3; lift: number; color: string; speed?: number; offset?: number }) {
  const ref = useRef<THREE.Mesh>(null!);
  const curve = useMemo(() => curveOf(start, end, lift), [start, end, lift]);
  useFrame((state) => {
    const t = (((state.clock.elapsedTime * speed + offset) % 1) + 1) % 1;
    curve.getPoint(t, ref.current.position);
    (ref.current.material as THREE.MeshBasicMaterial).opacity = Math.sin(t * Math.PI) * 0.9;
  });
  return (
    <mesh ref={ref}>
      <sphereGeometry args={[0.08, 8, 8]} />
      <meshBasicMaterial color={color} transparent opacity={0.6} />
    </mesh>
  );
}

/** Puts the camera at a distance that fits the graph for the canvas aspect ratio. */
function FitCamera({ homeRef }: { homeRef: RefObject<THREE.Vector3> }) {
  const { camera, size } = useThree();
  const bucket = size.width / Math.max(1, size.height) >= 1.6 ? 'wide' : size.width / Math.max(1, size.height) >= 1.1 ? 'mid' : 'narrow';
  useEffect(() => {
    const dist = bucket === 'wide' ? 23 : bucket === 'mid' ? 28 : 36;
    const pos = new THREE.Vector3(0, 0.42, 1).normalize().multiplyScalar(dist);
    homeRef.current.copy(pos);
    camera.position.copy(pos);
    camera.lookAt(0, 0, 0);
  }, [bucket, camera, homeRef]);
  return null;
}

/* ── scene ────────────────────────────────────────────────────────────────── */

type Controls = ComponentRef<typeof OrbitControls>;

function Scene({
  model,
  reduced,
  active,
  setHover,
  togglePin,
  controlsRef,
  home,
}: {
  model: GraphModel;
  reduced: boolean;
  active: Target | null;
  setHover: Dispatch<SetStateAction<Target | null>>;
  togglePin: (t: Target) => void;
  controlsRef: RefObject<Controls | null>;
  home: RefObject<THREE.Vector3>;
}) {
  // Seconds since the scene mounted, for the staggered pop-in. Reduced motion shows everything at once.
  const clock = useRef(reduced ? 1e6 : 0);
  useFrame((_, delta) => {
    clock.current += delta;
  });
  const layout = useMemo(() => computeLayout(model.agents), [model.agents]);
  const qColor = questionColor(model.winnerVerdict);
  const activeAgent = active && active.kind !== 'question' ? active.a : null;
  const out = (t: Target) => () => setHover((h) => (same(h, t) ? null : h));

  return (
    <>
      <Stars radius={100} depth={50} count={3000} factor={4} fade speed={reduced ? 0 : 0.5} />
      <ambientLight intensity={0.25} />
      <pointLight position={[0, 0, 0]} intensity={3} color={qColor} distance={50} decay={2} />
      <pointLight position={[20, 20, 20]} intensity={0.8} />
      <pointLight position={[-20, -10, -20]} intensity={0.4} />
      <FitCamera homeRef={home} />

      <QuestionNode
        position={layout.center}
        color={qColor}
        clock={clock}
        reduced={reduced}
        onOver={() => setHover({ kind: 'question' })}
        onOut={out({ kind: 'question' })}
        onClick={() => togglePin({ kind: 'question' })}
      />
      <DelayedGroup clock={clock} delay={0.6}>
        <NodeLabel position={layout.center} text={`Question #${model.questionId}`} color={qColor} fontSize={0.55} yOffset={2.2} />
        {model.winnerVerdict && model.winnerLabel === 'WINNER' && (
          <NodeLabel position={layout.center} text={`ANSWER: ${VERDICT_LABEL[model.winnerVerdict]}`} color={qColor} fontSize={0.3} yOffset={-2.1} />
        )}
      </DelayedGroup>

      {model.agents.map((agent, i) => {
        const pos = layout.agents[i];
        const color = agentColor(agent.verdict, i);
        const size = 0.35 + (agent.confidence ?? 0.5) * 0.65;
        const isActive = activeAgent === i;
        const target: Target = { kind: 'agent', a: i };
        const showSatLabels = isActive || agent.evidence.length <= ALWAYS_LABEL_MAX;
        const sub = [agent.verdict ? VERDICT_LABEL[agent.verdict] : 'NO VERDICT YET', agent.confidence !== undefined ? `${Math.round(agent.confidence * 100)}%` : null, `${agent.evidence.length} evidence`]
          .filter(Boolean)
          .join(' | ');
        return (
          <group key={agent.id}>
            <AgentSphere
              position={pos}
              radius={size}
              color={color}
              hovered={isActive}
              clock={clock}
              onOver={() => setHover(target)}
              onOut={out(target)}
              onClick={() => togglePin(target)}
            />
            {agent.winner && (
              <DelayedGroup clock={clock} delay={1.2}>
                <WinnerRing position={pos} radius={size} reduced={reduced} />
                <NodeLabel position={pos} text={model.winnerLabel ?? 'WINNER'} color={GOLD} fontSize={0.3} yOffset={size + 0.85} />
              </DelayedGroup>
            )}
            <DelayedGroup clock={clock} delay={1.0 + i * 0.06}>
              <NodeLabel position={pos} text={agent.name} color={color} fontSize={0.42} yOffset={agent.winner ? size + 1.35 : size + 0.6} />
              <NodeLabel position={pos} text={sub} color={color} fontSize={0.26} yOffset={-(size + 0.45)} />
            </DelayedGroup>
            <DelayedGroup clock={clock} delay={0.4 + i * 0.06}>
              <Connection start={layout.center} end={pos} color={color} opacity={isActive ? 0.8 : 0.5} lineWidth={isActive ? 2.5 : 1.5} />
            </DelayedGroup>

            {agent.evidence.slice(0, MAX_SATELLITES).map((ev, j) => {
              const evPos = layout.satellites[i][j];
              const evTarget: Target = { kind: 'ev', a: i, j };
              const evActive = same(active, evTarget);
              const evColor = satelliteColor(ev, color);
              return (
                <DelayedGroup key={j} clock={clock} delay={1.6 + i * 0.08 + j * 0.06}>
                  <Satellite position={evPos} color={evColor} hovered={evActive} onOver={() => setHover(evTarget)} onOut={out(evTarget)} onClick={() => togglePin(evTarget)} />
                  {(showSatLabels || evActive) && <NodeLabel position={evPos} text={ev.label} color={evActive ? '#ffffff' : '#cccccc'} fontSize={0.22} yOffset={0.42} />}
                  <Connection start={pos} end={evPos} color={evColor} opacity={isActive || evActive ? 0.6 : 0.3} lineWidth={isActive || evActive ? 1 : 0.7} />
                  {!reduced && <FlowParticle start={pos} end={evPos} color={evColor} speed={0.5} offset={i * 0.3 + j * 0.15} />}
                </DelayedGroup>
              );
            })}
          </group>
        );
      })}

      {model.critiques.map((c, k) => {
        const start = layout.agents[c.from];
        const end = layout.agents[c.to];
        const lift = c.from < c.to ? 0.25 : 0.4;
        const hl = activeAgent === c.from || activeAgent === c.to;
        return (
          <DelayedGroup key={`${c.from}>${c.to}`} clock={clock} delay={2.2 + k * 0.1}>
            <CurvedConnection start={start} end={end} lift={lift} color={CRITIQUE} opacity={hl ? 0.85 : 0.45} lineWidth={hl ? 2 : 1 + Math.min(c.count - 1, 2) * 0.5} />
            {!reduced && <CurvedFlowParticle start={start} end={end} lift={lift} color={CRITIQUE} speed={0.25} offset={k * 0.2} />}
          </DelayedGroup>
        );
      })}

      <OrbitControls
        ref={controlsRef}
        enablePan={false}
        enableZoom
        autoRotate={!reduced && !active}
        autoRotateSpeed={0.3}
        minDistance={8}
        maxDistance={60}
        enableDamping={!reduced}
      />
    </>
  );
}

/* ── HTML overlays ────────────────────────────────────────────────────────── */

const overlay: CSSProperties = {
  position: 'absolute',
  background: 'rgba(0,0,0,0.7)',
  borderRadius: 10,
  color: '#fff',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 12,
  lineHeight: 1.6,
  border: '1px solid rgba(255,255,255,0.12)',
  backdropFilter: 'blur(10px)',
};

const dot = (color: string) => <span aria-hidden style={{ color }}>&#9679;</span>;

function EvidenceRow({ item }: { item: EvidenceItem }) {
  const color = item.kind === 'source' ? '#e5e7eb' : KIND_COLOR[item.kind];
  return (
    <li className="break-words">
      <span style={{ color }}>{item.kind === 'for' ? '+ ' : item.kind === 'against' ? '− ' : '◦ '}</span>
      {item.kind === 'source' ? (
        <>
          {item.url ? (
            <a href={item.url} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-[#00ff88]">
              {item.text}
            </a>
          ) : (
            item.text
          )}
          {item.publisher && <span style={{ color: '#9ca3af' }}> · {item.publisher}</span>}
        </>
      ) : (
        item.text
      )}
    </li>
  );
}

function DetailPanel({ model, target, pinned, onClose }: { model: GraphModel; target: Target; pinned: boolean; onClose: () => void }) {
  let body: ReactNode;
  if (target.kind === 'question') {
    const winner = model.agents.find((a) => a.winner);
    body = (
      <>
        <div className="font-bold">Question #{model.questionId}</div>
        <div style={{ color: '#d1d5db' }}>{model.title}</div>
        <div style={{ color: '#9ca3af' }}>
          {model.agents.length} agents · {model.evidenceCount} evidence items · {model.critiques.reduce((n, c) => n + c.count, 0)} critiques
        </div>
        {winner && (
          <div style={{ color: GOLD }}>
            {model.winnerLabel === 'WINNER' ? 'Winner' : 'Leading'}: {winner.name}
            {winner.verdict ? ` · ${VERDICT_LABEL[winner.verdict]}` : ''}
          </div>
        )}
      </>
    );
  } else {
    const agent = model.agents[target.a];
    if (!agent) return null;
    if (target.kind === 'ev') {
      const item = agent.evidence[target.j];
      if (!item) return null;
      body = (
        <>
          <div className="font-bold" style={{ color: item.kind === 'source' ? '#e5e7eb' : KIND_COLOR[item.kind] }}>
            {KIND_LABEL[item.kind]}
          </div>
          <div className="break-words">{item.text}</div>
          {item.publisher && <div style={{ color: '#9ca3af' }}>{item.publisher}</div>}
          {item.url && (
            <a href={item.url} target="_blank" rel="noreferrer" className="block break-all underline underline-offset-2 hover:text-[#00ff88]">
              {clip(item.url, 90)} ↗
            </a>
          )}
          <div style={{ color: '#9ca3af' }}>Cited by {agent.name}</div>
        </>
      );
    } else {
      const groups = (['source', 'for', 'against'] as const).map((k) => ({ k, items: agent.evidence.filter((e) => e.kind === k) })).filter((g) => g.items.length > 0);
      body = (
        <>
          <div className="font-bold">
            {agent.name}
            {agent.winner && <span style={{ color: GOLD }}> · {model.winnerLabel}</span>}
          </div>
          <div style={{ color: '#9ca3af' }}>
            {agent.model}
            {agent.verdict ? ` · ${VERDICT_LABEL[agent.verdict]}` : ' · no verdict yet'}
            {agent.confidence !== undefined ? ` · ${Math.round(agent.confidence * 100)}% confidence` : ''}
          </div>
          {agent.verdictText && <div className="break-words" style={{ color: '#d1d5db' }}>{clip(agent.verdictText, 220)}</div>}
          {groups.length === 0 ? (
            <div style={{ color: '#9ca3af' }}>No readable evidence. Evidence appears once this wallet can read the agent’s report.</div>
          ) : (
            groups.map((g) => (
              <div key={g.k} className="mt-1">
                <div style={{ color: g.k === 'source' ? '#e5e7eb' : KIND_COLOR[g.k], fontWeight: 700 }}>
                  {KIND_LABEL[g.k]} ({g.items.length})
                </div>
                <ul className="flex flex-col gap-0.5">
                  {g.items.map((item, i) => (
                    <EvidenceRow key={i} item={item} />
                  ))}
                </ul>
              </div>
            ))
          )}
        </>
      );
    }
  }

  return (
    <div style={{ ...overlay, left: 12, bottom: 12, padding: '10px 14px' }} className="z-10 max-h-[calc(100%-24px)] w-[min(380px,calc(100%-24px))] overflow-y-auto">
      {pinned && (
        <button type="button" onClick={onClose} aria-label="Close details" className="float-right ml-2 rounded px-1.5 text-[#9ca3af] hover:bg-white/10 hover:text-white">
          ×
        </button>
      )}
      {body}
    </div>
  );
}

function Legend() {
  return (
    <div style={{ ...overlay, top: 12, left: 12, padding: '8px 12px', fontSize: 11, lineHeight: 1.7 }} className="pointer-events-none z-10 hidden sm:block">
      <div>
        {dot('#00ff88')} YES &nbsp;{dot('#ff4455')} NO &nbsp;{dot('#7fb2ff')} inconclusive
      </div>
      <div>
        {dot('#e5e7eb')} source &nbsp;{dot(KIND_COLOR.for)} for &nbsp;{dot(KIND_COLOR.against)} against
      </div>
      <div>
        <span style={{ color: CRITIQUE }}>&#8212;</span> critique &nbsp;<span style={{ color: GOLD }}>&#9711;</span> winner
      </div>
      <div style={{ color: '#9ca3af' }}>Node size = confidence</div>
    </div>
  );
}

const btn = 'flex h-8 w-8 items-center justify-center rounded-md border border-white/15 bg-black/70 text-base text-white backdrop-blur hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#00ff88]';

/* ── exported canvas ──────────────────────────────────────────────────────── */

export default function AgentGraphScene({ model, reduced }: { model: GraphModel; reduced: boolean }) {
  const [hover, setHover] = useState<Target | null>(null);
  const [pinned, setPinned] = useState<Target | null>(null);
  const controlsRef = useRef<Controls | null>(null);
  const home = useRef(new THREE.Vector3(0, 13, 26));
  const active = pinned ?? hover;
  const togglePin = useCallback((t: Target) => setPinned((p) => (same(p, t) ? null : t)), []);

  // The page keeps the mouse wheel: stop wheel events before OrbitControls sees them.
  // Zoom stays available through the buttons and through pinch on touch screens.
  const keepWheel = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const stop = (e: WheelEvent) => e.stopPropagation();
    el.addEventListener('wheel', stop, { capture: true });
    return () => el.removeEventListener('wheel', stop, { capture: true });
  }, []);

  const zoom = (factor: number) => {
    const c = controlsRef.current;
    if (!c) return;
    const dir = c.object.position.clone().sub(c.target);
    dir.setLength(Math.min(c.maxDistance, Math.max(c.minDistance, dir.length() * factor)));
    c.object.position.copy(c.target).add(dir);
    c.update();
  };
  const reset = () => {
    const c = controlsRef.current;
    if (!c) return;
    c.target.set(0, 0, 0);
    c.object.position.copy(home.current);
    c.update();
    setPinned(null);
  };

  return (
    <div ref={keepWheel} className="relative h-full w-full" style={{ background: '#000', cursor: hover ? 'pointer' : 'grab' }}>
      <Canvas camera={{ position: [0, 13, 26], fov: 55 }} dpr={[1, 2]} onPointerMissed={() => setPinned(null)} aria-hidden>
        <Scene model={model} reduced={reduced} active={active} setHover={setHover} togglePin={togglePin} controlsRef={controlsRef} home={home} />
      </Canvas>

      <Legend />

      <div className="absolute right-3 top-3 z-10 flex flex-col gap-1.5">
        <button type="button" className={btn} onClick={() => zoom(0.8)} aria-label="Zoom in">
          +
        </button>
        <button type="button" className={btn} onClick={() => zoom(1.25)} aria-label="Zoom out">
          −
        </button>
        <button type="button" className={btn} onClick={reset} aria-label="Reset view" title="Reset view">
          ⟲
        </button>
      </div>

      {model.agents.length === 0 && (
        <div style={{ ...overlay, left: '50%', bottom: 16, transform: 'translateX(-50%)', padding: '6px 12px' }} className="pointer-events-none z-10">
          Agents appear when they commit.
        </div>
      )}

      {active ? (
        <DetailPanel model={model} target={active} pinned={pinned !== null} onClose={() => setPinned(null)} />
      ) : (
        <div style={{ ...overlay, right: 12, bottom: 12, padding: '4px 10px', fontSize: 11, color: '#9ca3af' }} className="pointer-events-none z-10">
          Drag to rotate · pinch or +/− to zoom · hover or click a node
        </div>
      )}
    </div>
  );
}
