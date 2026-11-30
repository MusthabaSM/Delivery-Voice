import type { ComputedRoute } from '@/lib/geo/routing/provider';
import { approxMetersBetween } from '@/components/map/geojson-helpers';

export type FramingStage = 'CORRIDOR' | 'EN_ROUTE' | 'APPROACH_NEAR' | 'DESTINATION';

export interface MapNavigationState {
  isNavigating: boolean;
  isPlaying?: boolean;
  isArrived: boolean;
  remainingRouteM: number;
  progressM: number;
}

export interface CameraAnchorSnapshot {
  lat: number;
  lng: number;
  bearingDeg: number;
  stage: FramingStage;
  updatedAtMs: number;
}

export function computeFramingStage(nav?: MapNavigationState): FramingStage {
  if (!nav?.isNavigating) return 'CORRIDOR';
  if (nav.isArrived || nav.remainingRouteM <= 55) return 'DESTINATION';
  if (nav.remainingRouteM <= 140) return 'APPROACH_NEAR';
  return 'EN_ROUTE';
}

export function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function shortestAngleDiffDeg(fromDeg: number, toDeg: number): number {
  const diff = ((toDeg - fromDeg + 540) % 360) - 180;
  return Math.abs(diff);
}

/**
 * Computes a route-aware target camera bearing during active navigation:
 * looks slightly ahead along the route geometry (~25m) to anticipate upcoming curves
 * cleanly while tracking the rider's actual heading when off-route.
 */
export function computeTargetFollowBearingDeg(params: {
  riderPosition: { lat: number; lng: number; bearingDeg: number; offRoute: boolean };
  route: ComputedRoute | null;
  progressM: number;
  stage: FramingStage;
}): number {
  const { riderPosition, route, progressM, stage } = params;
  if (stage === 'CORRIDOR' || stage === 'DESTINATION') {
    return 0;
  }
  if (riderPosition.offRoute || !route?.steps.length) {
    return normalizeDeg(riderPosition.bearingDeg);
  }

  // Find current step & look ~25m ahead to blend turn anticipation smoothly
  const lookAheadM = progressM + 25;
  let currentStepBearing = riderPosition.bearingDeg;
  let aheadStepBearing = riderPosition.bearingDeg;

  for (const step of route.steps) {
    if (progressM >= step.startProgressM && progressM <= step.endProgressM) {
      currentStepBearing = step.bearingDeg;
    }
    if (lookAheadM >= step.startProgressM && lookAheadM <= step.endProgressM) {
      aheadStepBearing = step.bearingDeg;
      break;
    }
  }

  const diff = ((aheadStepBearing - currentStepBearing + 540) % 360) - 180;
  // Blend 30% toward upcoming segment only for gentle anticipation without premature 90deg spins
  return normalizeDeg(riderPosition.bearingDeg + diff * 0.3);
}

/**
 * Computes MapLibre viewport padding so `[riderLng, riderLat]` renders in the lower-middle
 * portion (~64% down) during active turn-by-turn tracking, maximizing upcoming road visibility.
 */
export function computeFollowCameraPadding(
  stage: FramingStage,
  containerHeightPx: number
): { top: number; bottom: number; left: number; right: number } {
  if (stage === 'EN_ROUTE' || stage === 'APPROACH_NEAR') {
    const clampedH = Math.max(240, Math.min(500, containerHeightPx || 340));
    const topPad = Math.round(clampedH * 0.34);
    return { top: topPad, bottom: 20, left: 24, right: 24 };
  }
  if (stage === 'DESTINATION') {
    return { top: 32, bottom: 36, left: 28, right: 32 };
  }
  return { top: 30, bottom: 34, left: 28, right: 32 };
}

/**
 * Decides whether Follow mode should emit a lightweight camera ease on this tick:
 * - Immediate on stage switch, missing anchor, or scrub/jump (>= 22m).
 * - Throttled (~650ms) once the rider moves >= 5m or turns >= 10deg so camera
 *   smoothly tracks every 1-2 GPS ticks without overlapping animations or letting the rider drift off-screen.
 * - Stationary ticks (< 0.5m move and < 2deg turn) emit zero camera calls.
 */
export function evaluateFollowCameraUpdate(params: {
  prevAnchor: CameraAnchorSnapshot | null;
  riderPosition: { lat: number; lng: number };
  targetBearingDeg: number;
  stage: FramingStage;
  isPlaying: boolean;
  nowMs: number;
}): { shouldUpdate: boolean; durationMs: number; linear: boolean } {
  const { prevAnchor, riderPosition, targetBearingDeg, stage, isPlaying, nowMs } = params;
  if (!prevAnchor) {
    return { shouldUpdate: true, durationMs: 380, linear: false };
  }

  const movedM = approxMetersBetween(
    prevAnchor.lat,
    prevAnchor.lng,
    riderPosition.lat,
    riderPosition.lng
  );
  const bearingDelta = shortestAngleDiffDeg(prevAnchor.bearingDeg, targetBearingDeg);
  const stageChanged = prevAnchor.stage !== stage;

  if (stageChanged) {
    return { shouldUpdate: true, durationMs: 520, linear: false };
  }

  // Stationary rider -> camera stays completely still
  if (movedM < 0.5 && bearingDelta < 2) {
    return { shouldUpdate: false, durationMs: 0, linear: false };
  }

  // Scrubbing / Large GPS Jump -> quick responsive recenter
  if (!isPlaying && movedM >= 2) {
    return { shouldUpdate: true, durationMs: 280, linear: false };
  }
  if (movedM >= 24) {
    return { shouldUpdate: true, durationMs: 420, linear: false };
  }

  const elapsedMs = nowMs - prevAnchor.updatedAtMs;
  if ((movedM >= 5 || bearingDelta >= 10) && (elapsedMs >= 650 || movedM >= 16)) {
    return { shouldUpdate: true, durationMs: 680, linear: true };
  }

  return { shouldUpdate: false, durationMs: 0, linear: false };
}
