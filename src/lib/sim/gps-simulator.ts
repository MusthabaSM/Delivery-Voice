import {
  haversineDistanceM,
  signedTurnAngleDeg,
  type ComputedRoute,
  type TraversalDirection,
} from '@/lib/geo/routing/provider';

export type SimulatorSpeed = 0.5 | 1 | 2 | 4;

export interface UpcomingRouteTurn {
  fromSegmentId: string;
  toSegmentId: string;
  toRoadName: string;
  actionType: 'TURN_RIGHT' | 'TURN_LEFT' | 'GO_STRAIGHT' | 'U_TURN';
  maneuverProgressM: number;
  distanceToManeuverM: number;
  maneuverLat: number;
  maneuverLng: number;
}

export interface InterpolatedRoutePosition {
  lat: number;
  lng: number;
  bearingDeg: number;
  segmentId: string;
  roadName: string;
  traversalDirection: TraversalDirection;
  progressM: number;
  remainingRouteM: number;
  totalLengthM: number;
  completed: boolean;
  upcomingTurn: UpcomingRouteTurn | null;
}

export interface GpsModifierOptions {
  jitterEnabled: boolean;
  accuracyM: number;
  jitterSeed?: number;
  offRouteEnabled: boolean;
  offRouteDistanceM?: number;
}

export function computeGeodesicBearingDeg(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number }
): number {
  const lat1 = (from.lat * Math.PI) / 180;
  const lat2 = (to.lat * Math.PI) / 180;
  const dLng = ((to.lng - from.lng) * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  if (Math.abs(y) < 1e-12 && Math.abs(x) < 1e-12) return 0;
  return Number((((Math.atan2(y, x) * 180) / Math.PI + 360) % 360).toFixed(2));
}

function classifyTurn(inBearing: number, outBearing: number): UpcomingRouteTurn['actionType'] {
  const angle = signedTurnAngleDeg(inBearing, outBearing);
  if (angle >= 30 && angle <= 150) return 'TURN_RIGHT';
  if (angle <= -30 && angle >= -150) return 'TURN_LEFT';
  if (Math.abs(angle) >= 150) return 'U_TURN';
  return 'GO_STRAIGHT';
}

/**
 * Interpolates exact [lng, lat] and directional bearing along the real
 * connected route geometry, honoring partial first/last steps and reversed traversal.
 */
export function interpolatePositionAtProgress(
  route: ComputedRoute,
  rawProgressM: number
): InterpolatedRoutePosition {
  const totalLengthM = Math.max(0, route.totalLengthM);
  const progressM = Number(Math.max(0, Math.min(totalLengthM, rawProgressM)).toFixed(2));

  if (route.steps.length === 0) {
    return {
      lat: 12.972019,
      lng: 77.641239,
      bearingDeg: 0,
      segmentId: '',
      roadName: 'Unknown Road',
      traversalDirection: 'forward',
      progressM: 0,
      remainingRouteM: 0,
      totalLengthM: 0,
      completed: true,
      upcomingTurn: null,
    };
  }

  let stepIdx = route.steps.length - 1;
  for (let i = 0; i < route.steps.length; i += 1) {
    if (progressM <= route.steps[i].endProgressM || i === route.steps.length - 1) {
      stepIdx = i;
      break;
    }
  }

  const step = route.steps[stepIdx];
  const stepSpan = Math.max(0.01, step.endProgressM - step.startProgressM);
  const stepFraction = Math.max(0, Math.min(1, (progressM - step.startProgressM) / stepSpan));

  const coords = step.coordinates;
  let lat = coords[0][1];
  let lng = coords[0][0];
  let bearingDeg = step.bearingDeg;

  if (coords.length >= 2) {
    const segLengths: number[] = [];
    let polyLen = 0;
    for (let i = 0; i < coords.length - 1; i += 1) {
      const len = haversineDistanceM(
        { lat: coords[i][1], lng: coords[i][0] },
        { lat: coords[i + 1][1], lng: coords[i + 1][0] }
      );
      segLengths.push(len);
      polyLen += len;
    }

    if (polyLen > 0.1) {
      let targetAlongPoly = stepFraction * polyLen;
      for (let i = 0; i < coords.length - 1; i += 1) {
        const subLen = segLengths[i];
        const a = coords[i];
        const b = coords[i + 1];
        if (targetAlongPoly <= subLen || i === coords.length - 2) {
          const localFrac = subLen > 0.01 ? Math.max(0, Math.min(1, targetAlongPoly / subLen)) : 0;
          lng = a[0] + localFrac * (b[0] - a[0]);
          lat = a[1] + localFrac * (b[1] - a[1]);
          bearingDeg = computeGeodesicBearingDeg(
            { lat: a[1], lng: a[0] },
            { lat: b[1], lng: b[0] }
          );
          break;
        }
        targetAlongPoly -= subLen;
      }
    }
  }

  // Find next upcoming turn junction strictly ahead of current progressM
  let upcomingTurn: UpcomingRouteTurn | null = null;
  for (let i = stepIdx; i < route.steps.length - 1; i += 1) {
    const cur = route.steps[i];
    const next = route.steps[i + 1];
    const actionType = classifyTurn(cur.bearingDeg, next.bearingDeg);
    if (actionType !== 'GO_STRAIGHT' && cur.endProgressM > progressM + 0.5) {
      const jCoord = cur.coordinates[cur.coordinates.length - 1];
      upcomingTurn = {
        fromSegmentId: cur.segmentId,
        toSegmentId: next.segmentId,
        toRoadName: next.roadName,
        actionType,
        maneuverProgressM: cur.endProgressM,
        distanceToManeuverM: Number(Math.max(1, cur.endProgressM - progressM).toFixed(1)),
        maneuverLat: jCoord[1],
        maneuverLng: jCoord[0],
      };
      break;
    }
  }

  const remainingRouteM = Number(Math.max(0, totalLengthM - progressM).toFixed(1));

  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    bearingDeg,
    segmentId: step.segmentId,
    roadName: step.roadName,
    traversalDirection: step.traversalDirection,
    progressM,
    remainingRouteM,
    totalLengthM,
    completed: progressM >= totalLengthM - 0.5,
    upcomingTurn,
  };
}

/**
 * Applies bounded GPS jitter or genuine perpendicular off-route displacement
 * relative to current route position and heading.
 */
export function applySimulatedGpsModifiers(
  pos: InterpolatedRoutePosition,
  opts: GpsModifierOptions
): { lat: number; lng: number; displacementM: number } {
  let offsetNorthM = 0;
  let offsetEastM = 0;

  if (opts.offRouteEnabled) {
    // Displace perpendicularly to heading (default ~70m, outside max 28m jitter tolerance)
    const dist = opts.offRouteDistanceM ?? 70;
    const perpRad = (((pos.bearingDeg + 90) % 360) * Math.PI) / 180;
    offsetNorthM += Math.cos(perpRad) * dist;
    offsetEastM += Math.sin(perpRad) * dist;
  } else if (opts.jitterEnabled) {
    // Bounded deterministic wobble inside ~0.65 * accuracyM so jitter tolerance holds
    const radiusM = Math.max(2, Math.min(12, opts.accuracyM * 0.65));
    const theta = ((opts.jitterSeed ?? 1) * 2.399963) % (Math.PI * 2);
    offsetNorthM += Math.cos(theta) * radiusM;
    offsetEastM += Math.sin(theta) * radiusM;
  }

  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos((pos.lat * Math.PI) / 180);

  return {
    lat: Number((pos.lat + offsetNorthM / mPerDegLat).toFixed(6)),
    lng: Number((pos.lng + offsetEastM / mPerDegLng).toFixed(6)),
    displacementM: Number(Math.hypot(offsetNorthM, offsetEastM).toFixed(2)),
  };
}

export function computeLargeJumpProgressM(
  route: ComputedRoute,
  currentProgressM: number,
  jumpDeltaM = 110
): number {
  return Number(Math.min(route.totalLengthM, currentProgressM + jumpDeltaM).toFixed(2));
}

/**
 * Advances simulation progress over elapsed wall time `dtSeconds` at realistic speed.
 * Base riding speed ~ 10 m/s (~36 km/h on demo scale -> ~34s full 340m loop at 1x).
 */
export function advanceSimulatedProgressM(
  currentProgressM: number,
  totalLengthM: number,
  dtSeconds: number,
  speed: SimulatorSpeed,
  baseMetersPerSec = 10
): { nextProgressM: number; reachedDestination: boolean } {
  const delta = Math.max(0, dtSeconds) * baseMetersPerSec * speed;
  const rawNext = currentProgressM + delta;
  if (rawNext >= totalLengthM) {
    return { nextProgressM: Number(totalLengthM.toFixed(2)), reachedDestination: true };
  }
  return { nextProgressM: Number(rawNext.toFixed(2)), reachedDestination: false };
}
