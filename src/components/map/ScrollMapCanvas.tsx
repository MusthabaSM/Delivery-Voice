'use client';

import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { WebNavigationTarget } from '@/lib/voice/command-intent';
import { useDocumentVisible } from '@/lib/perf/use-animation-visibility';

export interface RouteWaypointAnchor {
  id: string;
  target: WebNavigationTarget;
  label: string;
}

interface Point2D {
  x: number;
  y: number;
}

interface SampledRoutePoint {
  x: number;
  y: number;
  angleDeg: number;
}

interface MeasuredCheckpoint extends Point2D {
  id: string;
  target: WebNavigationTarget;
  label: string;
  fraction: number;
}

interface ScrollMapCanvasProps {
  waypoints: RouteWaypointAnchor[];
  activeVoiceTarget?: WebNavigationTarget | null;
  children: ReactNode;
}

const ROUTE_LUT_SAMPLES = 240;

/**
 * Generates an orthogonal street-grid route with smooth rounded intersection turns
 * connecting successive map waypoints from the hero exit downward.
 */
function buildCartographicRoute(points: Point2D[]): { d: string; vertices: Point2D[] } {
  if (points.length < 2) {
    const p = points[0] ?? { x: 640, y: 0 };
    return { d: `M ${p.x} ${p.y} L ${p.x} ${p.y + 120}`, vertices: [p] };
  }

  const rawVertices: Point2D[] = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = Math.abs(b.x - a.x);
    const dy = b.y - a.y;

    if (dx > 28 && dy > 72) {
      const approachOffset = Math.min(54, Math.max(28, dy * 0.16));
      const turnY = Math.round(b.y - approachOffset);
      rawVertices.push({ x: a.x, y: turnY });
      rawVertices.push({ x: b.x, y: turnY });
    }
    rawVertices.push(b);
  }

  const clean: Point2D[] = [];
  for (const pt of rawVertices) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 4) {
      clean.push(pt);
    }
  }

  if (clean.length < 2) {
    return { d: `M ${clean[0].x} ${clean[0].y}`, vertices: clean };
  }

  let d = `M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)}`;
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1];
    const curr = clean[i];
    const next = clean[i + 1];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    const radius = Math.min(40, l1 * 0.38, l2 * 0.38);

    if (radius < 4) {
      d += ` L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
      continue;
    }

    const p1x = curr.x - (v1x / l1) * radius;
    const p1y = curr.y - (v1y / l1) * radius;
    const p2x = curr.x + (v2x / l2) * radius;
    const p2y = curr.y + (v2y / l2) * radius;

    d += ` L ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
  }

  const last = clean[clean.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return { d, vertices: clean };
}

function sampleRouteLookupTable(pEl: SVGPathElement, len: number): SampledRoutePoint[] {
  const out: SampledRoutePoint[] = new Array(ROUTE_LUT_SAMPLES + 1);
  for (let i = 0; i <= ROUTE_LUT_SAMPLES; i++) {
    const dist = (len * i) / ROUTE_LUT_SAMPLES;
    const pt = pEl.getPointAtLength(dist);
    const ahead = pEl.getPointAtLength(Math.min(len, dist + 6));
    const behind = pEl.getPointAtLength(Math.max(0, dist - 6));
    const angleDeg = (Math.atan2(ahead.y - behind.y, ahead.x - behind.x) * 180) / Math.PI;
    out[i] = { x: pt.x, y: pt.y, angleDeg };
  }
  return out;
}

function interpolateSampledPoint(lut: SampledRoutePoint[], p: number): SampledRoutePoint | null {
  if (lut.length === 0) return null;
  const maxIdx = lut.length - 1;
  const scaled = Math.max(0, Math.min(1, p)) * maxIdx;
  const lo = Math.floor(scaled);
  const hi = Math.min(maxIdx, lo + 1);
  const frac = scaled - lo;
  const a = lut[lo];
  const b = lut[hi];
  // Shortest-angle interpolation prevents wraparound jumps near +-180 deg
  const angleDiff = ((b.angleDeg - a.angleDeg + 540) % 360) - 180;
  return {
    x: a.x + (b.x - a.x) * frac,
    y: a.y + (b.y - a.y) * frac,
    angleDeg: a.angleDeg + angleDiff * frac,
  };
}

/**
 * Isolated static city-grid SVG layer so route stroke/pointer mutations
 * never invalidate the repeating cartographic street pattern layer.
 */
const StaticCityTileBackdrop = memo(function StaticCityTileBackdrop({
  width,
  height,
}: {
  width: number;
  height: number;
}) {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
    >
      <defs>
        <pattern id="dv-continuous-city-tile" width="720" height="520" patternUnits="userSpaceOnUse">
          <rect width="720" height="520" fill="#F8FAFC" />

          {/* Subtle Park Quadrants */}
          <rect x="64" y="132" width="110" height="72" rx="8" fill="#CCFBF1" opacity="0.34" />
          <rect x="498" y="346" width="124" height="76" rx="8" fill="#CCFBF1" opacity="0.32" />

          {/* Curved Arterial Streets */}
          <path d="M -20 520 Q 160 280 340 -20" fill="none" stroke="#E2E8F0" strokeWidth="18" />
          <path d="M -20 520 Q 160 280 340 -20" fill="none" stroke="#FFFFFF" strokeWidth="13" />
          <path d="M 610 -20 Q 675 240 735 520" fill="none" stroke="#E2E8F0" strokeWidth="16" />
          <path d="M 610 -20 Q 675 240 735 520" fill="none" stroke="#FFFFFF" strokeWidth="11" />

          {/* City Road Casings */}
          <g stroke="#E2E8F0" fill="none" strokeLinecap="square">
            <line x1="0" y1="88" x2="720" y2="88" strokeWidth="20" />
            <line x1="0" y1="246" x2="720" y2="246" strokeWidth="22" />
            <line x1="0" y1="406" x2="720" y2="406" strokeWidth="18" />
            <line x1="120" y1="0" x2="120" y2="520" strokeWidth="20" />
            <line x1="330" y1="0" x2="330" y2="520" strokeWidth="22" />
            <line x1="540" y1="0" x2="540" y2="520" strokeWidth="20" />
          </g>

          {/* Inner Soft-White Roadways */}
          <g stroke="#FFFFFF" fill="none" strokeLinecap="square" opacity="0.92">
            <line x1="0" y1="88" x2="720" y2="88" strokeWidth="15" />
            <line x1="0" y1="246" x2="720" y2="246" strokeWidth="17" />
            <line x1="0" y1="406" x2="720" y2="406" strokeWidth="13" />
            <line x1="120" y1="0" x2="120" y2="520" strokeWidth="15" />
            <line x1="330" y1="0" x2="330" y2="520" strokeWidth="17" />
            <line x1="540" y1="0" x2="540" y2="520" strokeWidth="15" />
          </g>

          {/* City Block Footprints */}
          <g fill="#F1F5F9" stroke="#E2E8F0" strokeWidth="1" opacity="0.85">
            <rect x="26" y="16" width="70" height="52" rx="4" />
            <rect x="148" y="18" width="150" height="48" rx="4" />
            <rect x="358" y="14" width="142" height="54" rx="4" />
            <rect x="572" y="18" width="112" height="50" rx="4" />
            <rect x="210" y="114" width="96" height="106" rx="4" />
            <rect x="364" y="112" width="144" height="110" rx="4" />
            <rect x="570" y="114" width="118" height="106" rx="4" />
            <rect x="28" y="274" width="68" height="108" rx="4" />
            <rect x="148" y="272" width="152" height="110" rx="4" />
            <rect x="360" y="274" width="146" height="104" rx="4" />
            <rect x="150" y="430" width="148" height="68" rx="4" />
            <rect x="364" y="432" width="108" height="64" rx="4" />
          </g>

          {/* Subtle Geographical Grid Ticks & Micro Road Labels */}
          <g stroke="#CBD5E1" strokeWidth="0.7" opacity="0.45">
            <line x1="0" y1="260" x2="720" y2="260" strokeDasharray="3 9" />
            <line x1="360" y1="0" x2="360" y2="520" strokeDasharray="3 9" />
          </g>
          <text
            x="148"
            y="250"
            fill="#94A3B8"
            fontSize="9"
            fontWeight="600"
            letterSpacing="1.6"
            opacity="0.55"
            fontFamily="var(--font-inter), system-ui, sans-serif"
          >
            100 FEET CORRIDOR
          </text>
          <text
            x="546"
            y="185"
            transform="rotate(90 546 185)"
            fill="#94A3B8"
            fontSize="9"
            fontWeight="600"
            letterSpacing="1.4"
            opacity="0.48"
            fontFamily="var(--font-inter), system-ui, sans-serif"
          >
            CROSS LANE
          </text>
        </pattern>
      </defs>

      <rect width={width} height={height} fill="url(#dv-continuous-city-tile)" />
    </svg>
  );
});

export const ScrollMapCanvas = memo(function ScrollMapCanvas({
  waypoints,
  activeVoiceTarget = null,
  children,
}: ScrollMapCanvasProps) {
  const tabVisible = useDocumentVisible();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const pathRef = useRef<SVGPathElement | null>(null);
  const pointerGroupRef = useRef<SVGGElement | null>(null);
  const haloRefs = useRef<Record<string, SVGCircleElement | null>>({});
  const dotRefs = useRef<Record<string, SVGCircleElement | null>>({});

  const totalPathLenRef = useRef(1);
  const routeLutRef = useRef<SampledRoutePoint[]>([]);
  const checkpointsRef = useRef<MeasuredCheckpoint[]>([]);
  const checkpointStateRef = useRef<Record<string, 'passed' | 'focused' | 'idle'>>({});
  const lastSyncSigRef = useRef('');
  const prevRouteSigRef = useRef('');
  const activeVoiceTargetRef = useRef<WebNavigationTarget | null>(activeVoiceTarget);
  activeVoiceTargetRef.current = activeVoiceTarget;

  const [reducedMotion, setReducedMotion] = useState(false);
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  const [canvasSize, setCanvasSize] = useState({ width: 1280, height: 2600 });
  const [checkpoints, setCheckpoints] = useState<MeasuredCheckpoint[]>([]);
  const [routeD, setRouteD] = useState('M 860 0 L 860 2200');
  const [totalPathLen, setTotalPathLen] = useState(1);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  /**
   * Mutates SVG stroke-dashoffset, precomputed-LUT pointer transform, and transitioned
   * checkpoint attributes inside rAF without any per-frame getPointAtLength() calls.
   */
  const syncScrollRoute = useCallback((forceSync = false) => {
    const container = containerRef.current;
    const pEl = pathRef.current;
    if (!container || !pEl) return;

    const cRect = container.getBoundingClientRect();
    const viewH = window.innerHeight || 800;
    const travelStart = viewH * 0.35;
    const traveled = travelStart - cRect.top;
    const maxTravel = Math.max(1, cRect.height - viewH * 0.55);
    const p = Math.min(1, Math.max(0.02, traveled / maxTravel));

    const focusTarget = activeVoiceTargetRef.current;
    const syncSig = `${p.toFixed(4)}:${focusTarget ?? 'none'}:${reducedMotionRef.current ? 1 : 0}`;
    if (!forceSync && lastSyncSigRef.current === syncSig) return;
    lastSyncSigRef.current = syncSig;

    const len = totalPathLenRef.current > 1 ? totalPathLenRef.current : pEl.getTotalLength();
    if (len > 0) {
      totalPathLenRef.current = len;
      const offset = reducedMotionRef.current ? 0 : Math.max(0, len * (1 - p));
      pEl.style.strokeDashoffset = offset.toFixed(1);

      if (!reducedMotionRef.current && pointerGroupRef.current) {
        const pt = interpolateSampledPoint(routeLutRef.current, p);
        if (pt) {
          pointerGroupRef.current.setAttribute(
            'transform',
            `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) rotate(${pt.angleDeg.toFixed(1)})`
          );
        }
      }
    }

    for (const cp of checkpointsRef.current) {
      const passed = p + 0.04 >= cp.fraction;
      const isVoiceFocused = focusTarget === cp.target;
      const nextState: 'passed' | 'focused' | 'idle' = isVoiceFocused
        ? 'focused'
        : passed
          ? 'passed'
          : 'idle';

      if (!forceSync && checkpointStateRef.current[cp.id] === nextState) {
        continue;
      }
      checkpointStateRef.current[cp.id] = nextState;

      const halo = haloRefs.current[cp.id];
      if (halo) {
        if (nextState === 'focused' || nextState === 'passed') {
          halo.setAttribute('r', nextState === 'focused' ? '22' : '14');
          halo.setAttribute('fill', nextState === 'focused' ? '#0D9488' : '#2563EB');
          halo.setAttribute('opacity', nextState === 'focused' ? '0.24' : '0.14');
        } else {
          halo.setAttribute('opacity', '0');
        }
      }

      const dot = dotRefs.current[cp.id];
      if (dot) {
        dot.setAttribute(
          'fill',
          nextState === 'focused' ? '#0D9488' : nextState === 'passed' ? '#2563EB' : '#FFFFFF'
        );
        dot.setAttribute(
          'stroke',
          nextState === 'focused' || nextState === 'passed' ? '#FFFFFF' : '#64748B'
        );
      }
    }
  }, []);

  const measureGeometry = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    const cRect = container.getBoundingClientRect();
    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.scrollHeight, 1200);

    setCanvasSize((prev) =>
      Math.abs(prev.width - width) < 2 && Math.abs(prev.height - height) < 4
        ? prev
        : { width, height }
    );

    const exitX = width >= 768 ? Math.round(width * 0.677) : Math.round(width * 0.5);
    const points: Point2D[] = [{ x: exitX, y: 0 }];
    const rawMeasured: Array<{ anchor: RouteWaypointAnchor; x: number; y: number }> = [];

    for (const wp of waypoints) {
      const el = document.getElementById(wp.id);
      if (!el) continue;
      const anchorEl = (el.querySelector('[data-route-anchor="true"]') as HTMLElement | null) ?? el;
      const r = anchorEl.getBoundingClientRect();
      const x = Math.round(r.left - cRect.left + r.width * 0.5);
      const y = Math.round(r.top - cRect.top + r.height * 0.5);
      const clampedX = Math.max(24, Math.min(width - 24, x));
      const clampedY = Math.max(40, Math.min(height - 40, y));
      points.push({ x: clampedX, y: clampedY });
      rawMeasured.push({ anchor: wp, x: clampedX, y: clampedY });
    }

    const { d } = buildCartographicRoute(points);
    const sig = `${width}x${height}:${d}`;
    if (prevRouteSigRef.current === sig) return;
    prevRouteSigRef.current = sig;

    setRouteD(d);
    const withFrac: MeasuredCheckpoint[] = rawMeasured.map((m) => ({
      id: m.anchor.id,
      target: m.anchor.target,
      label: m.anchor.label,
      x: m.x,
      y: m.y,
      fraction: Math.min(1, Math.max(0, m.y / Math.max(1, height))),
    }));
    checkpointsRef.current = withFrac;
    checkpointStateRef.current = {};
    setCheckpoints(withFrac);

    requestAnimationFrame(() => {
      const pEl = pathRef.current;
      const len = pEl ? Math.max(1, pEl.getTotalLength()) : 1;
      totalPathLenRef.current = len;
      routeLutRef.current = pEl ? sampleRouteLookupTable(pEl, len) : [];
      setTotalPathLen(len);
      syncScrollRoute(true);
    });
  }, [waypoints, syncScrollRoute]);

  useEffect(() => {
    measureGeometry();
    const container = containerRef.current;
    if (!container) return;

    let rafResize = 0;
    const scheduleMeasure = () => {
      if (rafResize) return;
      rafResize = requestAnimationFrame(() => {
        rafResize = 0;
        measureGeometry();
      });
    };

    const ro = new ResizeObserver(scheduleMeasure);
    ro.observe(container);
    window.addEventListener('resize', scheduleMeasure, { passive: true });
    return () => {
      if (rafResize) cancelAnimationFrame(rafResize);
      ro.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
    };
  }, [measureGeometry]);

  useEffect(() => {
    if (!tabVisible) return;
    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        syncScrollRoute();
      });
    };

    syncScrollRoute(true);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [syncScrollRoute, routeD, tabVisible]);

  useEffect(() => {
    syncScrollRoute(true);
  }, [activeVoiceTarget, reducedMotion, syncScrollRoute]);

  return (
    <div
      ref={containerRef}
      className={`relative w-full overflow-x-clip bg-dv-bg ${tabVisible ? '' : 'dv-anim-paused'}`}
    >
      {/* Static Cartographic City Substrate */}
      <StaticCityTileBackdrop width={canvasSize.width} height={canvasSize.height} />

      {/* Dynamic Scroll-Driven Blue Route & Checkpoints Layer */}
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
        width={canvasSize.width}
        height={canvasSize.height}
        viewBox={`0 0 ${canvasSize.width} ${canvasSize.height}`}
        preserveAspectRatio="none"
      >
        {/* Inactive Complete Intended Navigation Route */}
        <path
          d={routeD}
          fill="none"
          stroke="#CBD5E1"
          strokeWidth="12"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.55"
        />
        <path
          d={routeD}
          fill="none"
          stroke="#64748B"
          strokeWidth="3.5"
          strokeDasharray="8 8"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.4"
        />

        {/* Scroll-Driven Active Blue Navigation Route */}
        <path
          ref={pathRef}
          d={routeD}
          fill="none"
          stroke="#2563EB"
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={totalPathLen}
          strokeDashoffset={reducedMotion ? 0 : totalPathLen}
        />

        {/* Waypoint Checkpoints Along the Route */}
        {checkpoints.map((cp) => (
          <g key={cp.id} transform={`translate(${cp.x}, ${cp.y})`}>
            <circle
              ref={(el) => {
                haloRefs.current[cp.id] = el;
              }}
              r="14"
              fill="#2563EB"
              opacity="0"
            />
            <circle
              ref={(el) => {
                dotRefs.current[cp.id] = el;
              }}
              r="7.5"
              fill="#FFFFFF"
              stroke="#64748B"
              strokeWidth="2.5"
            />
          </g>
        ))}

        {/* Moving Navigation Pointer along the Route */}
        {!reducedMotion && (
          <g ref={pointerGroupRef} transform="translate(-100, -100)" style={{ willChange: 'transform' }}>
            <circle r="15" fill="#2563EB" opacity="0.18" />
            <circle r="10.5" fill="#2563EB" stroke="#FFFFFF" strokeWidth="2.5" />
            <path d="M -3.2 -4.2 L 4.8 0 L -3.2 4.2 L -1.2 0 Z" fill="#FFFFFF" />
          </g>
        )}
      </svg>

      {/* Foreground Asymmetrical Map Content */}
      <div className="relative z-10 w-full">{children}</div>
    </div>
  );
});
