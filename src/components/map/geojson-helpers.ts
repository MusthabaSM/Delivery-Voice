import type * as maplibreglType from 'maplibre-gl';
import type { ComputedRoute } from '@/lib/geo/routing/provider';

export interface MapNetworkData {
  nodes: Array<{ id: string; label: string; lat: number; lng: number }>;
  segments: Array<{
    id: string;
    roadName: string;
    highwayType: string;
    isOneWay: boolean;
    forwardBearingDeg: number;
    lengthM: number;
    coordinates: [number, number][];
  }>;
}

export interface MapEligibleLandmark {
  landmarkId: string;
  name: string;
  category: string;
  lat: number;
  lng: number;
  reliabilityState: string;
  reliabilityLabel: string;
  conflictWarning: boolean;
  description?: string | null;
  associatedDirections?: string[];
  contributorName?: string | null;
  verificationCount?: number;
  landmarkProgressM?: number | null;
}

export interface ObservedEntranceVisualDetails {
  houseColour?: string | null;
  gateColour?: string | null;
  buildingType?: string | null;
  floorsCount?: number | null;
  nearbyLandmark?: string | null;
  landmarkRelation?: string | null;
  side?: string | null;
  otherFeatures?: string[];
  originalObservation?: string | null;
}

export function formatVisualDetailTags(details?: ObservedEntranceVisualDetails | null): string[] {
  if (!details) return [];
  const tags: string[] = [];
  if (details.houseColour || details.floorsCount || details.buildingType) {
    const bits = [
      details.houseColour,
      details.floorsCount ? `${details.floorsCount}-storey` : null,
      details.buildingType,
    ].filter(Boolean);
    if (bits.length > 0) tags.push(bits.join(' '));
  }
  if (details.gateColour) tags.push(`${details.gateColour} gate`);
  if (details.nearbyLandmark) {
    const rel = (details.landmarkRelation || 'near').toLowerCase().replace('_', ' ');
    tags.push(`${rel} ${details.nearbyLandmark}`);
  }
  if (details.side) tags.push(`${details.side.toLowerCase()} side`);
  for (const f of details.otherFeatures ?? []) {
    if (f) tags.push(f);
  }
  return tags;
}

export interface MapManeuverMarker {
  instructionId: string;
  actionType: string;
  landmarkName: string | null;
  maneuverLat: number | null;
  maneuverLng: number | null;
  announceLat: number | null;
  announceLng: number | null;
  conflictWarning: boolean;
}

/**
 * Pure standalone offline style with zero external tiles, fonts, sprites, or glyphs.
 */
export const LOCAL_OFFLINE_STYLE: maplibreglType.StyleSpecification = {
  version: 8,
  name: 'DeliveryVoice Local GeoJSON Offline Fallback',
  sources: {},
  layers: [
    {
      id: 'offline-background',
      type: 'background',
      paint: {
        'background-color': '#f1f5f9',
      },
    },
  ],
};

export function isValidLngLat(coord: unknown): coord is [number, number] {
  if (!Array.isArray(coord) || coord.length < 2) return false;
  const [lng, lat] = coord;
  return (
    typeof lng === 'number' &&
    typeof lat === 'number' &&
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng >= -180 &&
    lng <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

export function buildNetworkRoadsGeoJson(network: MapNetworkData | null): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  for (const seg of network?.segments ?? []) {
    const coords = (seg.coordinates ?? []).filter(isValidLngLat);
    if (coords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { id: seg.id, roadName: seg.roadName, isOneWay: seg.isOneWay },
        geometry: { type: 'LineString', coordinates: coords },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

export function buildNetworkNodesGeoJson(network: MapNetworkData | null): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = [];
  for (const node of network?.nodes ?? []) {
    if (isValidLngLat([node.lng, node.lat])) {
      features.push({
        type: 'Feature',
        properties: { id: node.id, label: node.label },
        geometry: { type: 'Point', coordinates: [node.lng, node.lat] },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

export function buildActiveRouteGeoJson(route: ComputedRoute | null): GeoJSON.FeatureCollection {
  const coords = (route?.polyline ?? []).filter(isValidLngLat);
  if (coords.length < 2) {
    return { type: 'FeatureCollection', features: [] };
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { lengthM: route?.totalLengthM ?? 0 },
        geometry: { type: 'LineString', coordinates: coords },
      },
    ],
  };
}

export function buildDisplacementGeoJson(
  customerPin: { lat: number; lng: number } | null,
  observedEntrance: { lat: number; lng: number } | null
): GeoJSON.FeatureCollection {
  if (
    !customerPin ||
    !observedEntrance ||
    !isValidLngLat([customerPin.lng, customerPin.lat]) ||
    !isValidLngLat([observedEntrance.lng, observedEntrance.lat])
  ) {
    return { type: 'FeatureCollection', features: [] };
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates: [
            [customerPin.lng, customerPin.lat],
            [observedEntrance.lng, observedEntrance.lat],
          ],
        },
      },
    ],
  };
}

export function approxMetersBetween(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const cosLat = Math.cos(((lat1 + lat2) * 0.5 * Math.PI) / 180);
  const dLatM = (lat2 - lat1) * 111320;
  const dLngM = (lng2 - lng1) * 111320 * cosLat;
  return Math.hypot(dLatM, dLngM);
}

/**
 * Computes delivery-scoped viewport bounds tightly around the active delivery corridor
 * (or remaining corridor during active navigation), excluding unrelated neighbourhoods,
 * distant landmarks (> 50m from route), and passed pickup coordinates.
 */
export function computeViewportBounds(params: {
  network: MapNetworkData | null;
  route: ComputedRoute | null;
  riderPosition?: { lat: number; lng: number } | null;
  pickup: { lat: number; lng: number } | null;
  customerPin: { lat: number; lng: number } | null;
  observedEntrance: { lat: number; lng: number } | null;
  landmarks: Array<{ lat: number; lng: number }>;
  progressM?: number;
  isNavigating?: boolean;
  includeFullCorridor?: boolean;
}): [[number, number], [number, number]] | null {
  const points: [number, number][] = [];
  const routeRefCoords: [number, number][] = [];

  if (params.route && params.route.polyline.length >= 2) {
    const progressM = params.progressM ?? 0;
    const onlyRemaining =
      Boolean(params.isNavigating && !params.includeFullCorridor && progressM > 35 && params.route.steps.length > 0);

    if (onlyRemaining) {
      for (const step of params.route.steps) {
        if (step.endProgressM >= progressM - 15) {
          for (const c of step.coordinates) {
            if (isValidLngLat(c)) {
              points.push(c);
              routeRefCoords.push(c);
            }
          }
        }
      }
    }

    if (routeRefCoords.length < 2) {
      for (const c of params.route.polyline) {
        if (isValidLngLat(c)) {
          points.push(c);
          routeRefCoords.push(c);
        }
      }
    }

    if (params.riderPosition && isValidLngLat([params.riderPosition.lng, params.riderPosition.lat])) {
      points.push([params.riderPosition.lng, params.riderPosition.lat]);
    }
    if (
      (!onlyRemaining || params.includeFullCorridor) &&
      params.pickup &&
      isValidLngLat([params.pickup.lng, params.pickup.lat])
    ) {
      points.push([params.pickup.lng, params.pickup.lat]);
    }
    if (params.customerPin && isValidLngLat([params.customerPin.lng, params.customerPin.lat])) {
      points.push([params.customerPin.lng, params.customerPin.lat]);
    }
    if (params.observedEntrance && isValidLngLat([params.observedEntrance.lng, params.observedEntrance.lat])) {
      points.push([params.observedEntrance.lng, params.observedEntrance.lat]);
    }

    for (const lm of params.landmarks) {
      if (!isValidLngLat([lm.lng, lm.lat])) continue;
      // Viewport framing includes only landmarks closely hugging the active corridor (~50m)
      const nearCorridor = routeRefCoords.some(
        ([rLng, rLat]) => approxMetersBetween(rLat, rLng, lm.lat, lm.lng) <= 50
      );
      if (nearCorridor) {
        points.push([lm.lng, lm.lat]);
      }
    }
  } else {
    if (params.riderPosition && isValidLngLat([params.riderPosition.lng, params.riderPosition.lat])) {
      points.push([params.riderPosition.lng, params.riderPosition.lat]);
    }
    if (!params.isNavigating && params.pickup && isValidLngLat([params.pickup.lng, params.pickup.lat])) {
      points.push([params.pickup.lng, params.pickup.lat]);
    }
    if (params.customerPin && isValidLngLat([params.customerPin.lng, params.customerPin.lat])) {
      points.push([params.customerPin.lng, params.customerPin.lat]);
    }
    if (params.observedEntrance && isValidLngLat([params.observedEntrance.lng, params.observedEntrance.lat])) {
      points.push([params.observedEntrance.lng, params.observedEntrance.lat]);
    }
    if (points.length === 0) {
      for (const seg of params.network?.segments ?? []) {
        for (const c of seg.coordinates) {
          if (isValidLngLat(c)) points.push(c);
        }
      }
    }
  }

  if (points.length === 0) return null;

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of points) {
    if (lng < minLng) minLng = lng;
    if (lat < minLat) minLat = lat;
    if (lng > maxLng) maxLng = lng;
    if (lat > maxLat) maxLat = lat;
  }

  // Tight street-level minimum span (~75m)
  if (maxLng - minLng < 0.0007) {
    minLng -= 0.00035;
    maxLng += 0.00035;
  }
  if (maxLat - minLat < 0.0007) {
    minLat -= 0.00035;
    maxLat += 0.00035;
  }

  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

/**
 * Computes active en-route look-ahead bounds framing the rider, upcoming intersection(s),
 * the next ~165m of remaining path, and landmarks within 50m of that upcoming segment.
 */
export function computeEnRouteFocusBounds(params: {
  route: ComputedRoute | null;
  progressM: number;
  remainingRouteM: number;
  riderPosition: { lat: number; lng: number; bearingDeg: number };
  customerPin: { lat: number; lng: number } | null;
  observedEntrance: { lat: number; lng: number } | null;
  landmarks: Array<{ lat: number; lng: number }>;
}): [[number, number], [number, number]] {
  const pts: [number, number][] = [];
  if (isValidLngLat([params.riderPosition.lng, params.riderPosition.lat])) {
    pts.push([params.riderPosition.lng, params.riderPosition.lat]);
  }

  const windowEndM = params.progressM + 165;
  const routeSlice: [number, number][] = [];
  if (params.route?.steps.length) {
    for (const step of params.route.steps) {
      if (step.endProgressM >= params.progressM - 10 && step.startProgressM <= windowEndM) {
        for (const c of step.coordinates) {
          if (isValidLngLat(c)) {
            pts.push(c);
            routeSlice.push(c);
          }
        }
      }
    }
  }

  // Fallback look-ahead point along bearing (~110m) if short/final segment
  pts.push(computeForwardFocusCenter(params.riderPosition, 110));

  if (params.remainingRouteM <= 180) {
    if (params.customerPin && isValidLngLat([params.customerPin.lng, params.customerPin.lat])) {
      pts.push([params.customerPin.lng, params.customerPin.lat]);
    }
    if (params.observedEntrance && isValidLngLat([params.observedEntrance.lng, params.observedEntrance.lat])) {
      pts.push([params.observedEntrance.lng, params.observedEntrance.lat]);
    }
  }

  const refPts = routeSlice.length > 0 ? routeSlice : pts;
  for (const lm of params.landmarks) {
    if (!isValidLngLat([lm.lng, lm.lat])) continue;
    const nearAhead = refPts.some(
      ([rLng, rLat]) => approxMetersBetween(rLat, rLng, lm.lat, lm.lng) <= 50
    );
    if (nearAhead) {
      pts.push([lm.lng, lm.lat]);
    }
  }

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of pts) {
    if (lng < minLng) minLng = lng;
    if (lat < minLat) minLat = lat;
    if (lng > maxLng) maxLng = lng;
    if (lat > maxLat) maxLat = lat;
  }

  if (maxLng - minLng < 0.0006) {
    minLng -= 0.0003;
    maxLng += 0.0003;
  }
  if (maxLat - minLat < 0.0006) {
    minLat -= 0.0003;
    maxLat += 0.0003;
  }

  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

/**
 * Computes tight final-approach bounds around destination building pin, observed entrance,
 * rider position, and proximate landmarks (<= 60m) so final entrance details stand out clearly.
 */
export function computeDestinationFocusBounds(params: {
  riderPosition: { lat: number; lng: number };
  customerPin: { lat: number; lng: number } | null;
  observedEntrance: { lat: number; lng: number } | null;
  landmarks: Array<{ lat: number; lng: number }>;
}): [[number, number], [number, number]] | null {
  const pts: [number, number][] = [];
  if (isValidLngLat([params.riderPosition.lng, params.riderPosition.lat])) {
    pts.push([params.riderPosition.lng, params.riderPosition.lat]);
  }
  if (params.customerPin && isValidLngLat([params.customerPin.lng, params.customerPin.lat])) {
    pts.push([params.customerPin.lng, params.customerPin.lat]);
  }
  if (params.observedEntrance && isValidLngLat([params.observedEntrance.lng, params.observedEntrance.lat])) {
    pts.push([params.observedEntrance.lng, params.observedEntrance.lat]);
  }
  const anchor = params.observedEntrance ?? params.customerPin ?? params.riderPosition;
  for (const lm of params.landmarks) {
    if (!isValidLngLat([lm.lng, lm.lat])) continue;
    if (approxMetersBetween(anchor.lat, anchor.lng, lm.lat, lm.lng) <= 60) {
      pts.push([lm.lng, lm.lat]);
    }
  }
  if (pts.length === 0) return null;

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of pts) {
    if (lng < minLng) minLng = lng;
    if (lat < minLat) minLat = lat;
    if (lng > maxLng) maxLng = lng;
    if (lat > maxLat) maxLat = lat;
  }

  // Tight street & entrance context (~50m minimum span)
  if (maxLng - minLng < 0.00055) {
    minLng -= 0.000275;
    maxLng += 0.000275;
  }
  if (maxLat - minLat < 0.00055) {
    minLat -= 0.000275;
    maxLat += 0.000275;
  }

  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

/**
 * Computes a look-ahead focal center slightly forward along the rider's heading
 * (towards upcoming corridor / destination) so the viewport prioritizes road ahead.
 */
export function computeForwardFocusCenter(
  riderPosition: { lat: number; lng: number; bearingDeg: number },
  lookAheadM = 65
): [number, number] {
  const rad = (riderPosition.bearingDeg * Math.PI) / 180;
  const dLat = (Math.cos(rad) * lookAheadM) / 111320;
  const dLng =
    (Math.sin(rad) * lookAheadM) / (111320 * Math.max(0.2, Math.cos((riderPosition.lat * Math.PI) / 180)));
  return [riderPosition.lng + dLng, riderPosition.lat + dLat];
}
