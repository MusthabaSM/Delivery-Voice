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

export function computeViewportBounds(params: {
  network: MapNetworkData | null;
  route: ComputedRoute | null;
  pickup: { lat: number; lng: number } | null;
  customerPin: { lat: number; lng: number } | null;
  observedEntrance: { lat: number; lng: number } | null;
  landmarks: Array<{ lat: number; lng: number }>;
}): [[number, number], [number, number]] | null {
  const points: [number, number][] = [];

  if (params.route && params.route.polyline.length >= 2) {
    for (const c of params.route.polyline) {
      if (isValidLngLat(c)) points.push(c);
    }
    if (params.pickup && isValidLngLat([params.pickup.lng, params.pickup.lat])) {
      points.push([params.pickup.lng, params.pickup.lat]);
    }
    if (params.customerPin && isValidLngLat([params.customerPin.lng, params.customerPin.lat])) {
      points.push([params.customerPin.lng, params.customerPin.lat]);
    }
    if (params.observedEntrance && isValidLngLat([params.observedEntrance.lng, params.observedEntrance.lat])) {
      points.push([params.observedEntrance.lng, params.observedEntrance.lat]);
    }
    for (const lm of params.landmarks) {
      if (isValidLngLat([lm.lng, lm.lat])) points.push([lm.lng, lm.lat]);
    }
  } else {
    for (const seg of params.network?.segments ?? []) {
      for (const c of seg.coordinates) {
        if (isValidLngLat(c)) points.push(c);
      }
    }
    if (params.pickup && isValidLngLat([params.pickup.lng, params.pickup.lat])) {
      points.push([params.pickup.lng, params.pickup.lat]);
    }
    if (params.customerPin && isValidLngLat([params.customerPin.lng, params.customerPin.lat])) {
      points.push([params.customerPin.lng, params.customerPin.lat]);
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

  // Ensure non-degenerate bounds when single point
  if (maxLng - minLng < 0.001) {
    minLng -= 0.0008;
    maxLng += 0.0008;
  }
  if (maxLat - minLat < 0.001) {
    minLat -= 0.0008;
    maxLat += 0.0008;
  }

  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}
