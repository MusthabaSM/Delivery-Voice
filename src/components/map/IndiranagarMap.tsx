'use client';

import 'maplibre-gl/dist/maplibre-gl.css';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type * as maplibreglType from 'maplibre-gl';
import { Layers, LocateFixed, Maximize2, Minus, Plus, Wifi, WifiOff, AlertTriangle, X } from 'lucide-react';
import { useAnimationActive } from '@/lib/perf/use-animation-visibility';
import type { ComputedRoute } from '@/lib/geo/routing/provider';
import {
  computeFollowCameraPadding,
  computeFramingStage,
  computeTargetFollowBearingDeg,
  evaluateFollowCameraUpdate,
  type CameraAnchorSnapshot,
  type FramingStage,
  type MapNavigationState,
} from '@/components/map/camera-follow';
import {
  buildActiveRouteGeoJson,
  buildDisplacementGeoJson,
  buildNetworkNodesGeoJson,
  buildNetworkRoadsGeoJson,
  computeDestinationFocusBounds,
  computeEnRouteFocusBounds,
  computeViewportBounds,
  formatVisualDetailTags,
  LOCAL_OFFLINE_STYLE,
  type MapEligibleLandmark,
  type MapManeuverMarker,
  type MapNetworkData,
  type ObservedEntranceVisualDetails,
} from '@/components/map/geojson-helpers';

export type {
  MapEligibleLandmark,
  MapManeuverMarker,
  MapNavigationState,
  MapNetworkData,
  ObservedEntranceVisualDetails,
};

export interface IndiranagarMapProps {
  orderId?: string | null;
  styleUrl: string;
  network: MapNetworkData | null;
  route: ComputedRoute | null;
  navigationState?: MapNavigationState;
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
    visualDetails?: ObservedEntranceVisualDetails;
  } | null;
  landmarks: MapEligibleLandmark[];
  maneuverMarkers: MapManeuverMarker[];
  highlightedLandmarkId?: string | null;
  highlightedEntrance?: boolean;
  framed?: boolean;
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

/**
 * Registers a synchronous 16x16 RGBA fallback icon for the OpenFreeMap "gate" sprite ID,
 * which is absent from the upstream sprite sheet and emitted during style loading / tile render.
 */
function ensureFallbackGateSprite(map: maplibreglType.Map): void {
  try {
    if (!map.getStyle() || map.hasImage('gate')) return;
    const width = 16;
    const height = 16;
    const data = new Uint8Array(width * height * 4);
    const put = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    };
    for (let y = 3; y <= 12; y += 1) {
      for (let x = 3; x <= 12; x += 1) {
        const isPost = x === 4 || x === 11;
        const isBar = y === 5 || y === 9 || (x >= 4 && x <= 11 && y === 7);
        const isOutline = (x === 3 || x === 12) && y >= 4 && y <= 11;
        if (isPost || isBar) {
          put(x, y, 71, 85, 105, 255); // #475569 slate-600
        } else if (isOutline) {
          put(x, y, 255, 255, 255, 200);
        }
      }
    }
    map.addImage('gate', { width, height, data }, { pixelRatio: 1 });
  } catch {
    // Ignore if style is mid-teardown during rapid unmount
  }
}

function createPinElement(
  colorHex: string,
  title: string,
  glyph: string,
  compactCaption = title,
  ringHex = '#ffffff',
  onSelect?: () => void,
  highlightPulse = false
): HTMLElement {
  const wrap = document.createElement(onSelect ? 'button' : 'div');
  if (wrap instanceof HTMLButtonElement) {
    wrap.type = 'button';
    wrap.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onSelect?.();
    });
  }
  wrap.className = `relative flex flex-col items-center pointer-events-auto select-none ${
    onSelect ? 'cursor-pointer focus:outline-none' : ''
  }`;
  wrap.style.zIndex = '20';
  wrap.title = title;

  const badgeWrap = document.createElement('div');
  badgeWrap.className = 'relative flex items-center justify-center';

  if (highlightPulse) {
    const ripple = document.createElement('span');
    ripple.className = 'dv-ring-ripple pointer-events-none absolute -inset-1.5 rounded-full border-2 border-teal-500';
    badgeWrap.appendChild(ripple);
  }

  const badge = document.createElement('div');
  badge.style.backgroundColor = colorHex;
  badge.style.border = `2px solid ${ringHex}`;
  badge.style.boxShadow = '0 2px 6px rgba(15,23,42,0.4)';
  badge.className =
    'relative z-10 flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-white transition-transform hover:scale-105';
  badge.textContent = glyph;

  badgeWrap.appendChild(badge);

  const caption = document.createElement('span');
  caption.className =
    'mt-0.5 max-w-[130px] truncate rounded bg-slate-900/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow';
  caption.textContent = compactCaption;

  wrap.appendChild(badgeWrap);
  wrap.appendChild(caption);
  return wrap;
}

function createRiderArrowElement(offRoute: boolean): {
  root: HTMLElement;
  halo: HTMLElement;
} {
  const outer = document.createElement('div');
  outer.className = 'flex items-center justify-center pointer-events-none select-none';
  outer.style.width = '42px';
  outer.style.height = '42px';
  outer.style.zIndex = '50';
  outer.title = 'Live Rider Position';

  const halo = document.createElement('div');
  halo.style.width = '36px';
  halo.style.height = '36px';
  halo.style.borderRadius = '9999px';
  halo.style.backgroundColor = offRoute ? 'rgba(225, 29, 72, 0.22)' : 'rgba(37, 99, 235, 0.22)';
  halo.style.border = offRoute ? '2.5px solid #e11d48' : '2.5px solid #ffffff';
  halo.style.boxShadow = '0 4px 12px rgba(15, 23, 42, 0.42)';
  halo.className = 'flex items-center justify-center';
  halo.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12 2 20 21 12 16.5 4 21 12 2" fill="#2563eb" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/></svg>`;

  outer.appendChild(halo);
  return { root: outer, halo };
}

function updateRiderArrowAppearance(halo: HTMLElement, offRoute: boolean): void {
  halo.style.backgroundColor = offRoute ? 'rgba(225, 29, 72, 0.22)' : 'rgba(37, 99, 235, 0.22)';
  halo.style.border = offRoute ? '2.5px solid #e11d48' : '2.5px solid #ffffff';
}

/**
 * Reduces visual noise on vector tile styles by hiding third-party POI/transit icons
 * while preserving road names, buildings, water, and park context.
 */
function declutterOnlineStyleLayers(map: maplibreglType.Map): void {
  try {
    const layers = map.getStyle()?.layers ?? [];
    for (const layer of layers) {
      if (layer.id.startsWith('dv-')) continue;
      if (/(^|[_-])poi([_-]|$)|transit|aerodrome|ferry|housenumber/i.test(layer.id)) {
        map.setLayoutProperty(layer.id, 'visibility', 'none');
      }
    }
  } catch {
    // Ignore non-critical style declutter failure
  }
}

export const IndiranagarMap = memo(function IndiranagarMap({
  orderId,
  styleUrl,
  network,
  route,
  navigationState,
  riderPosition,
  pickup,
  customerPin,
  observedEntrance,
  landmarks,
  maneuverMarkers,
  highlightedLandmarkId = null,
  highlightedEntrance = false,
  framed = true,
  forceOfflineGeoJson,
  onMapEngineStatus,
}: IndiranagarMapProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const mapAnimActive = useAnimationActive(wrapperRef, '200px 0px');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibreglType.Map | null>(null);
  const maplibreRef = useRef<typeof maplibreglType | null>(null);
  const markersByKeyRef = useRef<Map<string, { marker: maplibreglType.Marker; sig: string }>>(new Map());
  const markerSelectHandlersRef = useRef<Map<string, () => void>>(new Map());
  const riderMarkerRef = useRef<maplibreglType.Marker | null>(null);
  const riderArrowHaloRef = useRef<HTMLElement | null>(null);
  const lastRiderSyncRef = useRef<{ lat: number; lng: number; bearingDeg: number; offRoute: boolean } | null>(null);
  const [mapMountReady, setMapMountReady] = useState(false);

  const styleReadyRef = useRef(false);
  const currentStyleKindRef = useRef<'online' | 'offline'>(forceOfflineGeoJson ? 'offline' : 'online');
  const lastFittedKeyRef = useRef<string>('');
  const manualExploreRef = useRef(false);
  const isProgrammaticMoveRef = useRef(false);
  const programmaticTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCameraAnchorRef = useRef<CameraAnchorSnapshot | null>(null);
  const navLockedZoomRef = useRef<number | null>(null);
  const prevNavigatingRef = useRef(Boolean(navigationState?.isNavigating));
  const prevPlayingRef = useRef(Boolean(navigationState?.isPlaying));
  const prevAnimActiveRef = useRef(mapAnimActive);
  const latestDataRef = useRef({
    network,
    route,
    navigationState,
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
    navigationState,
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

  const runProgrammaticMove = useCallback((durationMs: number, fn: () => void) => {
    isProgrammaticMoveRef.current = true;
    if (programmaticTimerRef.current) {
      clearTimeout(programmaticTimerRef.current);
    }
    try {
      fn();
    } finally {
      programmaticTimerRef.current = setTimeout(() => {
        isProgrammaticMoveRef.current = false;
        programmaticTimerRef.current = null;
      }, Math.max(80, durationMs + 80));
    }
  }, []);

  const syncRiderMarker = useCallback(
    (
      map: maplibreglType.Map,
      maplibregl: typeof maplibreglType,
      pos: { lat: number; lng: number; bearingDeg: number; offRoute: boolean }
    ) => {
      const prev = lastRiderSyncRef.current;
      if (
        riderMarkerRef.current &&
        prev &&
        prev.lat === pos.lat &&
        prev.lng === pos.lng &&
        prev.bearingDeg === pos.bearingDeg &&
        prev.offRoute === pos.offRoute
      ) {
        return;
      }
      lastRiderSyncRef.current = { ...pos };

      if (!riderMarkerRef.current) {
        const { root, halo } = createRiderArrowElement(pos.offRoute);
        riderArrowHaloRef.current = halo;
        riderMarkerRef.current = new maplibregl.Marker({
          element: root,
          anchor: 'center',
          rotationAlignment: 'map',
          pitchAlignment: 'map',
          rotation: pos.bearingDeg,
        })
          .setLngLat([pos.lng, pos.lat])
          .addTo(map);
        return;
      }

      if (riderArrowHaloRef.current && (!prev || prev.offRoute !== pos.offRoute)) {
        updateRiderArrowAppearance(riderArrowHaloRef.current, pos.offRoute);
      }
      riderMarkerRef.current.setLngLat([pos.lng, pos.lat]);
      riderMarkerRef.current.setRotation(pos.bearingDeg);
    },
    []
  );

  const fitMapToCorridor = useCallback(
    (map: maplibreglType.Map, animate = true, includeFull = false) => {
      const {
        network: net,
        route: rt,
        navigationState: nav,
        riderPosition: rp,
        pickup: pk,
        customerPin: cp,
        observedEntrance: oe,
        landmarks: lms,
      } = latestDataRef.current;
      const bounds = computeViewportBounds({
        network: net,
        route: rt,
        riderPosition: rp,
        pickup: pk,
        customerPin: cp,
        observedEntrance: oe,
        landmarks: lms,
        progressM: nav?.progressM,
        isNavigating: nav?.isNavigating,
        includeFullCorridor: includeFull,
      });
      if (!bounds) return;
      navLockedZoomRef.current = null;
      const durationMs = animate ? 380 : 0;
      runProgrammaticMove(durationMs, () => {
        map.fitBounds(bounds, {
          padding: { top: 30, bottom: 34, left: 28, right: 32 },
          maxZoom: 17.5,
          bearing: 0,
          duration: durationMs,
        });
      });
      lastCameraAnchorRef.current = {
        lat: rp.lat,
        lng: rp.lng,
        bearingDeg: 0,
        stage: 'CORRIDOR',
        updatedAtMs: Date.now(),
      };
    },
    [runProgrammaticMove]
  );

  const applyFollowCamera = useCallback(
    (map: maplibreglType.Map, forceImmediate = false) => {
      const {
        route: rt,
        navigationState: nav,
        riderPosition: rp,
        customerPin: cp,
        observedEntrance: oe,
        landmarks: lms,
      } = latestDataRef.current;

      const stage = computeFramingStage(nav);
      const targetBearingDeg = computeTargetFollowBearingDeg({
        riderPosition: rp,
        route: rt,
        progressM: nav?.progressM ?? 0,
        stage,
      });
      const nowMs = Date.now();
      const decision = forceImmediate
        ? { shouldUpdate: true, durationMs: 420, linear: false }
        : evaluateFollowCameraUpdate({
            prevAnchor: lastCameraAnchorRef.current,
            riderPosition: rp,
            targetBearingDeg,
            stage,
            isPlaying: Boolean(nav?.isPlaying),
            nowMs,
          });

      if (!decision.shouldUpdate) return;

      const containerH = containerRef.current?.clientHeight ?? 340;
      const followPadding = computeFollowCameraPadding(stage, containerH);

      lastCameraAnchorRef.current = {
        lat: rp.lat,
        lng: rp.lng,
        bearingDeg: targetBearingDeg,
        stage,
        updatedAtMs: nowMs,
      };

      const easingFn = decision.linear ? (t: number) => t : undefined;

      if (stage === 'DESTINATION') {
        const destBounds = computeDestinationFocusBounds({
          riderPosition: rp,
          customerPin: cp,
          observedEntrance: oe,
          landmarks: lms,
        });
        if (destBounds) {
          const cam = map.cameraForBounds(destBounds, {
            padding: followPadding,
            maxZoom: 18.2,
          });
          const destZoom = Math.min(
            18.2,
            Math.max(navLockedZoomRef.current ?? 17.6, cam?.zoom ?? 17.9)
          );
          navLockedZoomRef.current = destZoom;
          runProgrammaticMove(decision.durationMs, () => {
            map.easeTo({
              center: cam?.center ?? [rp.lng, rp.lat],
              zoom: destZoom,
              bearing: 0,
              padding: followPadding,
              duration: decision.durationMs,
              ...(easingFn ? { easing: easingFn } : {}),
            });
          });
          return;
        }
        const destZoom = Math.max(navLockedZoomRef.current ?? 17.6, 17.9);
        navLockedZoomRef.current = destZoom;
        runProgrammaticMove(decision.durationMs, () => {
          map.easeTo({
            center: [rp.lng, rp.lat],
            zoom: destZoom,
            bearing: 0,
            padding: followPadding,
            duration: decision.durationMs,
            ...(easingFn ? { easing: easingFn } : {}),
          });
        });
        return;
      }

      if (stage === 'APPROACH_NEAR') {
        const nearZoom = Math.min(18.0, Math.max(navLockedZoomRef.current ?? 17.4, 17.6));
        navLockedZoomRef.current = nearZoom;
        runProgrammaticMove(decision.durationMs, () => {
          map.easeTo({
            center: [rp.lng, rp.lat],
            zoom: nearZoom,
            bearing: targetBearingDeg,
            padding: followPadding,
            duration: decision.durationMs,
            ...(easingFn ? { easing: easingFn } : {}),
          });
        });
        return;
      }

      if (stage === 'EN_ROUTE') {
        if (navLockedZoomRef.current === null) {
          const aheadBounds = computeEnRouteFocusBounds({
            route: rt,
            progressM: nav?.progressM ?? 0,
            remainingRouteM: nav?.remainingRouteM ?? 400,
            riderPosition: rp,
            customerPin: cp,
            observedEntrance: oe,
            landmarks: lms,
          });
          const cam = map.cameraForBounds(aheadBounds, {
            padding: followPadding,
            maxZoom: 17.6,
          });
          navLockedZoomRef.current = Math.min(17.6, Math.max(17.0, cam?.zoom ?? 17.2));
        }
        runProgrammaticMove(decision.durationMs, () => {
          map.easeTo({
            center: [rp.lng, rp.lat],
            zoom: navLockedZoomRef.current ?? 17.2,
            bearing: targetBearingDeg,
            padding: followPadding,
            duration: decision.durationMs,
            ...(easingFn ? { easing: easingFn } : {}),
          });
        });
        return;
      }

      // Idle Follow (CORRIDOR stage when Follow/Recenter is active before STOP_ACTIVATED)
      const idleZoom = Math.min(17.5, Math.max(navLockedZoomRef.current ?? map.getZoom(), 17.0));
      navLockedZoomRef.current = idleZoom;
      runProgrammaticMove(decision.durationMs, () => {
        map.easeTo({
          center: [rp.lng, rp.lat],
          zoom: idleZoom,
          bearing: 0,
          padding: followPadding,
          duration: decision.durationMs,
          ...(easingFn ? { easing: easingFn } : {}),
        });
      });
    },
    [runProgrammaticMove]
  );

  // Pre-initialize MapLibre just before reaching the navigation section OR once browser initial paint settles
  useEffect(() => {
    if (mapMountReady) return;
    if (typeof window === 'undefined') return;

    let done = false;
    const triggerReady = () => {
      if (done) return;
      done = true;
      setMapMountReady(true);
    };

    let io: IntersectionObserver | null = null;
    if (wrapperRef.current && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            triggerReady();
            io?.disconnect();
          }
        },
        { rootMargin: '650px 0px', threshold: 0 }
      );
      io.observe(wrapperRef.current);
    }

    const winWithIdle = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    let idleId: number | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    if (winWithIdle.requestIdleCallback) {
      idleId = winWithIdle.requestIdleCallback(triggerReady, { timeout: 900 });
    } else {
      fallbackTimer = setTimeout(triggerReady, 350);
    }

    return () => {
      done = true;
      io?.disconnect();
      if (idleId !== null && winWithIdle.cancelIdleCallback) {
        winWithIdle.cancelIdleCallback(idleId);
      }
      if (fallbackTimer) clearTimeout(fallbackTimer);
    };
  }, [mapMountReady]);

  // Initialize MapLibre ONCE per styleUrl with self-hosted MapLibre v6 worker URL
  useEffect(() => {
    if (!mapMountReady) return;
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
          cooperativeGestures: true,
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

        const enterManualExplore = (ev: unknown) => {
          if (isProgrammaticMoveRef.current) return;
          if (!(ev as { originalEvent?: unknown })?.originalEvent) return;
          manualExploreRef.current = true;
          setFollowRider(false);
        };

        map.on('dragstart', enterManualExplore);
        map.on('zoomstart', enterManualExplore);
        map.on('rotatestart', enterManualExplore);
        map.on('pitchstart', enterManualExplore);
        map.on('moveend', () => {
          if (programmaticTimerRef.current) {
            clearTimeout(programmaticTimerRef.current);
            programmaticTimerRef.current = null;
          }
          isProgrammaticMoveRef.current = false;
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

        map.on('styleimagemissing', (ev) => {
          if (ev.id === 'gate') {
            ensureFallbackGateSprite(map);
          }
        });

        map.on('style.load', () => {
          if (cancelled || mapRef.current !== map) return;
          if (loadTimeout) {
            clearTimeout(loadTimeout);
            loadTimeout = null;
          }
          styleReadyRef.current = true;
          ensureFallbackGateSprite(map);
          const styleName = map.getStyle()?.name;
          const mode: 'online-tiles' | 'offline-geojson' =
            currentStyleKindRef.current === 'offline' || styleName === LOCAL_OFFLINE_STYLE.name
              ? 'offline-geojson'
              : 'online-tiles';
          setEngineMode(mode);
          onMapEngineStatus?.(mode);
          if (mode === 'online-tiles') {
            declutterOnlineStyleLayers(map);
          }
          syncCustomSourcesAndLayers(map, mode);
          if (!manualExploreRef.current) {
            fitMapToCorridor(map, false);
          }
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
      if (programmaticTimerRef.current) {
        clearTimeout(programmaticTimerRef.current);
        programmaticTimerRef.current = null;
      }
      isProgrammaticMoveRef.current = false;
      styleReadyRef.current = false;
      markersByKeyRef.current.forEach(({ marker }) => marker.remove());
      markersByKeyRef.current.clear();
      markerSelectHandlersRef.current.clear();
      riderMarkerRef.current?.remove();
      riderMarkerRef.current = null;
      riderArrowHaloRef.current = null;
      lastRiderSyncRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleUrl, mapMountReady]);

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

  // Reset manual exploration lock and refit whenever a different delivery order/scenario is selected
  useEffect(() => {
    manualExploreRef.current = false;
    lastCameraAnchorRef.current = null;
    navLockedZoomRef.current = null;
    const isNowNav = Boolean(navigationState?.isNavigating);
    const isNowPlaying = Boolean(navigationState?.isPlaying);
    prevNavigatingRef.current = isNowNav;
    prevPlayingRef.current = isNowPlaying;
    setFollowRider(isNowNav || isNowPlaying);
  }, [orderId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-engage Follow mode when active navigation begins or GPS movement starts/resumes
  useEffect(() => {
    const isNowNav = Boolean(navigationState?.isNavigating);
    const isNowPlaying = Boolean(navigationState?.isPlaying);
    const navStarted = !prevNavigatingRef.current && isNowNav;
    const playbackStarted = !prevPlayingRef.current && isNowPlaying;

    if (navStarted || playbackStarted) {
      manualExploreRef.current = false;
      lastCameraAnchorRef.current = null;
      setFollowRider(true);
    }
    prevNavigatingRef.current = isNowNav;
    prevPlayingRef.current = isNowPlaying;
  }, [navigationState?.isNavigating, navigationState?.isPlaying]);

  // Restore rider marker and camera coordinates cleanly when the operational map returns into viewport
  useEffect(() => {
    const becameVisible = !prevAnimActiveRef.current && mapAnimActive;
    prevAnimActiveRef.current = mapAnimActive;
    if (!becameVisible) return;

    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || engineMode === 'webgl-unavailable') return;

    map.resize();
    if (maplibregl) {
      syncRiderMarker(map, maplibregl, latestDataRef.current.riderPosition);
    }
    if (styleReadyRef.current && followRider && !manualExploreRef.current) {
      lastCameraAnchorRef.current = null;
      applyFollowCamera(map, true);
    }
  }, [mapAnimActive, followRider, engineMode, syncRiderMarker, applyFollowCamera]);

  // Synchronize GeoJSON sources/layers whenever data or style changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current || engineMode === 'webgl-unavailable') return;
    syncCustomSourcesAndLayers(map, engineMode);

    const routeSig = `${orderId ?? 'none'}:${route?.steps.length ?? 0}:${route?.totalLengthM ?? 0}:${Boolean(network?.segments.length)}`;
    if (routeSig !== lastFittedKeyRef.current && (network?.segments.length || route?.polyline.length)) {
      lastFittedKeyRef.current = routeSig;
      if (!followRider && !manualExploreRef.current) {
        fitMapToCorridor(map, true);
      }
    }
  }, [orderId, network, route, customerPin, observedEntrance, engineMode, styleLoadedVersion, followRider, syncCustomSourcesAndLayers, fitMapToCorridor]);

  // Keyed marker reconciliation: updates/adds/removes only changed markers instead of tearing down all DOM nodes
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || engineMode === 'webgl-unavailable') return;

    interface DesiredMarkerSpec {
      key: string;
      sig: string;
      lng: number;
      lat: number;
      anchor: 'top' | 'bottom' | 'center';
      onSelect?: () => void;
      createEl: () => HTMLElement;
    }

    const desired: DesiredMarkerSpec[] = [];

    if (pickup) {
      desired.push({
        key: 'pickup',
        sig: `pickup:${pickup.label}:${pickup.lat.toFixed(6)}:${pickup.lng.toFixed(6)}`,
        lng: pickup.lng,
        lat: pickup.lat,
        anchor: 'top',
        createEl: () => createPinElement('#334155', `Pickup: ${pickup.label}`, 'P', 'Pickup Hub'),
      });
    }

    if (customerPin) {
      desired.push({
        key: 'customerPin',
        sig: `customer:${customerPin.label}:${customerPin.lat.toFixed(6)}:${customerPin.lng.toFixed(6)}`,
        lng: customerPin.lng,
        lat: customerPin.lat,
        anchor: 'bottom',
        createEl: () => createPinElement('#d97706', 'Customer-Provided Map Pin', 'C', 'Customer Pin'),
      });
    }

    if (observedEntrance) {
      const color = observedEntrance.conflictWarning ? '#e11d48' : '#059669';
      desired.push({
        key: 'observedEntrance',
        sig: `ent:${observedEntrance.lat.toFixed(6)}:${observedEntrance.lng.toFixed(6)}:${observedEntrance.conflictWarning}:${observedEntrance.description ?? ''}:${observedEntrance.reliabilityLabel}:${highlightedEntrance}`,
        lng: observedEntrance.lng,
        lat: observedEntrance.lat,
        anchor: 'top',
        onSelect: () => setSelectedMarker({ kind: 'entrance', data: observedEntrance }),
        createEl: () =>
          createPinElement(
            color,
            observedEntrance.description
              ? `${observedEntrance.reliabilityLabel}: ${observedEntrance.description}`
              : observedEntrance.reliabilityLabel,
            observedEntrance.conflictWarning ? '!' : 'E',
            observedEntrance.conflictWarning ? 'Entrance Conflict' : 'Observed Entrance',
            '#ffffff',
            () => markerSelectHandlersRef.current.get('observedEntrance')?.(),
            highlightedEntrance
          ),
      });
    }

    for (const lm of landmarks) {
      const key = `landmark:${lm.landmarkId}`;
      const isHighlighted = highlightedLandmarkId === lm.landmarkId;
      desired.push({
        key,
        sig: `${key}:${lm.lat.toFixed(6)}:${lm.lng.toFixed(6)}:${lm.conflictWarning}:${lm.name}:${lm.reliabilityLabel}:${isHighlighted}`,
        lng: lm.lng,
        lat: lm.lat,
        anchor: 'bottom',
        onSelect: () => setSelectedMarker({ kind: 'landmark', data: lm }),
        createEl: () =>
          createPinElement(
            lm.conflictWarning ? '#e11d48' : '#0D9488',
            `${lm.name} (${lm.reliabilityLabel})`,
            'L',
            lm.name,
            '#CCFBF1',
            () => markerSelectHandlersRef.current.get(key)?.(),
            isHighlighted
          ),
      });
    }

    for (const mm of maneuverMarkers) {
      if (mm.maneuverLat !== null && mm.maneuverLng !== null) {
        const key = `mm:${mm.instructionId}`;
        desired.push({
          key,
          sig: `${key}:${mm.maneuverLat.toFixed(6)}:${mm.maneuverLng.toFixed(6)}:${mm.conflictWarning}:${mm.actionType}:${mm.landmarkName ?? ''}`,
          lng: mm.maneuverLng,
          lat: mm.maneuverLat,
          anchor: 'center',
          createEl: () =>
            createPinElement(
              mm.conflictWarning ? '#e11d48' : '#2563eb',
              `${mm.actionType}${mm.landmarkName ? ` @ ${mm.landmarkName}` : ''}`,
              mm.actionType.includes('RIGHT') ? 'R' : mm.actionType.includes('LEFT') ? 'L' : '↑',
              mm.actionType.replace('TURN_', 'Turn ')
            ),
        });
      }
      if (mm.announceLat !== null && mm.announceLng !== null) {
        const key = `ma:${mm.instructionId}`;
        desired.push({
          key,
          sig: `${key}:${mm.announceLat.toFixed(6)}:${mm.announceLng.toFixed(6)}`,
          lng: mm.announceLng,
          lat: mm.announceLat,
          anchor: 'center',
          createEl: () => {
            const dot = document.createElement('div');
            dot.className = 'h-3 w-3 rounded-full border border-white bg-indigo-500/80 shadow';
            dot.title = 'Announcement Trigger Point';
            return dot;
          },
        });
      }
    }

    const desiredKeys = new Set(desired.map((d) => d.key));
    for (const [existingKey, entry] of Array.from(markersByKeyRef.current.entries())) {
      if (!desiredKeys.has(existingKey)) {
        entry.marker.remove();
        markersByKeyRef.current.delete(existingKey);
        markerSelectHandlersRef.current.delete(existingKey);
      }
    }

    for (const spec of desired) {
      if (spec.onSelect) {
        markerSelectHandlersRef.current.set(spec.key, spec.onSelect);
      } else {
        markerSelectHandlersRef.current.delete(spec.key);
      }
      const existing = markersByKeyRef.current.get(spec.key);
      if (existing && existing.sig === spec.sig) {
        continue;
      }
      if (existing) {
        existing.marker.remove();
      }
      const marker = new maplibregl.Marker({
        element: spec.createEl(),
        anchor: spec.anchor,
      })
        .setLngLat([spec.lng, spec.lat])
        .addTo(map);
      markersByKeyRef.current.set(spec.key, { marker, sig: spec.sig });
    }
  }, [pickup, customerPin, observedEntrance, landmarks, maneuverMarkers, highlightedLandmarkId, highlightedEntrance, engineMode, styleLoadedVersion, mapMountReady]);

  const riderLat = riderPosition.lat;
  const riderLng = riderPosition.lng;
  const riderBearingDeg = riderPosition.bearingDeg;
  const riderOffRoute = riderPosition.offRoute;

  // Synchronize moving rider marker + smooth throttled lower-middle Follow camera using primitive deps
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || engineMode === 'webgl-unavailable') return;

    syncRiderMarker(map, maplibregl, {
      lat: riderLat,
      lng: riderLng,
      bearingDeg: riderBearingDeg,
      offRoute: riderOffRoute,
    });

    if (!styleReadyRef.current || !followRider || manualExploreRef.current) {
      return;
    }

    applyFollowCamera(map, false);
  }, [
    riderLat,
    riderLng,
    riderBearingDeg,
    riderOffRoute,
    navigationState?.isNavigating,
    navigationState?.isPlaying,
    navigationState?.isArrived,
    navigationState?.remainingRouteM,
    navigationState?.progressM,
    route,
    followRider,
    engineMode,
    styleLoadedVersion,
    mapMountReady,
    syncRiderMarker,
    applyFollowCamera,
  ]);

  if (engineMode === 'webgl-unavailable') {
    return (
      <div
        ref={wrapperRef}
        className="flex h-[225px] w-full flex-col items-center justify-center rounded-xl border border-amber-300 bg-slate-100 p-4 text-center sm:h-[250px] md:h-[270px] lg:h-[290px] xl:h-[305px]"
      >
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
    <div
      ref={wrapperRef}
      className={`relative h-[225px] w-full overflow-hidden bg-slate-100 sm:h-[250px] md:h-[270px] lg:h-[290px] xl:h-[305px] ${
        framed ? 'rounded-[var(--radius-card)] border border-dv-border' : ''
      } ${mapAnimActive ? '' : 'dv-anim-paused'}`}
    >
      <div ref={containerRef} className="h-full w-full" />

      {!network && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-100/92">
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

      {/* Top Right Framing & Accessible Zoom Controls */}
      <div className="absolute right-2.5 top-2.5 flex flex-wrap items-center gap-1.5">
        <div className="inline-flex items-center overflow-hidden rounded-lg border border-slate-300 bg-white/95 shadow-sm">
          <button
            type="button"
            aria-label="Zoom in map"
            title="Zoom in (or Ctrl + scroll)"
            onClick={() => {
              manualExploreRef.current = true;
              setFollowRider(false);
              runProgrammaticMove(220, () => {
                mapRef.current?.zoomIn({ duration: 220 });
              });
            }}
            className="inline-flex h-9 w-8 items-center justify-center border-r border-slate-200 text-slate-700 hover:bg-slate-50 active:bg-slate-100"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="Zoom out map"
            title="Zoom out (or Ctrl + scroll)"
            onClick={() => {
              manualExploreRef.current = true;
              setFollowRider(false);
              runProgrammaticMove(220, () => {
                mapRef.current?.zoomOut({ duration: 220 });
              });
            }}
            className="inline-flex h-9 w-8 items-center justify-center text-slate-700 hover:bg-slate-50 active:bg-slate-100"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            manualExploreRef.current = false;
            setFollowRider(false);
            if (mapRef.current) fitMapToCorridor(mapRef.current, true, true);
          }}
          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 bg-white/95 px-2.5 py-1 text-xs font-semibold text-slate-800 shadow-sm hover:bg-slate-50"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          Fit Route
        </button>
        <button
          type="button"
          aria-label={followRider ? 'Following rider' : 'Recenter map on rider'}
          title={followRider ? 'Camera following rider' : 'Recenter map and resume following rider'}
          onClick={() => {
            manualExploreRef.current = false;
            lastCameraAnchorRef.current = null;
            setFollowRider(true);
            if (mapRef.current && styleReadyRef.current) {
              applyFollowCamera(mapRef.current, true);
            }
          }}
          className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold shadow-sm transition ${
            followRider
              ? 'border-slate-900 bg-slate-900 text-white hover:bg-slate-800'
              : 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
          }`}
        >
          <LocateFixed className="h-3.5 w-3.5" />
          {followRider ? 'Following' : 'Recenter'}
        </button>
      </div>

      {/* Selected Landmark / Entrance Inspection Overlay */}
      {selectedMarker && (
        <div className="absolute left-2.5 bottom-12 z-10 w-[min(320px,calc(100%-20px))] rounded-xl border border-teal-200 bg-white/98 p-3 text-xs text-dv-text shadow-md">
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
            <div className="mt-2 space-y-1.5 text-[11px] text-dv-text-secondary">
              {selectedMarker.data.description && (
                <p className="text-dv-text">{selectedMarker.data.description}</p>
              )}
              {formatVisualDetailTags(selectedMarker.data.visualDetails).length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {formatVisualDetailTags(selectedMarker.data.visualDetails).map((tag) => (
                    <span
                      key={tag}
                      className="rounded-md border border-teal-200 bg-teal-50 px-1.5 py-0.5 text-[10px] font-medium text-teal-900"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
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
});
