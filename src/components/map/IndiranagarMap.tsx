'use client';

import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useRef, useState } from 'react';
import type * as maplibreglType from 'maplibre-gl';
import { Compass, Layers, Wifi, WifiOff, AlertTriangle } from 'lucide-react';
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

export interface IndiranagarMapProps {
  styleUrl: string;
  network: MapNetworkData | null;
  route: ComputedRoute | null;
  riderPosition: { lat: number; lng: number; bearingDeg: number; offRoute: boolean };
  pickup: { lat: number; lng: number; label: string } | null;
  customerPin: { lat: number; lng: number; label: string } | null;
  observedEntrance: {
    lat: number;
    lng: number;
    description: string | null;
    reliabilityLabel: string;
    conflictWarning: boolean;
  } | null;
  landmarks: MapEligibleLandmark[];
  maneuverMarkers: MapManeuverMarker[];
  forceOfflineGeoJson: boolean;
  onMapEngineStatus?: (status: 'online-tiles' | 'offline-geojson' | 'webgl-unavailable') => void;
}

const LOCAL_OFFLINE_STYLE: maplibreglType.StyleSpecification = {
  version: 8,
  name: 'DeliveryVoice Local GeoJSON Offline Fallback',
  sources: {},
  layers: [
    {
      id: 'offline-background',
      type: 'background',
      paint: {
        'background-color': '#eef2f6',
      },
    },
  ],
};

function hasWebGlSupport(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

function createPinElement(colorHex: string, title: string, glyph: string, ringHex = '#ffffff'): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'flex flex-col items-center pointer-events-auto';
  wrap.title = title;

  const badge = document.createElement('div');
  badge.style.backgroundColor = colorHex;
  badge.style.border = `2px solid ${ringHex}`;
  badge.style.boxShadow = '0 2px 6px rgba(15,23,42,0.35)';
  badge.className =
    'flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-white';
  badge.textContent = glyph;

  const caption = document.createElement('span');
  caption.className =
    'mt-0.5 max-w-[140px] truncate rounded bg-slate-900/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow';
  caption.textContent = title;

  wrap.appendChild(badge);
  wrap.appendChild(caption);
  return wrap;
}

function createRiderArrowElement(bearingDeg: number, offRoute: boolean): HTMLElement {
  const outer = document.createElement('div');
  outer.className = 'flex items-center justify-center';
  outer.style.width = '34px';
  outer.style.height = '34px';

  const ring = document.createElement('div');
  ring.style.width = '30px';
  ring.style.height = '30px';
  ring.style.borderRadius = '9999px';
  ring.style.backgroundColor = offRoute ? '#e11d48' : '#0f172a';
  ring.style.border = '3px solid #ffffff';
  ring.style.boxShadow = '0 3px 10px rgba(15,23,42,0.45)';
  ring.style.transform = `rotate(${bearingDeg}deg)`;
  ring.className = 'flex items-center justify-center transition-transform duration-150';
  ring.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="#38bdf8" stroke="#ffffff" stroke-width="2"><polygon points="12 2 19 21 12 17 5 21 12 2"/></svg>`;

  outer.appendChild(ring);
  return outer;
}

export function IndiranagarMap({
  styleUrl,
  network,
  route,
  riderPosition,
  pickup,
  customerPin,
  observedEntrance,
  landmarks,
  maneuverMarkers,
  forceOfflineGeoJson,
  onMapEngineStatus,
}: IndiranagarMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibreglType.Map | null>(null);
  const maplibreRef = useRef<typeof maplibreglType | null>(null);
  const markersRef = useRef<maplibreglType.Marker[]>([]);
  const riderMarkerRef = useRef<maplibreglType.Marker | null>(null);

  const [followRider, setFollowRider] = useState(true);
  const [engineMode, setEngineMode] = useState<'online-tiles' | 'offline-geojson' | 'webgl-unavailable'>(
    forceOfflineGeoJson ? 'offline-geojson' : 'online-tiles'
  );
  const [styleLoadedVersion, setStyleLoadedVersion] = useState(0);

  // Build initial MapLibre instance + handle tile/style load failure -> Local GeoJSON fallback
  useEffect(() => {
    let cancelled = false;
    let loadTimeout: ReturnType<typeof setTimeout> | null = null;

    if (!containerRef.current) return;
    if (!hasWebGlSupport()) {
      setEngineMode('webgl-unavailable');
      onMapEngineStatus?.('webgl-unavailable');
      return;
    }

    const desiredOffline = forceOfflineGeoJson;
    setEngineMode(desiredOffline ? 'offline-geojson' : 'online-tiles');

    void import('maplibre-gl').then((mod) => {
      if (cancelled || !containerRef.current) return;
      const maplibregl = mod;
      maplibreRef.current = maplibregl;

      try {
        const map = new maplibregl.Map({
          container: containerRef.current,
          style: desiredOffline ? LOCAL_OFFLINE_STYLE : styleUrl,
          center: [riderPosition.lng || 77.642774, riderPosition.lat || 12.972058],
          zoom: 16.4,
          attributionControl: false,
        });
        mapRef.current = map;

        const switchToOffline = () => {
          if (cancelled || mapRef.current !== map) return;
          setEngineMode('offline-geojson');
          onMapEngineStatus?.('offline-geojson');
          try {
            map.setStyle(LOCAL_OFFLINE_STYLE);
          } catch {
            // Already handling fallback
          }
        };

        if (!desiredOffline) {
          loadTimeout = setTimeout(() => {
            if (!map.isStyleLoaded()) {
              switchToOffline();
            }
          }, 4000);
        } else {
          onMapEngineStatus?.('offline-geojson');
        }

        map.on('dragstart', () => {
          setFollowRider(false);
        });

        map.on('error', () => {
          if (!desiredOffline && !map.isStyleLoaded()) {
            switchToOffline();
          }
        });

        map.on('style.load', () => {
          if (cancelled) return;
          if (loadTimeout) {
            clearTimeout(loadTimeout);
            loadTimeout = null;
          }
          if (!desiredOffline && map.getStyle().name !== LOCAL_OFFLINE_STYLE.name) {
            setEngineMode('online-tiles');
            onMapEngineStatus?.('online-tiles');
          }
          setStyleLoadedVersion((v) => v + 1);
        });
      } catch {
        setEngineMode('webgl-unavailable');
        onMapEngineStatus?.('webgl-unavailable');
      }
    });

    return () => {
      cancelled = true;
      if (loadTimeout) clearTimeout(loadTimeout);
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      riderMarkerRef.current?.remove();
      riderMarkerRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // Only re-instantiate MapLibre when style URL or explicit offline toggle changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleUrl, forceOfflineGeoJson]);

  // Synchronize GeoJSON sources/layers whenever style, network, route, or destination changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded() || engineMode === 'webgl-unavailable') return;

    const roadGeoJson: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: (network?.segments ?? []).map((seg) => ({
        type: 'Feature',
        properties: { id: seg.id, roadName: seg.roadName, isOneWay: seg.isOneWay },
        geometry: { type: 'LineString', coordinates: seg.coordinates },
      })),
    };

    const routeGeoJson: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features:
        route && route.polyline.length >= 2
          ? [
              {
                type: 'Feature',
                properties: { lengthM: route.totalLengthM },
                geometry: { type: 'LineString', coordinates: route.polyline },
              },
            ]
          : [],
    };

    const displacementGeoJson: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features:
        customerPin && observedEntrance
          ? [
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
            ]
          : [],
    };

    const upsertLineLayer = (
      sourceId: string,
      layerId: string,
      data: GeoJSON.FeatureCollection,
      paint: maplibreglType.LineLayerSpecification['paint']
    ) => {
      const existingSrc = map.getSource(sourceId) as maplibreglType.GeoJSONSource | undefined;
      if (existingSrc) {
        existingSrc.setData(data);
      } else {
        map.addSource(sourceId, { type: 'geojson', data });
        map.addLayer({
          id: layerId,
          type: 'line',
          source: sourceId,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint,
        });
      }
    };

    upsertLineLayer('dv-roads', 'dv-roads-layer', roadGeoJson, {
      'line-color': engineMode === 'offline-geojson' ? '#94a3b8' : '#64748b',
      'line-width': engineMode === 'offline-geojson' ? 5 : 4,
      'line-opacity': engineMode === 'offline-geojson' ? 0.55 : 0.45,
    });

    upsertLineLayer('dv-route', 'dv-route-layer', routeGeoJson, {
      'line-color': '#2563eb',
      'line-width': 6,
      'line-opacity': 0.92,
    });

    upsertLineLayer('dv-pin-diff', 'dv-pin-diff-layer', displacementGeoJson, {
      'line-color': observedEntrance?.conflictWarning ? '#e11d48' : '#059669',
      'line-width': 2.5,
      'line-dasharray': [2, 2],
    });
  }, [network, route, customerPin, observedEntrance, engineMode, styleLoadedVersion]);

  // Synchronize contextual markers (Pickup, Customer Pin, Observed Entrance, Landmarks, Maneuvers)
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || engineMode === 'webgl-unavailable') return;

    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];

    if (pickup) {
      markersRef.current.push(
        new maplibregl.Marker({
          element: createPinElement('#334155', `Pickup: ${pickup.label}`, 'P'),
          anchor: 'top',
        })
          .setLngLat([pickup.lng, pickup.lat])
          .addTo(map)
      );
    }

    if (customerPin) {
      markersRef.current.push(
        new maplibregl.Marker({
          element: createPinElement('#d97706', 'Customer-Provided Pin', 'C'),
          anchor: 'bottom',
        })
          .setLngLat([customerPin.lng, customerPin.lat])
          .addTo(map)
      );
    }

    if (observedEntrance) {
      const color = observedEntrance.conflictWarning ? '#e11d48' : '#059669';
      markersRef.current.push(
        new maplibregl.Marker({
          element: createPinElement(
            color,
            observedEntrance.description
              ? `${observedEntrance.reliabilityLabel}: ${observedEntrance.description}`
              : observedEntrance.reliabilityLabel,
            observedEntrance.conflictWarning ? '!' : 'E'
          ),
          anchor: 'top',
        })
          .setLngLat([observedEntrance.lng, observedEntrance.lat])
          .addTo(map)
      );
    }

    for (const lm of landmarks) {
      markersRef.current.push(
        new maplibregl.Marker({
          element: createPinElement(
            lm.conflictWarning ? '#e11d48' : '#0f766e',
            `${lm.name} (${lm.reliabilityLabel})`,
            'L'
          ),
          anchor: 'bottom',
        })
          .setLngLat([lm.lng, lm.lat])
          .addTo(map)
      );
    }

    for (const mm of maneuverMarkers) {
      if (mm.maneuverLat !== null && mm.maneuverLng !== null) {
        markersRef.current.push(
          new maplibregl.Marker({
            element: createPinElement(
              mm.conflictWarning ? '#e11d48' : '#2563eb',
              `${mm.actionType}${mm.landmarkName ? ` @ ${mm.landmarkName}` : ''}`,
              mm.actionType.includes('RIGHT') ? 'R' : mm.actionType.includes('LEFT') ? 'L' : '↑'
            ),
            anchor: 'center',
          })
            .setLngLat([mm.maneuverLng, mm.maneuverLat])
            .addTo(map)
        );
      }
      if (mm.announceLat !== null && mm.announceLng !== null) {
        const dot = document.createElement('div');
        dot.className = 'h-3 w-3 rounded-full border border-white bg-indigo-500/80 shadow';
        dot.title = 'Announcement Trigger Point';
        markersRef.current.push(
          new maplibregl.Marker({ element: dot, anchor: 'center' })
            .setLngLat([mm.announceLng, mm.announceLat])
            .addTo(map)
        );
      }
    }
  }, [pickup, customerPin, observedEntrance, landmarks, maneuverMarkers, engineMode, styleLoadedVersion]);

  // Synchronize moving rider marker + optional camera follow
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || engineMode === 'webgl-unavailable') return;

    if (riderMarkerRef.current) {
      riderMarkerRef.current.remove();
    }
    riderMarkerRef.current = new maplibregl.Marker({
      element: createRiderArrowElement(riderPosition.bearingDeg, riderPosition.offRoute),
      anchor: 'center',
    })
      .setLngLat([riderPosition.lng, riderPosition.lat])
      .addTo(map);

    if (followRider) {
      map.easeTo({
        center: [riderPosition.lng, riderPosition.lat],
        duration: 220,
      });
    }
  }, [riderPosition.lat, riderPosition.lng, riderPosition.bearingDeg, riderPosition.offRoute, followRider, engineMode]);

  if (engineMode === 'webgl-unavailable') {
    return (
      <div className="flex h-[290px] w-full flex-col items-center justify-center rounded-xl border border-amber-300 bg-slate-100 p-4 text-center sm:h-[360px]">
        <AlertTriangle className="h-7 w-7 text-amber-600" />
        <p className="mt-2 text-sm font-semibold text-slate-900">
          Map Display Unavailable (No WebGL Context)
        </p>
        <p className="mt-1 max-w-md text-xs text-slate-600">
          Voice guidance, turn banner instructions, safety controls, and delivery lifecycle continue running at{' '}
          {riderPosition.lat.toFixed(5)}, {riderPosition.lng.toFixed(5)} (heading {Math.round(riderPosition.bearingDeg)}°).
        </p>
      </div>
    );
  }

  return (
    <div className="relative h-[290px] w-full overflow-hidden rounded-xl border border-slate-300 bg-slate-100 sm:h-[360px]">
      <div ref={containerRef} className="h-full w-full" />

      {/* Top Left Mode Badge */}
      <div className="pointer-events-none absolute left-2.5 top-2.5 flex flex-wrap items-center gap-1.5">
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold shadow-sm ${
            engineMode === 'offline-geojson'
              ? 'bg-amber-100 text-amber-950 border border-amber-300'
              : 'bg-white/95 text-slate-800 border border-slate-200'
          }`}
        >
          {engineMode === 'offline-geojson' ? <WifiOff className="h-3 w-3" /> : <Wifi className="h-3 w-3 text-emerald-600" />}
          {engineMode === 'offline-geojson' ? 'Local GeoJSON Offline Mode' : 'OpenFreeMap Vector Tiles'}
        </span>
        {riderPosition.offRoute && (
          <span className="rounded-full bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white shadow">
            OFF-ROUTE
          </span>
        )}
      </div>

      {/* Top Right Recenter Control */}
      <div className="absolute right-2.5 top-2.5 flex gap-1.5">
        <button
          type="button"
          onClick={() => {
            setFollowRider(true);
            mapRef.current?.easeTo({
              center: [riderPosition.lng, riderPosition.lat],
              zoom: 16.6,
              duration: 280,
            });
          }}
          className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold shadow-sm ${
            followRider
              ? 'border-slate-900 bg-slate-900 text-white'
              : 'border-slate-300 bg-white/95 text-slate-800 hover:bg-slate-50'
          }`}
        >
          <Compass className="h-3.5 w-3.5" />
          {followRider ? 'Following' : 'Recenter'}
        </button>
      </div>

      {/* Bottom Compact Legend & OSM Attribution */}
      <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-[10px] font-medium text-slate-700 shadow-sm">
          <span className="inline-flex items-center gap-1">
            <Layers className="h-3 w-3 text-blue-600" /> Active Route
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-amber-600" /> Customer Pin
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" /> Observed Entrance
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-teal-700" /> Landmark
          </span>
        </div>
        <div className="rounded bg-white/90 px-2 py-0.5 text-[10px] text-slate-600 shadow-sm">
          © OpenStreetMap contributors{engineMode === 'online-tiles' ? ' · OpenFreeMap' : ' · Local Topology'}
        </div>
      </div>
    </div>
  );
}
