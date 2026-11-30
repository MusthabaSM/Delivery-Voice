'use client';

import 'maplibre-gl/dist/maplibre-gl.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import type * as maplibreglType from 'maplibre-gl';
import { Compass, Layers, Maximize2, Wifi, WifiOff, AlertTriangle, X } from 'lucide-react';
import type { ComputedRoute } from '@/lib/geo/routing/provider';
import {
  buildActiveRouteGeoJson,
  buildDisplacementGeoJson,
  buildNetworkNodesGeoJson,
  buildNetworkRoadsGeoJson,
  computeViewportBounds,
  LOCAL_OFFLINE_STYLE,
  type MapEligibleLandmark,
  type MapManeuverMarker,
  type MapNetworkData,
} from '@/components/map/geojson-helpers';

export type { MapEligibleLandmark, MapManeuverMarker, MapNetworkData };

export interface IndiranagarMapProps {
  orderId?: string | null;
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
    unitNotes?: string[];
  } | null;
  landmarks: MapEligibleLandmark[];
  maneuverMarkers: MapManeuverMarker[];
  forceOfflineGeoJson: boolean;
  onMapEngineStatus?: (status: 'online-tiles' | 'offline-geojson' | 'webgl-unavailable') => void;
}

function hasWebGlSupport(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

function createPinElement(
  colorHex: string,
  title: string,
  glyph: string,
  compactCaption = title,
  ringHex = '#ffffff',
  onSelect?: () => void
): HTMLElement {
  const wrap = document.createElement(onSelect ? 'button' : 'div');
  if (wrap instanceof HTMLButtonElement) {
    wrap.type = 'button';
    wrap.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onSelect?.();
    });
  }
  wrap.className = `flex flex-col items-center pointer-events-auto select-none ${
    onSelect ? 'cursor-pointer focus:outline-none' : ''
  }`;
  wrap.title = title;

  const badge = document.createElement('div');
  badge.style.backgroundColor = colorHex;
  badge.style.border = `2px solid ${ringHex}`;
  badge.style.boxShadow = '0 2px 6px rgba(15,23,42,0.4)';
  badge.className =
    'flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-white transition-transform hover:scale-105';
  badge.textContent = glyph;

  const caption = document.createElement('span');
  caption.className =
    'mt-0.5 max-w-[130px] truncate rounded bg-slate-900/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow';
  caption.textContent = compactCaption;

  wrap.appendChild(badge);
  wrap.appendChild(caption);
  return wrap;
}

function createRiderArrowElement(bearingDeg: number, offRoute: boolean): HTMLElement {
  const outer = document.createElement('div');
  outer.className = 'flex items-center justify-center';
  outer.style.width = '34px';
  outer.style.height = '34px';
  outer.title = 'Simulated Rider';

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
  orderId,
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

  const styleReadyRef = useRef(false);
  const currentStyleKindRef = useRef<'online' | 'offline'>(forceOfflineGeoJson ? 'offline' : 'online');
  const lastFittedKeyRef = useRef<string>('');
  const latestDataRef = useRef({
    network,
    route,
    pickup,
    customerPin,
    observedEntrance,
    landmarks,
    maneuverMarkers,
    riderPosition,
    forceOfflineGeoJson,
  });

  latestDataRef.current = {
    network,
    route,
    pickup,
    customerPin,
    observedEntrance,
    landmarks,
    maneuverMarkers,
    riderPosition,
    forceOfflineGeoJson,
  };

  const [followRider, setFollowRider] = useState(false);
  const [selectedMarker, setSelectedMarker] = useState<
    | { kind: 'landmark'; data: MapEligibleLandmark }
    | { kind: 'entrance'; data: NonNullable<IndiranagarMapProps['observedEntrance']> }
    | null
  >(null);
  const [engineMode, setEngineMode] = useState<'online-tiles' | 'offline-geojson' | 'webgl-unavailable'>(
    forceOfflineGeoJson ? 'offline-geojson' : 'online-tiles'
  );
  const [styleLoadedVersion, setStyleLoadedVersion] = useState(0);

  // Clear stale selection if order resets or landmark is no longer in context
  useEffect(() => {
    setSelectedMarker((prev) => {
      if (!prev) return null;
      if (prev.kind === 'landmark') {
        const refreshed = landmarks.find((l) => l.landmarkId === prev.data.landmarkId);
        return refreshed ? { kind: 'landmark', data: refreshed } : null;
      }
      return observedEntrance ? { kind: 'entrance', data: observedEntrance } : null;
    });
  }, [orderId, landmarks, observedEntrance]);

  const syncCustomSourcesAndLayers = useCallback((map: maplibreglType.Map, mode: 'online-tiles' | 'offline-geojson') => {
    if (!styleReadyRef.current) return;
    try {
      if (!map.getStyle()?.layers) return;
    } catch {
      return;
    }

    const { network: net, route: rt, customerPin: cp, observedEntrance: oe } = latestDataRef.current;

    const roadsData = buildNetworkRoadsGeoJson(net);
    const nodesData = buildNetworkNodesGeoJson(net);
    const routeData = buildActiveRouteGeoJson(rt);
    const diffData = buildDisplacementGeoJson(cp, oe);

    const upsertGeoJsonLayer = (
      sourceId: string,
      data: GeoJSON.FeatureCollection,
      layers: maplibreglType.LayerSpecification[]
    ) => {
      const existing = map.getSource(sourceId) as maplibreglType.GeoJSONSource | undefined;
      if (existing) {
        existing.setData(data);
        for (const layerSpec of layers) {
          if (!map.getLayer(layerSpec.id)) {
            map.addLayer(layerSpec);
          }
        }
      } else {
        map.addSource(sourceId, { type: 'geojson', data });
        for (const layerSpec of layers) {
          map.addLayer(layerSpec);
        }
      }
    };

    const isOffline = mode === 'offline-geojson';

    upsertGeoJsonLayer('dv-roads', roadsData, [
      {
        id: 'dv-roads-casing',
        type: 'line',
        source: 'dv-roads',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': isOffline ? '#cbd5e1' : '#e2e8f0',
          'line-width': isOffline ? 9 : 7,
          'line-opacity': isOffline ? 0.95 : 0.65,
        },
      },
      {
        id: 'dv-roads-layer',
        type: 'line',
        source: 'dv-roads',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': isOffline ? '#475569' : '#334155',
          'line-width': isOffline ? 5 : 4,
          'line-opacity': isOffline ? 0.9 : 0.75,
        },
      },
    ]);

    upsertGeoJsonLayer('dv-nodes', nodesData, [
      {
        id: 'dv-nodes-layer',
        type: 'circle',
        source: 'dv-nodes',
        paint: {
          'circle-radius': isOffline ? 3.5 : 2.5,
          'circle-color': '#64748b',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1,
        },
      },
    ]);

    upsertGeoJsonLayer('dv-route', routeData, [
      {
        id: 'dv-route-casing',
        type: 'line',
        source: 'dv-route',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': 10,
          'line-opacity': 0.95,
        },
      },
      {
        id: 'dv-route-layer',
        type: 'line',
        source: 'dv-route',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#2563eb',
          'line-width': 6,
          'line-opacity': 0.98,
        },
      },
    ]);

    upsertGeoJsonLayer('dv-pin-diff', diffData, [
      {
        id: 'dv-pin-diff-layer',
        type: 'line',
        source: 'dv-pin-diff',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': oe?.conflictWarning ? '#e11d48' : '#059669',
          'line-width': 3,
          'line-dasharray': [2, 2],
        },
      },
    ]);
  }, []);

  const fitMapToCorridor = useCallback((map: maplibreglType.Map) => {
    const { network: net, route: rt, pickup: pk, customerPin: cp, observedEntrance: oe, landmarks: lms } =
      latestDataRef.current;
    const bounds = computeViewportBounds({
      network: net,
      route: rt,
      pickup: pk,
      customerPin: cp,
      observedEntrance: oe,
      landmarks: lms,
    });
    if (!bounds) return;
    map.fitBounds(bounds, {
      padding: { top: 46, bottom: 54, left: 48, right: 64 },
      maxZoom: 16.0,
      duration: 260,
    });
  }, []);

  // Initialize MapLibre ONCE per styleUrl with self-hosted MapLibre v6 worker URL
  useEffect(() => {
    let cancelled = false;
    let loadTimeout: ReturnType<typeof setTimeout> | null = null;

    if (!containerRef.current) return;
    if (!hasWebGlSupport()) {
      setEngineMode('webgl-unavailable');
      onMapEngineStatus?.('webgl-unavailable');
      return;
    }

    const startOffline = latestDataRef.current.forceOfflineGeoJson;
    currentStyleKindRef.current = startOffline ? 'offline' : 'online';
    styleReadyRef.current = false;
    setEngineMode(startOffline ? 'offline-geojson' : 'online-tiles');

    void import('maplibre-gl').then((mod) => {
      if (cancelled || !containerRef.current) return;
      const maplibregl = mod;
      maplibreRef.current = maplibregl;

      // Critical Next.js Turbopack fix: point MapLibre v6 Web Worker explicitly
      // at the self-hosted static worker module under /vendor/maplibre-gl-worker.mjs
      try {
        maplibregl.setWorkerUrl(new URL('/vendor/maplibre-gl-worker.mjs', window.location.origin).href);
      } catch {
        maplibregl.setWorkerUrl('/vendor/maplibre-gl-worker.mjs');
      }

      try {
        const map = new maplibregl.Map({
          container: containerRef.current,
          style: startOffline ? LOCAL_OFFLINE_STYLE : styleUrl,
          center: [77.642774, 12.972058],
          zoom: 15.5,
          attributionControl: false,
        });
        mapRef.current = map;

        const switchToOffline = () => {
          if (cancelled || mapRef.current !== map || currentStyleKindRef.current === 'offline') return;
          currentStyleKindRef.current = 'offline';
          styleReadyRef.current = false;
          setEngineMode('offline-geojson');
          onMapEngineStatus?.('offline-geojson');
          try {
            map.setStyle(LOCAL_OFFLINE_STYLE, { diff: false });
          } catch {
            // Ignore duplicate transition
          }
        };

        if (!startOffline) {
          loadTimeout = setTimeout(() => {
            if (!styleReadyRef.current) {
              switchToOffline();
            }
          }, 4000);
        } else {
          onMapEngineStatus?.('offline-geojson');
        }

        map.on('dragstart', () => {
          setFollowRider(false);
        });

        map.on('error', (ev) => {
          const errMsg = String((ev as { error?: { message?: string } })?.error?.message ?? '');
          if (
            currentStyleKindRef.current === 'online' &&
            (!styleReadyRef.current || /style|failed to fetch|worker|network/i.test(errMsg))
          ) {
            switchToOffline();
          }
        });

        map.on('style.load', () => {
          if (cancelled || mapRef.current !== map) return;
          if (loadTimeout) {
            clearTimeout(loadTimeout);
            loadTimeout = null;
          }
          styleReadyRef.current = true;
          const styleName = map.getStyle()?.name;
          const mode: 'online-tiles' | 'offline-geojson' =
            currentStyleKindRef.current === 'offline' || styleName === LOCAL_OFFLINE_STYLE.name
              ? 'offline-geojson'
              : 'online-tiles';
          setEngineMode(mode);
          onMapEngineStatus?.(mode);
          syncCustomSourcesAndLayers(map, mode);
          fitMapToCorridor(map);
          setStyleLoadedVersion((v) => v + 1);
        });
      } catch {
        setEngineMode('webgl-unavailable');
        onMapEngineStatus?.('webgl-unavailable');
      }
    });

    const resizeObs =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
          mapRef.current?.resize();
        })
        : null;
    if (resizeObs && containerRef.current) {
      resizeObs.observe(containerRef.current);
    }

    return () => {
      cancelled = true;
      resizeObs?.disconnect();
      if (loadTimeout) clearTimeout(loadTimeout);
      styleReadyRef.current = false;
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      riderMarkerRef.current?.remove();
      riderMarkerRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleUrl]);

  // Switch between Online Vector Tiles and Offline GeoJSON Fallback cleanly preserving all layers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || engineMode === 'webgl-unavailable') return;
    const targetKind: 'online' | 'offline' = forceOfflineGeoJson ? 'offline' : 'online';
    if (currentStyleKindRef.current === targetKind) return;

    currentStyleKindRef.current = targetKind;
    styleReadyRef.current = false;
    setEngineMode(targetKind === 'offline' ? 'offline-geojson' : 'online-tiles');
    onMapEngineStatus?.(targetKind === 'offline' ? 'offline-geojson' : 'online-tiles');
    map.setStyle(targetKind === 'offline' ? LOCAL_OFFLINE_STYLE : styleUrl, { diff: false });
  }, [forceOfflineGeoJson, styleUrl, engineMode, onMapEngineStatus]);

  // Synchronize GeoJSON sources/layers whenever data or style changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current || engineMode === 'webgl-unavailable') return;
    syncCustomSourcesAndLayers(map, engineMode);

    const routeSig = `${orderId ?? 'none'}:${route?.steps.length ?? 0}:${route?.totalLengthM ?? 0}:${Boolean(network?.segments.length)}`;
    if (routeSig !== lastFittedKeyRef.current && (network?.segments.length || route?.polyline.length)) {
      lastFittedKeyRef.current = routeSig;
      if (!followRider) {
        fitMapToCorridor(map);
      }
    }
  }, [orderId, network, route, customerPin, observedEntrance, engineMode, styleLoadedVersion, followRider, syncCustomSourcesAndLayers, fitMapToCorridor]);

  // Synchronize contextual DOM markers (independent of WebGL tile download completion!)
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || engineMode === 'webgl-unavailable') return;

    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];

    if (pickup) {
      markersRef.current.push(
        new maplibregl.Marker({
          element: createPinElement('#334155', `Pickup: ${pickup.label}`, 'P', 'Pickup Hub'),
          anchor: 'top',
        })
          .setLngLat([pickup.lng, pickup.lat])
          .addTo(map)
      );
    }

    if (customerPin) {
      markersRef.current.push(
        new maplibregl.Marker({
          element: createPinElement('#d97706', 'Customer-Provided Map Pin', 'C', 'Customer Pin'),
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
            observedEntrance.conflictWarning ? '!' : 'E',
            observedEntrance.conflictWarning ? 'Entrance Conflict' : 'Observed Entrance',
            '#ffffff',
            () => setSelectedMarker({ kind: 'entrance', data: observedEntrance })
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
            lm.conflictWarning ? '#e11d48' : '#0D9488',
            `${lm.name} (${lm.reliabilityLabel})`,
            'L',
            lm.name,
            '#CCFBF1',
            () => setSelectedMarker({ kind: 'landmark', data: lm })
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
              mm.actionType.includes('RIGHT') ? 'R' : mm.actionType.includes('LEFT') ? 'L' : '↑',
              mm.actionType.replace('TURN_', 'Turn ')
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
        zoom: Math.max(map.getZoom(), 16.0),
        duration: 220,
      });
    }
  }, [riderPosition.lat, riderPosition.lng, riderPosition.bearingDeg, riderPosition.offRoute, followRider, engineMode, styleLoadedVersion]);

  if (engineMode === 'webgl-unavailable') {
    return (
      <div className="flex h-[340px] w-full flex-col items-center justify-center rounded-xl border border-amber-300 bg-slate-100 p-4 text-center sm:h-[440px] lg:h-[520px]">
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
    <div className="relative h-[360px] w-full overflow-hidden rounded-[var(--radius-card)] border border-dv-border bg-slate-100 sm:h-[460px] lg:h-[520px] xl:h-[560px]">
      <div ref={containerRef} className="h-full w-full" />

      {!network && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-100/80 backdrop-blur-[1px]">
          <div className="rounded-lg border border-dv-border bg-white px-3.5 py-2 text-xs font-medium text-dv-text-secondary shadow-sm">
            Loading Indiranagar map…
          </div>
        </div>
      )}

      {/* Top Left Mode Badge */}
      <div className="pointer-events-none absolute left-2.5 top-2.5 flex flex-wrap items-center gap-1.5">
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold shadow-sm ${engineMode === 'offline-geojson'
            ? 'bg-amber-100 text-amber-950 border border-amber-300'
            : 'bg-white/95 text-slate-800 border border-slate-200'
            }`}
        >
          {engineMode === 'offline-geojson' ? <WifiOff className="h-3 w-3" /> : <Wifi className="h-3 w-3 text-emerald-600" />}
          {engineMode === 'offline-geojson' ? 'Offline Map' : 'OpenFreeMap'}
        </span>
        {riderPosition.offRoute && (
          <span className="rounded-full bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white shadow">
            Off Route
          </span>
        )}
      </div>

      {/* Top Right Framing Controls */}
      <div className="absolute right-2.5 top-2.5 flex gap-1.5">
        <button
          type="button"
          onClick={() => {
            setFollowRider(false);
            if (mapRef.current) fitMapToCorridor(mapRef.current);
          }}
          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 bg-white/95 px-2.5 py-1 text-xs font-semibold text-slate-800 shadow-sm hover:bg-slate-50"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          Fit Route
        </button>
        <button
          type="button"
          onClick={() => {
            const next = !followRider;
            setFollowRider(next);
            if (next) {
              mapRef.current?.easeTo({
                center: [riderPosition.lng, riderPosition.lat],
                zoom: 16.0,
                duration: 280,
              });
            }
          }}
          className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold shadow-sm ${followRider
            ? 'border-slate-900 bg-slate-900 text-white'
            : 'border-slate-300 bg-white/95 text-slate-800 hover:bg-slate-50'
            }`}
        >
          <Compass className="h-3.5 w-3.5" />
          {followRider ? 'Following' : 'Follow'}
        </button>
      </div>

      {/* Selected Landmark / Entrance Inspection Overlay */}
      {selectedMarker && (
        <div className="absolute left-2.5 bottom-12 z-10 w-[min(320px,calc(100%-20px))] rounded-xl border border-teal-200 bg-white/95 p-3 text-xs text-dv-text shadow-md backdrop-blur-[2px]">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-dv-text">
                  {selectedMarker.kind === 'landmark' ? selectedMarker.data.name : 'Observed Entrance'}
                </span>
                {selectedMarker.kind === 'landmark' && (
                  <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-dv-teal border border-teal-200">
                    {selectedMarker.data.category}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[11px] font-medium text-dv-teal">
                {selectedMarker.data.reliabilityLabel}
                {selectedMarker.kind === 'landmark' && selectedMarker.data.verificationCount !== undefined
                  ? ` (${selectedMarker.data.verificationCount}x)`
                  : ''}
              </p>
            </div>
            <button
              type="button"
              aria-label="Close marker details"
              onClick={() => setSelectedMarker(null)}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {selectedMarker.kind === 'landmark' ? (
            <div className="mt-2 space-y-1 text-[11px] text-dv-text-secondary">
              {selectedMarker.data.description && (
                <p className="text-dv-text">&ldquo;{selectedMarker.data.description}&rdquo;</p>
              )}
              {selectedMarker.data.associatedDirections && selectedMarker.data.associatedDirections.length > 0 && (
                <p>
                  <span className="font-semibold text-dv-text">Directions:</span>{' '}
                  {selectedMarker.data.associatedDirections.join(' · ')}
                </p>
              )}
              <p>
                <span className="font-semibold text-dv-text">Provenance:</span>{' '}
                {selectedMarker.data.contributorName
                  ? `Contributed by ${selectedMarker.data.contributorName}`
                  : 'Rider-contributed shared knowledge'}
              </p>
            </div>
          ) : (
            <div className="mt-2 space-y-1 text-[11px] text-dv-text-secondary">
              {selectedMarker.data.description && (
                <p className="text-dv-text">{selectedMarker.data.description}</p>
              )}
              {selectedMarker.data.unitNotes && selectedMarker.data.unitNotes.length > 0 && (
                <p>
                  <span className="font-semibold text-dv-text">Unit notes:</span>{' '}
                  {selectedMarker.data.unitNotes.join('; ')}
                </p>
              )}
            </div>
          )}
        </div>
      )}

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
