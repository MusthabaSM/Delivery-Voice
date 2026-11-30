'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ArrowUp, CornerDownLeft, CornerDownRight, MapPinCheckInside } from 'lucide-react';

const WORLD_W = 1440;
const WORLD_H = 560;
const LENS_ZOOM = 1.38;

interface RouteWaypoint {
  x: number;
  y: number;
}

// Positioned in the right-side zone (~x: 785..1156, y: 225..355) for desktop 40/60 split,
// and dynamically framed on mobile when stacked below the headline.
const ACTIVE_ROUTE_POINTS: RouteWaypoint[] = [
  { x: 785, y: 225 }, // Pickup Point
  { x: 975, y: 225 }, // Corner Pharmacy junction
  { x: 975, y: 355 }, // Main Gate turn
  { x: 1135, y: 355 }, // Side Alley approach
  { x: 1156, y: 336 }, // Customer Gate entrance
];

const ACTIVE_ROUTE_D = ACTIVE_ROUTE_POINTS.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

interface SegmentMeta {
  start: RouteWaypoint;
  end: RouteWaypoint;
  len: number;
  angleDeg: number;
  cumStart: number;
}

const { ROUTE_SEGMENTS, ROUTE_TOTAL_LEN } = (() => {
  const segs: SegmentMeta[] = [];
  let total = 0;
  for (let i = 0; i < ACTIVE_ROUTE_POINTS.length - 1; i++) {
    const start = ACTIVE_ROUTE_POINTS[i];
    const end = ACTIVE_ROUTE_POINTS[i + 1];
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.hypot(dx, dy);
    const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    segs.push({ start, end, len, angleDeg, cumStart: total });
    total += len;
  }
  return { ROUTE_SEGMENTS: segs, ROUTE_TOTAL_LEN: total };
})();

function sampleRouteAt(u: number): { x: number; y: number; angleDeg: number } {
  let progress = 0;
  if (u <= 0.06) {
    progress = 0;
  } else if (u >= 0.88) {
    progress = 1;
  } else {
    progress = (u - 0.06) / 0.82;
  }

  const targetDist = progress * ROUTE_TOTAL_LEN;
  for (let i = 0; i < ROUTE_SEGMENTS.length; i++) {
    const seg = ROUTE_SEGMENTS[i];
    if (targetDist <= seg.cumStart + seg.len || i === ROUTE_SEGMENTS.length - 1) {
      const localT = seg.len > 0 ? Math.min(1, Math.max(0, (targetDist - seg.cumStart) / seg.len)) : 0;
      return {
        x: seg.start.x + (seg.end.x - seg.start.x) * localT,
        y: seg.start.y + (seg.end.y - seg.start.y) * localT,
        angleDeg: seg.angleDeg,
      };
    }
  }
  const last = ACTIVE_ROUTE_POINTS[ACTIVE_ROUTE_POINTS.length - 1];
  return { x: last.x, y: last.y, angleDeg: -45 };
}

type GuidanceKind = 'straight' | 'right' | 'left' | 'arrived';

interface GuidanceStep {
  kind: GuidanceKind;
  instruction: string;
  landmarkBadge: string;
  voiceLabel: string;
}

function getGuidanceForProgress(u: number): GuidanceStep {
  if (u < 0.27) {
    return {
      kind: 'straight',
      instruction: 'Follow main lane east',
      landmarkBadge: 'Pickup confirmed',
      voiceLabel: 'Departing pickup point',
    };
  }
  if (u < 0.54) {
    return {
      kind: 'right',
      instruction: 'Turn right past Corner Pharmacy',
      landmarkBadge: 'Shared landmark',
      voiceLabel: 'Right turn ahead',
    };
  }
  if (u < 0.79) {
    return {
      kind: 'left',
      instruction: 'Turn left after Main Gate',
      landmarkBadge: 'Verified turn cue',
      voiceLabel: 'Passing gate landmark',
    };
  }
  return {
    kind: 'arrived',
    instruction: 'Use Side Gate entrance on left',
    landmarkBadge: 'Entrance verified',
    voiceLabel: 'Customer entrance reached',
  };
}

function GuidanceIcon({ kind }: { kind: GuidanceKind }) {
  switch (kind) {
    case 'right':
      return <CornerDownRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case 'left':
      return <CornerDownLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case 'arrived':
      return <MapPinCheckInside className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    default:
      return <ArrowUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  }
}

interface ScooterSpriteProps {
  x: number;
  y: number;
  angleDeg: number;
  primary?: boolean;
  enriched?: boolean;
}

/**
 * Top-down universal delivery scooter silhouette (front facing +X at angleDeg=0).
 */
function DeliveryScooter({ x, y, angleDeg, primary = false, enriched = false }: ScooterSpriteProps) {
  const boxFill = primary
    ? enriched
      ? '#2563EB'
      : '#64748B'
    : enriched
      ? '#475569'
      : '#94A3B8';
  const bodyFill = primary && enriched ? '#1E40AF' : '#334155';
  const helmetFill = primary && enriched ? '#0F172A' : '#475569';
  const opacity = primary ? 1 : enriched ? 0.92 : 0.65;

  return (
    <g transform={`translate(${x}, ${y}) rotate(${angleDeg})`} opacity={opacity}>
      {primary && enriched && (
        <>
          <circle r="22" fill="#2563EB" opacity="0.12" />
          <circle r="13.5" fill="#2563EB" opacity="0.18" />
          <path d="M 8 -4 L 28 -11 L 28 11 L 8 4 Z" fill="#2563EB" opacity="0.14" />
        </>
      )}

      <ellipse cx="-1" cy="2" rx="12" ry="6" fill="#0F172A" opacity={enriched ? 0.16 : 0.08} />
      <rect x="7" y="-2" width="6.5" height="4" rx="2" fill="#0F172A" />
      <rect x="-8" y="-4" width="17" height="8" rx="4" fill={bodyFill} />
      <rect
        x="-12.5"
        y="-5.2"
        width="8.5"
        height="10.4"
        rx="2"
        fill={boxFill}
        stroke="#FFFFFF"
        strokeWidth="1"
      />
      <path d="M 5.5 -6 L 7 -4 L 7 4 L 5.5 6" fill="none" stroke="#0F172A" strokeWidth="1.7" strokeLinecap="round" />
      <ellipse cx="0" cy="0" rx="3.5" ry="4.4" fill={helmetFill} />
      <circle cx="1.2" cy="0" r="3" fill="#FFFFFF" stroke={helmetFill} strokeWidth="1.4" />
      <circle cx="12.5" cy="0" r="1.4" fill={primary && enriched ? '#93C5FD' : '#E2E8F0'} />
    </g>
  );
}

const CITY_BUILDINGS = [
  // Far-left & left backdrop blocks
  { x: 24, y: 20, w: 74, h: 52 },
  { x: 146, y: 20, w: 120, h: 52 },
  { x: 316, y: 22, w: 118, h: 50 },
  { x: 486, y: 20, w: 112, h: 52 },
  { x: 646, y: 20, w: 120, h: 52 },
  { x: 816, y: 22, w: 132, h: 50 },
  { x: 1002, y: 20, w: 140, h: 52 },
  { x: 1198, y: 22, w: 110, h: 50 },

  // Mid-upper row
  { x: 24, y: 120, w: 74, h: 80 },
  { x: 146, y: 120, w: 120, h: 80 },
  { x: 316, y: 122, w: 118, h: 78 },
  { x: 486, y: 120, w: 112, h: 80 },
  { x: 646, y: 120, w: 58, h: 80 },
  { x: 720, y: 122, w: 48, h: 78 }, // Pickup block
  { x: 816, y: 120, w: 72, h: 80 },
  { x: 902, y: 124, w: 50, h: 74 }, // Corner Pharmacy block
  { x: 1196, y: 120, w: 112, h: 80 },

  // Mid-lower row
  { x: 24, y: 252, w: 74, h: 78 },
  { x: 146, y: 252, w: 120, h: 78 },
  { x: 486, y: 252, w: 112, h: 78 },
  { x: 646, y: 252, w: 120, h: 78 },
  { x: 816, y: 254, w: 66, h: 74 },
  { x: 896, y: 254, w: 54, h: 74 },
  { x: 1002, y: 252, w: 78, h: 78 }, // Main Gate block
  { x: 1094, y: 252, w: 54, h: 78 }, // Customer residence block
  { x: 1196, y: 254, w: 112, h: 74 },

  // Bottom row
  { x: 24, y: 382, w: 74, h: 68 },
  { x: 146, y: 382, w: 120, h: 68 },
  { x: 316, y: 382, w: 118, h: 68 },
  { x: 486, y: 382, w: 112, h: 68 },
  { x: 646, y: 382, w: 120, h: 68 },
  { x: 816, y: 382, w: 132, h: 68 },
  { x: 1002, y: 382, w: 142, h: 68 },
  { x: 1196, y: 382, w: 114, h: 68 },
];

interface CityWorldLayerProps {
  enriched: boolean;
  heroScooter: { x: number; y: number; angleDeg: number };
  peerScooters: Array<{ x: number; y: number; angleDeg: number }>;
  pulsePhase: number;
}

function CityWorldLayer({ enriched, heroScooter, peerScooters, pulsePhase }: CityWorldLayerProps) {
  const roadMainStroke = enriched ? '#FFFFFF' : '#E2E8F0';
  const roadEdgeStroke = enriched ? '#CBD5E1' : '#E2E8F0';
  const blockFill = enriched ? '#FFFFFF' : '#F1F5F9';
  const blockStroke = enriched ? '#CBD5E1' : '#E2E8F0';
  const parkFill = enriched ? '#CCFBF1' : '#E2E8F0';
  const parkTreeFill = enriched ? '#0D9488' : '#CBD5E1';

  return (
    <g>
      <rect x="-240" y="-120" width={WORLD_W + 480} height={WORLD_H + 240} fill={enriched ? '#F1F5F9' : '#F8FAFC'} />

      {/* Park / Open Courtyard Squares */}
      <g>
        <rect x="316" y="252" width="118" height="78" rx="8" fill={parkFill} opacity={enriched ? 0.55 : 0.45} />
        <rect x="1002" y="120" width="144" height="80" rx="8" fill={parkFill} opacity={enriched ? 0.55 : 0.45} />
        {[
          [344, 278],
          [380, 302],
          [410, 274],
          [1032, 144],
          [1070, 170],
          [1112, 146],
        ].map(([cx, cy], i) => (
          <circle
            key={i}
            cx={cx}
            cy={cy}
            r="8"
            fill={parkTreeFill}
            opacity={enriched ? 0.3 : 0.35}
          />
        ))}
      </g>

      {/* Curved Perimeter Arterials */}
      <g fill="none">
        <path d="M 40 560 Q 250 320 520 -40" stroke={roadEdgeStroke} strokeWidth="22" />
        <path d="M 40 560 Q 250 320 520 -40" stroke={roadMainStroke} strokeWidth="17" />
        <path d="M 1255 -40 Q 1330 220 1410 560" stroke={roadEdgeStroke} strokeWidth="22" />
        <path d="M 1255 -40 Q 1330 220 1410 560" stroke={roadMainStroke} strokeWidth="17" />
      </g>

      {/* Orthogonal Street Grid Outlines */}
      <g stroke={roadEdgeStroke} strokeLinecap="square" fill="none">
        <line x1="-240" y1="95" x2={WORLD_W + 240} y2="95" strokeWidth="24" />
        <line x1="-240" y1="225" x2={WORLD_W + 240} y2="225" strokeWidth="28" />
        <line x1="-240" y1="355" x2={WORLD_W + 240} y2="355" strokeWidth="24" />
        <line x1="-240" y1="475" x2={WORLD_W + 240} y2="475" strokeWidth="20" />

        <line x1="120" y1="-120" x2="120" y2={WORLD_H + 120} strokeWidth="22" />
        <line x1="290" y1="-120" x2="290" y2={WORLD_H + 120} strokeWidth="22" />
        <line x1="460" y1="-120" x2="460" y2={WORLD_H + 120} strokeWidth="22" />
        <line x1="620" y1="-120" x2="620" y2={WORLD_H + 120} strokeWidth="24" />
        <line x1="790" y1="-120" x2="790" y2={WORLD_H + 120} strokeWidth="24" />
        <line x1="975" y1="-120" x2="975" y2={WORLD_H + 120} strokeWidth="26" />
        <line x1="1170" y1="-120" x2="1170" y2={WORLD_H + 120} strokeWidth="22" />
        <line x1="1330" y1="-120" x2="1330" y2={WORLD_H + 120} strokeWidth="20" />
      </g>

      {/* Road Inner Surfaces */}
      <g stroke={roadMainStroke} strokeLinecap="square" fill="none">
        <line x1="-240" y1="95" x2={WORLD_W + 240} y2="95" strokeWidth="19" />
        <line x1="-240" y1="225" x2={WORLD_W + 240} y2="225" strokeWidth="23" />
        <line x1="-240" y1="355" x2={WORLD_W + 240} y2="355" strokeWidth="19" />
        <line x1="-240" y1="475" x2={WORLD_W + 240} y2="475" strokeWidth="15" />

        <line x1="120" y1="-120" x2="120" y2={WORLD_H + 120} strokeWidth="17" />
        <line x1="290" y1="-120" x2="290" y2={WORLD_H + 120} strokeWidth="17" />
        <line x1="460" y1="-120" x2="460" y2={WORLD_H + 120} strokeWidth="17" />
        <line x1="620" y1="-120" x2="620" y2={WORLD_H + 120} strokeWidth="19" />
        <line x1="790" y1="-120" x2="790" y2={WORLD_H + 120} strokeWidth="19" />
        <line x1="975" y1="-120" x2="975" y2={WORLD_H + 120} strokeWidth="21" />
        <line x1="1170" y1="-120" x2="1170" y2={WORLD_H + 120} strokeWidth="17" />
        <line x1="1330" y1="-120" x2="1330" y2={WORLD_H + 120} strokeWidth="15" />
      </g>

      {/* Architectural Buildings */}
      <g>
        {CITY_BUILDINGS.map((b, idx) => (
          <g key={idx}>
            <rect
              x={b.x}
              y={b.y}
              width={b.w}
              height={b.h}
              rx="4"
              fill={blockFill}
              stroke={blockStroke}
              strokeWidth="1"
            />
            {enriched && b.w > 60 && (
              <rect
                x={b.x + 7}
                y={b.y + 7}
                width={b.w - 14}
                height={b.h - 14}
                rx="2"
                fill="none"
                stroke="#E2E8F0"
                strokeWidth="0.9"
              />
            )}
          </g>
        ))}
      </g>

      {/* Route Polyline: subtle dashed baseline outside, crisp blue route inside lens */}
      {!enriched ? (
        <path
          d={ACTIVE_ROUTE_D}
          fill="none"
          stroke="#94A3B8"
          strokeWidth="3.5"
          strokeDasharray="6 6"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.55"
        />
      ) : (
        <g>
          <path
            d={ACTIVE_ROUTE_D}
            fill="none"
            stroke="#BFDBFE"
            strokeWidth="10"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={ACTIVE_ROUTE_D}
            fill="none"
            stroke="#2563EB"
            strokeWidth="4.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={ACTIVE_ROUTE_D}
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.6"
            strokeDasharray="5 9"
            strokeDashoffset={-pulsePhase * 56}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.85"
          />
        </g>
      )}

      {/* Outer baseline dots vs. Phone-lens Shared Knowledge Markers */}
      {!enriched ? (
        <g opacity="0.6">
          <circle cx="785" cy="225" r="6" fill="#64748B" />
          <circle cx="1156" cy="336" r="6" fill="#64748B" />
        </g>
      ) : (
        <g>
          {/* Pickup Point */}
          <g transform="translate(785, 225)">
            <circle r="10" fill="#0F172A" opacity="0.12" />
            <circle r="6.5" fill="#0F172A" stroke="#FFFFFF" strokeWidth="2" />
            <g transform="translate(-26, -28)">
              <rect width="52" height="17" rx="8.5" fill="#0F172A" />
              <text
                x="26"
                y="11.5"
                textAnchor="middle"
                fill="#FFFFFF"
                fontSize="8.5"
                fontWeight="700"
                fontFamily="var(--font-inter), system-ui, sans-serif"
              >
                Pickup
              </text>
            </g>
          </g>

          {/* Shared Landmark 1: Corner Pharmacy */}
          <g transform="translate(952, 200)">
            <circle r="11" fill="#0D9488" opacity="0.18" />
            <circle r="6" fill="#0D9488" stroke="#FFFFFF" strokeWidth="1.8" />
            <g transform="translate(-44, -27)">
              <rect width="88" height="17" rx="8.5" fill="#CCFBF1" stroke="#0D9488" strokeWidth="1" />
              <text
                x="44"
                y="11.5"
                textAnchor="middle"
                fill="#0F172A"
                fontSize="8"
                fontWeight="600"
                fontFamily="var(--font-inter), system-ui, sans-serif"
              >
                Corner Pharmacy
              </text>
            </g>
          </g>

          {/* Shared Landmark 2: Main Gate */}
          <g transform="translate(998, 302)">
            <circle r="10" fill="#0D9488" opacity="0.18" />
            <circle r="5.5" fill="#0D9488" stroke="#FFFFFF" strokeWidth="1.8" />
            <g transform="translate(10, -9)">
              <rect width="62" height="17" rx="8.5" fill="#CCFBF1" stroke="#0D9488" strokeWidth="1" />
              <text
                x="31"
                y="11.5"
                textAnchor="middle"
                fill="#0F172A"
                fontSize="8"
                fontWeight="600"
                fontFamily="var(--font-inter), system-ui, sans-serif"
              >
                Main Gate
              </text>
            </g>
          </g>

          {/* Customer Entrance Pin */}
          <g transform="translate(1156, 336)">
            <circle r={11 + Math.sin(pulsePhase * Math.PI * 2) * 3} fill="#0D9488" opacity="0.2" />
            <circle r="6.5" fill="#0D9488" stroke="#FFFFFF" strokeWidth="2" />
            <g transform="translate(-42, -29)">
              <rect width="84" height="17" rx="8.5" fill="#0D9488" />
              <text
                x="42"
                y="11.5"
                textAnchor="middle"
                fill="#FFFFFF"
                fontSize="8"
                fontWeight="700"
                fontFamily="var(--font-inter), system-ui, sans-serif"
              >
                Customer Gate
              </text>
            </g>
          </g>
        </g>
      )}

      {/* Peer Delivery Scooters across left and right corridors */}
      {peerScooters.map((sc, idx) => (
        <DeliveryScooter key={idx} x={sc.x} y={sc.y} angleDeg={sc.angleDeg} enriched={enriched} />
      ))}

      {/* Active Hero Delivery Scooter */}
      <DeliveryScooter
        x={heroScooter.x}
        y={heroScooter.y}
        angleDeg={heroScooter.angleDeg}
        primary
        enriched={enriched}
      />
    </g>
  );
}

export function DeliveryPhoneLensMap() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);

  const [metrics, setMetrics] = useState({
    w: 1366,
    h: 640,
    cx0: 960,
    cy0: 320,
    slotW: 720,
    slotH: 580,
    sw: 274,
    sh: 384,
  });
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;

  const [reducedMotion, setReducedMotion] = useState(false);
  const [animTime, setAnimTime] = useState(0.38);

  const pointerOffsetRef = useRef<{ active: boolean; targetX: number; targetY: number }>({
    active: false,
    targetX: 0,
    targetY: 0,
  });
  const [lensOffset, setLensOffset] = useState({ x: 0, y: 0 });
  const lensOffsetRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    const measure = () => {
      const c = containerRef.current;
      const slot = slotRef.current;
      const scr = screenRef.current;
      if (!c || !slot || !scr) return;
      const cr = c.getBoundingClientRect();
      const sr = slot.getBoundingClientRect();
      const vr = scr.getBoundingClientRect();
      if (cr.width > 0 && cr.height > 0 && sr.width > 0 && vr.width > 0) {
        setMetrics({
          w: cr.width,
          h: cr.height,
          cx0: sr.left + sr.width / 2 - cr.left,
          cy0: sr.top + sr.height / 2 - cr.top,
          slotW: sr.width,
          slotH: sr.height,
          sw: vr.width,
          sh: vr.height,
        });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (containerRef.current) ro.observe(containerRef.current);
    if (slotRef.current) ro.observe(slotRef.current);
    if (screenRef.current) ro.observe(screenRef.current);
    return () => ro.disconnect();
  }, []);

  // Derive shared camera projection for outer map + inner magnified lens
  const isDesktopSplit = metrics.w >= 768;
  const worldScale = isDesktopSplit
    ? Math.max(metrics.w / WORLD_W, metrics.h / WORLD_H)
    : Math.max(metrics.w / 620, metrics.h / 620);
  const anchorWorldX = isDesktopSplit ? WORLD_W / 2 : 970;
  const anchorWorldY = isDesktopSplit ? WORLD_H / 2 : 210;

  useEffect(() => {
    if (reducedMotion) return;
    let rafId = 0;
    let startTs = 0;

    const tick = (now: number) => {
      if (!startTs) startTs = now;
      const elapsedSec = (now - startTs) / 1000;
      const nextU = (0.38 + elapsedSec / 18) % 1;
      setAnimTime(nextU);

      const m = metricsRef.current;
      const desktop = m.w >= 768;
      const scaleK = desktop
        ? Math.max(m.w / WORLD_W, m.h / WORLD_H)
        : Math.max(m.w / 620, m.h / 620);
      const ax = desktop ? WORLD_W / 2 : 970;
      const ay = desktop ? WORLD_H / 2 : 210;

      // World point currently under the phone's resting slot center
      const restWorldX = ax + (m.cx0 - m.w / 2) / scaleK;
      const restWorldY = ay + (m.cy0 - m.h / 2) / scaleK;

      const activePos = sampleRouteAt(nextU);
      const maxDx = Math.min(125, Math.max(16, (m.slotW - (m.sw + 24)) / 2));
      const maxDy = Math.min(28, Math.max(10, (m.slotH - (m.sh + 24)) / 2));

      const idleTargetX = Math.max(-maxDx, Math.min(maxDx, (activePos.x - restWorldX) * scaleK * 0.85));
      const idleTargetY = Math.max(-maxDy, Math.min(maxDy, (activePos.y - restWorldY) * scaleK * 0.6));

      const destX = pointerOffsetRef.current.active ? pointerOffsetRef.current.targetX : idleTargetX;
      const destY = pointerOffsetRef.current.active ? pointerOffsetRef.current.targetY : idleTargetY;

      const cur = lensOffsetRef.current;
      const nx = cur.x + (destX - cur.x) * 0.08;
      const ny = cur.y + (destY - cur.y) * 0.08;
      if (Math.abs(nx - cur.x) > 0.05 || Math.abs(ny - cur.y) > 0.05) {
        lensOffsetRef.current = { x: nx, y: ny };
        setLensOffset({ x: nx, y: ny });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [reducedMotion]);

  const updatePointerTarget = (e: ReactPointerEvent<HTMLElement>) => {
    const slot = slotRef.current;
    if (!slot) return;
    const sr = slot.getBoundingClientRect();
    const m = metricsRef.current;
    const maxDx = Math.min(125, Math.max(16, (sr.width - (m.sw + 24)) / 2));
    const maxDy = Math.min(28, Math.max(10, (sr.height - (m.sh + 24)) / 2));

    // Map pointer position smoothly relative to the phone slot so it stays in the right region
    const normX = Math.max(-1, Math.min(1, ((e.clientX - (sr.left + sr.width / 2)) / (sr.width / 2))));
    const normY = Math.max(-1, Math.min(1, ((e.clientY - (sr.top + sr.height / 2)) / (sr.height / 2))));
    const tx = normX * maxDx;
    const ty = normY * maxDy;

    pointerOffsetRef.current = { active: true, targetX: tx, targetY: ty };
    if (reducedMotion) {
      lensOffsetRef.current = { x: tx, y: ty };
      setLensOffset({ x: tx, y: ty });
    }
  };

  const releasePointerTarget = () => {
    pointerOffsetRef.current.active = false;
  };

  const heroScooter = useMemo(() => sampleRouteAt(animTime), [animTime]);

  const peerScooters = useMemo(
    () => [
      // Eastbound across North Ave (visible on left text backdrop & above phone)
      { x: ((animTime * 1.45 + 0.12) % 1) * (WORLD_W + 180) - 90, y: 95, angleDeg: 0 },
      // Southbound on Center Corridor (between text and phone)
      { x: 620, y: ((animTime * 1.75 + 0.45) % 1) * (WORLD_H + 100) - 50, angleDeg: 90 },
      // Southbound on West Avenue (left-side backdrop)
      { x: 290, y: ((animTime * 1.55 + 0.18) % 1) * (WORLD_H + 100) - 50, angleDeg: 90 },
      // Westbound across South Lane (exits right phone lens into left backdrop)
      { x: WORLD_W + 90 - ((animTime * 1.3 + 0.25) % 1) * (WORLD_W + 180), y: 355, angleDeg: 180 },
      // Northbound along East Avenue
      { x: 1170, y: WORLD_H + 50 - ((animTime * 1.65 + 0.65) % 1) * (WORLD_H + 100), angleDeg: -90 },
    ],
    [animTime]
  );

  // Outer full-bleed SVG viewBox exact-matched to pixel container aspect ratio
  const bgViewW = metrics.w / worldScale;
  const bgViewH = metrics.h / worldScale;
  const bgViewBox = `${anchorWorldX - bgViewW / 2} ${anchorWorldY - bgViewH / 2} ${bgViewW} ${bgViewH}`;

  // Inner phone-lens SVG viewBox exact-matched to live pixel center (cx0 + lx, cy0 + ly)
  const screenPxX = metrics.cx0 + lensOffset.x;
  const screenPxY = metrics.cy0 + lensOffset.y;
  const focusWorldX = anchorWorldX + (screenPxX - metrics.w / 2) / worldScale;
  const focusWorldY = anchorWorldY + (screenPxY - metrics.h / 2) / worldScale;
  const lensViewW = metrics.sw / (worldScale * LENS_ZOOM);
  const lensViewH = metrics.sh / (worldScale * LENS_ZOOM);
  const lensViewBox = `${focusWorldX - lensViewW / 2} ${focusWorldY - lensViewH / 2} ${lensViewW} ${lensViewH}`;

  const guidance = getGuidanceForProgress(animTime);
  const waveHeights = useMemo(() => {
    const base = [0.45, 0.85, 1, 0.72, 0.4];
    if (reducedMotion) return base;
    return base.map((b, idx) => {
      const wave = 0.55 + 0.45 * Math.sin(animTime * Math.PI * 26 + idx * 1.35);
      return Math.max(0.24, Math.min(1, b * 0.45 + wave * 0.55));
    });
  }, [animTime, reducedMotion]);

  return (
    <section
      ref={containerRef}
      onPointerMove={updatePointerTarget}
      onPointerLeave={releasePointerTarget}
      onPointerCancel={releasePointerTarget}
      aria-label="DeliveryVoice overview and interactive city navigation lens"
      className="relative w-full overflow-hidden select-none touch-pan-y bg-dv-bg md:h-[580px] lg:h-[min(650px,calc(100vh-54px))] lg:min-h-[540px]"
    >
      {/* Continuous Full-Width Animated City Map Background */}
      <svg
        viewBox={bgViewBox}
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-0 h-full w-full"
        aria-hidden="true"
      >
        <CityWorldLayer
          enriched={false}
          heroScooter={heroScooter}
          peerScooters={peerScooters}
          pulsePhase={animTime}
        />
      </svg>

      {/* Subtle directional gradient behind text for readability while keeping map visible */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 hidden md:block"
        style={{
          background:
            'linear-gradient(90deg, rgba(248,250,252,0.9) 0%, rgba(248,250,252,0.78) 32%, rgba(248,250,252,0.22) 50%, rgba(248,250,252,0) 64%), linear-gradient(180deg, rgba(248,250,252,0.75) 0%, rgba(248,250,252,0) 10%, rgba(248,250,252,0) 88%, #F8FAFC 100%)',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 md:hidden"
        style={{
          background:
            'linear-gradient(180deg, rgba(248,250,252,0.92) 0%, rgba(248,250,252,0.78) 28%, rgba(248,250,252,0.12) 52%, rgba(248,250,252,0) 84%, #F8FAFC 100%)',
        }}
      />

      {/* Split Layout Foreground: 40% Left Headline & Copy + 60% Right Interactive Phone Lens */}
      <div className="relative z-10 flex h-full w-full flex-col justify-center gap-6 px-5 pt-7 pb-6 sm:px-8 md:flex-row md:items-center md:gap-4 md:py-6 lg:px-14 xl:px-20">
        {/* Left Column (~40%): Left-aligned Headline & Description */}
        <div className="w-full text-left md:w-[40%] md:shrink-0">
          <h1 className="text-[2rem] font-extrabold tracking-tight leading-[1.1] text-dv-text sm:text-4xl lg:text-[2.5rem] xl:text-5xl">
            <span className="block">Speak to navigate.</span>
            <span className="mt-1 block text-dv-primary">Learn with every delivery.</span>
          </h1>
          <p className="mt-4 max-w-lg text-sm leading-relaxed text-dv-text-secondary sm:text-base lg:text-[1.0625rem]">
            A voice-first navigation companion that transforms riders’ spoken observations into shared landmark knowledge, helping future deliveries reach the right destination.
          </p>
        </div>

        {/* Right Column (~60%): Interactive Magnified Phone Lens */}
        <div
          ref={slotRef}
          className="relative flex w-full items-center justify-center md:h-full md:w-[60%]"
        >
          <div
            className="pointer-events-none"
            style={{
              transform: `translate(${lensOffset.x.toFixed(1)}px, ${lensOffset.y.toFixed(1)}px)`,
            }}
          >
            {/* Minimal Phone Bezel */}
            <div className="relative rounded-[32px] bg-dv-text p-[6px] ring-1 ring-dv-text/15">
              {/* Magnified Phone Screen Viewport */}
              <div
                ref={screenRef}
                className="relative h-[328px] w-[238px] sm:h-[364px] sm:w-[264px] lg:h-[396px] lg:w-[286px] overflow-hidden rounded-[26px] bg-slate-100"
              >
                <svg
                  viewBox={lensViewBox}
                  preserveAspectRatio="none"
                  className="absolute inset-0 h-full w-full"
                  aria-hidden="true"
                >
                  <CityWorldLayer
                    enriched
                    heroScooter={heroScooter}
                    peerScooters={peerScooters}
                    pulsePhase={animTime}
                  />
                </svg>

                {/* Minimal speaker notch */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute left-1/2 top-2 h-1 w-11 -translate-x-1/2 rounded-full bg-dv-text/20"
                />

                {/* Top Contextual Navigation Banner */}
                <div className="absolute inset-x-2.5 top-[18px] rounded-xl bg-dv-surface/95 px-2.5 py-2 ring-1 ring-dv-border/90 backdrop-blur-[2px]">
                  <div className="flex items-start gap-2">
                    <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-dv-primary text-white">
                      <GuidanceIcon kind={guidance.kind} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[11px] font-bold leading-tight text-dv-text">
                        {guidance.instruction}
                      </p>
                      <p className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold text-dv-teal">
                        <span className="h-1.5 w-1.5 rounded-full bg-dv-teal" aria-hidden="true" />
                        {guidance.landmarkBadge}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Bottom Voice Guidance & Subtle Waveform Strip */}
                <div className="absolute inset-x-2.5 bottom-2.5 flex items-center justify-between gap-2 rounded-xl bg-dv-text/95 px-2.5 py-1.5 text-white backdrop-blur-[2px]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-dv-teal" aria-hidden="true" />
                    <span className="truncate text-[10px] font-medium text-slate-100">
                      {guidance.voiceLabel}
                    </span>
                  </div>

                  {/* Subtle 5-bar voice waveform */}
                  <div className="flex h-3.5 shrink-0 items-center gap-[2.5px]" aria-hidden="true">
                    {waveHeights.map((h, i) => (
                      <span
                        key={i}
                        className="w-[2.5px] rounded-full transition-[height] duration-75"
                        style={{
                          height: `${Math.round(h * 13)}px`,
                          backgroundColor: i % 2 === 0 ? '#2DD4BF' : '#60A5FA',
                        }}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
