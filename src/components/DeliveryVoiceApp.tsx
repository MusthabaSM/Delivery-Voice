'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DeliveryPhoneLensMap } from '@/components/landing/DeliveryPhoneLensMap';
import type { HealthData } from '@/components/Phase1DashboardClient';
import type { OrderRecord } from '@/lib/delivery/lifecycle';
import {
  advanceSimulatedProgressM,
  applySimulatedGpsModifiers,
  computeLargeJumpProgressM,
  interpolatePositionAtProgress,
  type SimulatorSpeed,
} from '@/lib/sim/gps-simulator';
import {
  VoicePlaybackController,
  type SpokenLogEntry,
} from '@/lib/voice/audio-controller';
import { describeCurrentNavigationInstruction } from '@/lib/voice/guidance-renderer';
import { useVoiceAssistant } from '@/lib/voice/use-voice-assistant';
import type { WebNavigationTarget } from '@/lib/voice/command-intent';
import type {
  OrchestratedCue,
  OrchestrationTickResult,
} from '@/lib/voice/orchestrator/decision-engine';
import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';
import {
  RiderModeCockpit,
  type ActiveCaptureUiState,
  type RecentPersistedKnowledge,
} from '@/components/rider/RiderModeCockpit';
import {
  ScrollMapCanvas,
  type RouteWaypointAnchor,
} from '@/components/map/ScrollMapCanvas';
import {
  PersistentVoiceCompanion,
  type WebsiteNavFeedback,
} from '@/components/voice/PersistentVoiceCompanion';
import { VoiceMapWaypoint } from '@/components/voice/VoiceMapWaypoint';
import { SharedLandmarksWaypoint } from '@/components/knowledge/SharedLandmarksWaypoint';
import { DeliveryControlsWaypoint } from '@/components/demo/DeliveryControlsWaypoint';
import type { RiderVoiceAssistantUiProps } from '@/components/rider/RiderModeCockpit';
import type { VoiceTraceData } from '@/components/demo/DemoControlCentre';
import type {
  MapEligibleLandmark,
  MapManeuverMarker,
  MapNetworkData,
  ObservedEntranceVisualDetails,
} from '@/components/map/IndiranagarMap';
import type { MemoryInspectData } from '@/components/inspector/SharedMemoryInspector';

const ROUTE_WAYPOINTS: RouteWaypointAnchor[] = [
  { id: 'voice-waypoint', target: 'VOICE', label: 'Voice Companion' },
  { id: 'map-waypoint', target: 'MAP', label: 'Navigation Map' },
  { id: 'landmarks-waypoint', target: 'LANDMARKS', label: 'Shared Landmarks' },
  { id: 'controls-waypoint', target: 'CONTROLS', label: 'Delivery Controls' },
];

interface SessionRow {
  partner_id: string;
  display_name: string;
  preferred_language: SupportedVoiceLanguage;
  active_order_id: string | null;
  safety_state: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
  speed_kmh: number;
  lng: number | null;
  lat: number | null;
  route_progress_m: number;
  context_epoch: number;
}

export function DeliveryVoiceApp({ initialHealth }: { initialHealth: HealthData }) {
  const playbackRef = useRef<VoicePlaybackController | null>(null);
  if (!playbackRef.current) {
    playbackRef.current = new VoicePlaybackController();
  }

  // Authoritative concurrency/context tracking (Clarifications 4, 5, 6)
  const tickSeqRef = useRef(0);
  const inFlightTickRef = useRef(false);
  const activeContextKeyRef = useRef('');
  const contextEpochRef = useRef<number>(1);
  const jitterSeedRef = useRef(1);
  const trafficEnvStateRef = useRef<'NORMAL' | 'POSSIBLE_TRAFFIC' | 'TRAFFIC_NOISE_MODE' | 'RECOVERING'>('NORMAL');

  const [webNavFeedback, setWebNavFeedback] = useState<WebsiteNavFeedback | null>(null);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState('33333333-3333-4333-8333-333333330001');
  const selectedOrderIdRef = useRef(selectedOrderId);
  selectedOrderIdRef.current = selectedOrderId;
  const prevEpochOrderRef = useRef('');
  const cueEpochMapRef = useRef(new Map<string, number>());

  // Simulator controls
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<SimulatorSpeed>(1);
  const [simProgressM, setSimProgressM] = useState(0);
  const simProgressRef = useRef(0);
  const activeOrderIdRef = useRef('33333333-3333-4333-8333-333333330001');
  const speedRef = useRef<SimulatorSpeed>(1);
  const seekDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    simProgressRef.current = simProgressM;
  }, [simProgressM]);
  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);
  useEffect(() => {
    playbackRef.current?.queue.setLiveProgressGetter(() => simProgressRef.current);
    return () => {
      if (seekDebounceTimerRef.current) {
        clearTimeout(seekDebounceTimerRef.current);
        seekDebounceTimerRef.current = null;
      }
    };
  }, []);
  const [accuracyM, setAccuracyM] = useState(6);
  const [jitterEnabled, setJitterEnabled] = useState(false);
  const [offRouteEnabled, setOffRouteEnabled] = useState(false);
  const [forceOfflineGeoJson, setForceOfflineGeoJson] = useState(false);
  const [mapEngineStatus, setMapEngineStatus] = useState<'online-tiles' | 'offline-geojson' | 'webgl-unavailable'>('online-tiles');

  // Map, Evidence & Audio State
  const [network, setNetwork] = useState<MapNetworkData | null>(null);
  const [mapRiderCtx, setMapRiderCtx] = useState<{
    pickup: { lat: number; lng: number; label: string } | null;
    customerPin: { lat: number; lng: number; label: string } | null;
    observedEntrance: {
      lat: number;
      lng: number;
      description: string | null;
      reliabilityLabel: string;
      conflictWarning: boolean;
      unitNotes: string[];
      visualDetails?: ObservedEntranceVisualDetails;
    } | null;
    pinToEntranceDisplacementM: number | null;
    landmarks: MapEligibleLandmark[];
    maneuverMarkers: MapManeuverMarker[];
  }>({
    pickup: null,
    customerPin: null,
    observedEntrance: null,
    pinToEntranceDisplacementM: null,
    landmarks: [],
    maneuverMarkers: [],
  });
  const [inspectData, setInspectData] = useState<MemoryInspectData | null>(null);
  const [addressEvidence, setAddressEvidence] = useState<Record<string, unknown> | null>(null);

  const [lastTick, setLastTick] = useState<OrchestrationTickResult | null>(null);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [spokenHistory, setSpokenHistory] = useState<SpokenLogEntry[]>([]);
  const [latestSpoken, setLatestSpoken] = useState<SpokenLogEntry | null>(null);

  const [activeCapture, setActiveCapture] = useState<ActiveCaptureUiState | null>(null);
  const [voiceSubmitResult, setVoiceSubmitResult] = useState<{
    status: string;
    confirmationText: string;
    clarificationPrompt?: string | null;
    error?: string | null;
  } | null>(null);
  const [voiceTrace, setVoiceTrace] = useState<VoiceTraceData | null>(null);
  const [resetLoading, setResetLoading] = useState(false);
  const [replayLoading, setReplayLoading] = useState<'restart' | 'approach' | null>(null);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [recentPersistedKnowledge, setRecentPersistedKnowledge] =
    useState<RecentPersistedKnowledge | null>(null);

  const activeOrder = useMemo(
    () => orders.find((o) => o.id === selectedOrderId) ?? orders[0] ?? null,
    [orders, selectedOrderId]
  );
  const activePartnerId = activeOrder?.partnerId ?? 'partner-a';
  const activeSession = useMemo(
    () => sessions.find((s) => s.partner_id === activePartnerId) ?? null,
    [sessions, activePartnerId]
  );
  const partnerOrders = useMemo(
    () => orders.filter((o) => o.partnerId === activePartnerId),
    [orders, activePartnerId]
  );

  // Synchronize context keys & epoch cleanly without ever rolling back a newer epoch for the same order
  useEffect(() => {
    const nextOrderId = activeOrder?.id ?? '';
    const orderChanged = prevEpochOrderRef.current !== nextOrderId;
    prevEpochOrderRef.current = nextOrderId;
    activeOrderIdRef.current = nextOrderId;
    activeContextKeyRef.current = `${activePartnerId}:${nextOrderId}`;
    if (activeSession?.context_epoch) {
      contextEpochRef.current = orderChanged
        ? activeSession.context_epoch
        : Math.max(contextEpochRef.current, activeSession.context_epoch);
    }
  }, [activePartnerId, activeOrder?.id, activeSession?.context_epoch]);

  const routePosition = useMemo(() => {
    if (!activeOrder?.route) return null;
    return interpolatePositionAtProgress(activeOrder.route, simProgressM);
  }, [activeOrder?.route, simProgressM]);

  const loadBackendSnapshots = useCallback(async (orderIdOverride?: string, progressOverride?: number) => {
    const targetOrderId = orderIdOverride ?? selectedOrderIdRef.current;
    const targetProgress = progressOverride ?? simProgressRef.current;

    try {
      setLoadError(null);
      const [delivRes, mapRes, inspectRes] = await Promise.all([
        fetch('/api/deliveries', { cache: 'no-store' }),
        fetch(
          `/api/map/context?orderId=${encodeURIComponent(targetOrderId)}&progressM=${encodeURIComponent(String(targetProgress))}`,
          { cache: 'no-store' }
        ),
        fetch(
          `/api/memory/inspect?orderId=${encodeURIComponent(targetOrderId)}&progressM=${encodeURIComponent(String(targetProgress))}`,
          { cache: 'no-store' }
        ),
      ]);

      let latestOrd: OrderRecord | null = null;
      if (delivRes.ok) {
        const d = (await delivRes.json()) as { orders: OrderRecord[]; sessions: SessionRow[] };
        setOrders(d.orders);
        setSessions(d.sessions);
        const ord = d.orders.find((o) => o.id === targetOrderId) ?? d.orders[0] ?? null;
        latestOrd = ord;
        const sess = ord ? d.sessions.find((s) => s.partner_id === ord.partnerId) : null;
        if (sess?.context_epoch) {
          contextEpochRef.current =
            ord?.id === activeOrderIdRef.current
              ? Math.max(contextEpochRef.current, sess.context_epoch)
              : sess.context_epoch;
        }

        if (ord) {
          const resAddr = await fetch('/api/addresses/resolve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              rawAddressText: ord.rawAddressText,
              unitText: ord.rawUnitText,
              pinLat: ord.customerPinCoords.lat,
              pinLng: ord.customerPinCoords.lng,
              platformName: ord.platformName,
              persistUnitIfMatched: false,
            }),
          });
          if (resAddr.ok) {
            setAddressEvidence(await resAddr.json());
          }
        }
      } else {
        setLoadError(`Unable to load delivery state (${delivRes.status}).`);
      }

      if (mapRes.ok) {
        const m = await mapRes.json();
        setNetwork(m.network);
        if (m.riderContext) {
          setMapRiderCtx({
            pickup: m.riderContext.pickupCoords
              ? {
                  lat: m.riderContext.pickupCoords.lat,
                  lng: m.riderContext.pickupCoords.lng,
                  label: m.riderContext.pickupName,
                }
              : null,
            customerPin: m.riderContext.customerPin,
            observedEntrance: m.riderContext.observedEntrance,
            pinToEntranceDisplacementM: m.riderContext.pinToEntranceDisplacementM,
            landmarks: m.riderContext.eligibleLandmarks ?? [],
            maneuverMarkers: m.riderContext.eligibleManeuverMarkers ?? [],
          });
        }
      }

      if (inspectRes.ok) {
        setInspectData(await inspectRes.json());
      }
      return latestOrd;
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Network error loading workspace.');
      return null;
    } finally {
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBackendSnapshots();
    // Initial hydration only; subsequent refreshes are event-driven
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dispatchAudioCue = useCallback(
    async (cues: OrchestratedCue[], orderId: string, progressM: number, epoch: number) => {
      const ctrl = playbackRef.current!;
      const startCtx = activeContextKeyRef.current;

      // Relevance check: use only orderId + progress window. The epoch guard is intentionally
      // omitted here because contextEpochRef.current advances every GPS tick (every 650ms)
      // and cues dispatched from one tick would be killed mid-playback by the next tick's
      // epoch update. GPS expiry (expiresAtProgressM) is the authoritative staleness guard.
      const isCueStillRelevant = (cue: OrchestratedCue) => {
        return (
          cue.orderId === activeOrderIdRef.current &&
          simProgressRef.current <= cue.expiresAtProgressM
        );
      };

      // Defer briefly only when an active conversation reply is mid-sentence (never drop upcoming turns/landmarks)
      const conversationalBusy = ctrl.isConversationalActive();
      const hasEmergencyCaution = cues.some(
        (c) => c.category === 'CONFLICT_CAUTION' || c.category === 'OFF_ROUTE_REASSESS'
      );

      if (conversationalBusy && !hasEmergencyCaution) {
        // Wait briefly for the current conversational response to finish. Do NOT abort on epoch
        // change here — the epoch advances every GPS tick (650ms) so a 1200ms wait always sees
        // a newer epoch and would permanently drop all deferred navigation cues.
        await ctrl.waitUntilIdle(1200);
        if (activeContextKeyRef.current !== startCtx) {
          // Only abort on a full context switch (order change / reset), not epoch advance.
          return;
        }
      } else if (cues.some((c) => c.priority >= 80)) {
        // Imminent turns, caution & off-route guidance preempt non-essential routine narration
        ctrl.interruptNonEssential('Urgent navigation guidance prioritized');
      }

      const relevantCues = cues.filter(
        (c) =>
          c.orderId === activeOrderIdRef.current &&
          simProgressRef.current <= c.expiresAtProgressM
      );
      if (relevantCues.length === 0) {
        return;
      }

      for (const c of relevantCues) {
        cueEpochMapRef.current.set(c.cueKey, epoch);
      }

      ctrl.queue.setContext(orderId, simProgressRef.current);
      ctrl.queue.enqueue(relevantCues, Date.now(), {
        preemptLowerPriority: speedRef.current >= 2,
      });

      await ctrl.queue.drain({
        getLiveProgressM: () => simProgressRef.current,
        shouldSpeakCue: isCueStillRelevant,
        onLifecycle: (item) => {
          // Only abort on a full context switch (order change / reset).
          // Do NOT abort on epoch advance — epochs increment every GPS tick.
          if (activeContextKeyRef.current !== startCtx) return;
          if (item.lifecycle === 'QUEUED' || item.lifecycle === 'PLAYING' || item.lifecycle === 'EXPIRED') {
            const liveProg = simProgressRef.current;
            const tempEntry: SpokenLogEntry = {
              id: `${item.cue.cueKey}-${item.lifecycle}-${Date.now()}`,
              cueKey: item.cue.cueKey,
              orderId: item.cue.orderId,
              category: item.cue.category,
              source: item.cue.source,
              language: item.cue.language,
              spokenText: item.cue.spokenText,
              ttsProvider: 'pending',
              fallbackUsed: false,
              fallbackReason: null,
              outcome: item.lifecycle,
              reason: item.reason,
              progressM: liveProg,
              at: new Date().toISOString(),
            };
            if (item.lifecycle === 'PLAYING') {
              setLatestSpoken(tempEntry);
            }
            void fetch('/api/voice/orchestrate/ack', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                orderId: item.cue.orderId,
                cueKey: item.cue.cueKey,
                outcome: item.lifecycle,
                progressM: liveProg,
                failureReason: item.reason ?? null,
                expectedEpoch: epoch,
              }),
            }).catch(() => {});
          }
        },
        play: async (cue) => {
          let resolvedProvider = 'text-only';
          let fallbackUsed = false;
          let fallbackReason: string | null = null;
          let resolvedReason: string | undefined;

          const playRes = await ctrl.playCueNow(cue, {
            isStillValid: () => isCueStillRelevant(cue),
            onResolved: (meta) => {
              resolvedProvider = meta.ttsProvider;
              fallbackUsed = meta.fallbackUsed;
              fallbackReason = meta.fallbackReason;
              resolvedReason = meta.reason;
            },
          });

          const resolvedOutcome: SpokenLogEntry['outcome'] = playRes.outcome;
          const liveProg = simProgressRef.current;
          const entry: SpokenLogEntry = {
            id: `${cue.cueKey}-${Date.now()}`,
            cueKey: cue.cueKey,
            orderId: cue.orderId,
            category: cue.category,
            source: cue.source,
            language: cue.language,
            spokenText: cue.spokenText,
            ttsProvider: resolvedProvider,
            fallbackUsed,
            fallbackReason,
            outcome: resolvedOutcome,
            reason: resolvedReason,
            progressM: liveProg,
            at: new Date().toISOString(),
          };
          if (
            activeContextKeyRef.current === startCtx &&
            resolvedOutcome !== 'EXPIRED' &&
            resolvedOutcome !== 'CANCELLED'
          ) {
            setLatestSpoken(entry);
            setSpokenHistory((prev) => [entry, ...prev].slice(0, 50));
          }

          await fetch('/api/voice/orchestrate/ack', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              orderId: cue.orderId,
              cueKey: cue.cueKey,
              outcome:
                resolvedOutcome === 'SPOKEN' ||
                resolvedOutcome === 'BLOCKED_AUTOPLAY' ||
                resolvedOutcome === 'TEXT_ONLY' ||
                resolvedOutcome === 'CANCELLED' ||
                resolvedOutcome === 'EXPIRED'
                  ? resolvedOutcome
                  : 'FAILED',
              progressM: liveProg,
              failureReason: resolvedReason ?? null,
              expectedEpoch: epoch,
            }),
          }).catch(() => {});

          return { ok: playRes.ok, outcome: playRes.outcome, reason: playRes.reason };
        },
      });
    },
    []
  );

  // Decoupled HTTP telemetry dispatcher with stale-request & server-epoch protection.
  // Audio synthesis & playback drain asynchronously so long cues never stall telemetry ticks.
  const sendSerializedNavigationTick = useCallback(
    async (
      progressOverride: number,
      opts?: {
        parkedConfirmed?: boolean;
        speedKmh?: number;
        offRouteOverride?: boolean;
        orderOverride?: OrderRecord | null;
        isSeek?: boolean;
        interactionReason?: 'PLAYBACK' | 'SEEK' | 'RESUME' | 'START';
      }
    ) => {
      const targetOrder = opts?.orderOverride ?? activeOrder;
      if (!targetOrder?.route) return;
      if (!opts?.isSeek && inFlightTickRef.current) return;
      if (!['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(targetOrder.status)) return;

      inFlightTickRef.current = true;
      const reqSeq = ++tickSeqRef.current;
      const reqCtx = `${targetOrder.partnerId}:${targetOrder.id}`;
      const reqEpoch = contextEpochRef.current;

      try {
        const basePos = interpolatePositionAtProgress(targetOrder.route, progressOverride);
        jitterSeedRef.current += 1;
        const gps = applySimulatedGpsModifiers(basePos, {
          jitterEnabled,
          accuracyM,
          jitterSeed: jitterSeedRef.current,
          offRouteEnabled: opts?.offRouteOverride ?? offRouteEnabled,
        });

        const simMult = speedRef.current;
        const moving = opts?.parkedConfirmed
          ? false
          : activeSession?.safety_state !== 'SAFELY_PARKED' &&
            activeSession?.safety_state !== 'STOPPED_IN_TRAFFIC';
        const resolvedSpeedKmh =
          opts?.speedKmh ?? (moving ? Math.round(10 * simMult * 3.6) : 0);

        const res = await fetch('/api/voice/orchestrate/tick', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orderId: targetOrder.id,
            partnerId: targetOrder.partnerId,
            lat: gps.lat,
            lng: gps.lng,
            speedKmh: resolvedSpeedKmh,
            accuracyM,
            parkedConfirmed:
              opts?.parkedConfirmed ?? activeSession?.safety_state === 'SAFELY_PARKED',
            targetLang: activeSession?.preferred_language,
            expectedEpoch: reqEpoch,
            simSpeedMultiplier: simMult,
            isSeek: opts?.isSeek ?? false,
            seekProgressM: opts?.isSeek ? progressOverride : undefined,
            interactionReason: opts?.interactionReason,
          }),
        });

        // Drop stale out-of-order response after context switch/reset, seek, or newer sequence
        if (reqSeq !== tickSeqRef.current || reqCtx !== activeContextKeyRef.current) {
          return;
        }
        if (res.status === 409) {
          // Server epoch rejected stale request -> re-sync snapshots cleanly without mutating state
          await loadBackendSnapshots(targetOrder.id, progressOverride);
          return;
        }
        if (!res.ok) return;

        const data = (await res.json()) as { ok: boolean; tick: OrchestrationTickResult };
        if (reqSeq !== tickSeqRef.current || reqCtx !== activeContextKeyRef.current) {
          return;
        }

        contextEpochRef.current = data.tick.contextEpoch;
        setLastTick(data.tick);

        if (data.tick.eligibleCues.length > 0) {
          const cuesToPlay =
            trafficEnvStateRef.current === 'TRAFFIC_NOISE_MODE'
              ? data.tick.eligibleCues.filter((cue) =>
                  [
                    'CONFLICT_CAUTION',
                    'IMMINENT_TURN',
                    'BASELINE_ROUTE_CUE',
                    'FINAL_APPROACH_ENTRANCE',
                    'OFF_ROUTE_REASSESS',
                    'DESTINATION_ARRIVED',
                  ].includes(cue.category)
                )
              : data.tick.eligibleCues;

          if (cuesToPlay.length > 0) {
            // Drain queue asynchronously so multi-second speech playback never blocks subsequent ticks
            void dispatchAudioCue(
              cuesToPlay,
              data.tick.orderId,
              data.tick.routeProgressM,
              data.tick.contextEpoch
            );
          }
        }
      } finally {
        inFlightTickRef.current = false;
      }
    },
    [
      activeOrder,
      activeSession?.preferred_language,
      activeSession?.safety_state,
      accuracyM,
      dispatchAudioCue,
      jitterEnabled,
      loadBackendSnapshots,
      offRouteEnabled,
    ]
  );

  // Route-geometry playback timer (stopped automatically on Pause / SAFELY_PARKED / completion)
  useEffect(() => {
    if (!isPlaying || !activeOrder?.route) return;
    const totalLen = activeOrder.route.totalLengthM;
    const intervalMs = speed >= 4 ? 450 : 650;
    const dtSeconds = intervalMs / 1000;

    const timer = setInterval(() => {
      const { nextProgressM, reachedDestination } = advanceSimulatedProgressM(
        simProgressRef.current,
        totalLen,
        dtSeconds,
        speed,
        10
      );
      simProgressRef.current = nextProgressM;
      setSimProgressM(nextProgressM);
      void sendSerializedNavigationTick(nextProgressM, {
        parkedConfirmed: false,
        speedKmh: Math.round(10 * speed * 3.6),
        interactionReason: 'PLAYBACK',
      });
      if (reachedDestination) {
        setIsPlaying(false);
      }
    }, intervalMs);

    return () => clearInterval(timer);
  }, [isPlaying, activeOrder?.route, speed, sendSerializedNavigationTick]);

  function cancelContextAndResetLocalAudio(reason: string) {
    tickSeqRef.current += 1;
    cueEpochMapRef.current.clear();
    playbackRef.current?.cancelAll(reason);
    setActiveCapture(null);
    setLastTick(null);
    setLatestSpoken(null);
  }

  async function handleSetSafetyState(
    state: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED'
  ): Promise<{ ok: boolean; error?: string }> {
    if (state === 'SAFELY_PARKED') {
      // Explicit UI park pauses simulator; spoken claims go through isGpsPlaying check first
      setIsPlaying(false);
    } else {
      setActiveCapture(null);
    }

    const pos = routePosition ?? {
      lat: activeOrder?.pickupCoords.lat ?? 12.972019,
      lng: activeOrder?.pickupCoords.lng ?? 77.641239,
      bearingDeg: 88.4,
      segmentId: null,
      progressM: 0,
    };

    const res = await fetch('/api/deliveries/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partnerId: activePartnerId,
        safetyState: state,
        speedKmh: state === 'MOVING' ? 22 : 0,
        lat: pos.lat,
        lng: pos.lng,
        bearingDeg: pos.bearingDeg,
        segmentId: pos.segmentId,
        routeProgressM: simProgressM,
      }),
    });

    if (res.ok) {
      const data = (await res.json().catch(() => null)) as { ok?: boolean; session?: SessionRow } | null;
      if (data?.session) {
        setSessions((prev) =>
          prev.map((s) => (s.partner_id === activePartnerId ? { ...s, ...data.session } : s))
        );
      }
      // Refresh rich map/memory snapshots asynchronously so confirmation responses never wait on extra GETs
      void loadBackendSnapshots(activeOrder?.id, simProgressM);
      return { ok: true };
    }
    const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    return { ok: false, error: errBody.error ?? 'Failed to update safety state.' };
  }

  async function handleChangeLanguage(lang: SupportedVoiceLanguage) {
    const pos = routePosition;
    await fetch('/api/deliveries/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partnerId: activePartnerId,
        safetyState: activeSession?.safety_state ?? 'MOVING',
        speedKmh: activeSession?.safety_state === 'MOVING' ? 22 : 0,
        lat: pos?.lat,
        lng: pos?.lng,
        preferredLanguage: lang,
      }),
    });
    await loadBackendSnapshots(activeOrder?.id, simProgressM);
  }

  async function handleTriggerLifecycle(
    orderId: string,
    eventType: string
  ): Promise<{ ok: boolean; error?: string }> {
    if (eventType === 'STOP_ACTIVATED') {
      playbackRef.current?.unlockAudio();
      setAudioUnlocked(true);
    }
    if (['DELIVERY_COMPLETED', 'DELIVERY_FAILED', 'ORDER_CANCELLED', 'STOP_ACTIVATED'].includes(eventType)) {
      cancelContextAndResetLocalAudio(`Lifecycle event ${eventType}`);
      setIsPlaying(false);
      simProgressRef.current = 0;
      setSimProgressM(0);
    }

    const res = await fetch('/api/deliveries/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, eventType }),
    });
    const body = await res.json().catch(() => ({}));
    const freshOrd = await loadBackendSnapshots(orderId, 0);

    if (res.ok && freshOrd && (eventType === 'STOP_ACTIVATED' || eventType === 'DESTINATION_ARRIVED')) {
      const targetProgress = eventType === 'STOP_ACTIVATED' ? 0 : simProgressRef.current;
      activeContextKeyRef.current = `${freshOrd.partnerId}:${freshOrd.id}`;
      await sendSerializedNavigationTick(targetProgress, {
        parkedConfirmed:
          eventType === 'STOP_ACTIVATED' ? false : activeSession?.safety_state === 'SAFELY_PARKED',
        speedKmh:
          eventType === 'STOP_ACTIVATED'
            ? Math.round(10 * speedRef.current * 3.6)
            : activeSession?.safety_state === 'SAFELY_PARKED'
              ? 0
              : 12,
        interactionReason: eventType === 'STOP_ACTIVATED' ? 'START' : undefined,
        orderOverride: freshOrd,
      });
    }

    if (!res.ok) {
      return { ok: false, error: body.error ?? `Transition failed (${res.status})` };
    }
    return { ok: true };
  }

  async function handleSelectScenario(scenario: 'A' | 'B' | 'C') {
    const targetOrderId =
      scenario === 'A'
        ? '33333333-3333-4333-8333-333333330001'
        : scenario === 'B'
          ? '33333333-3333-4333-8333-333333330002'
          : '33333333-3333-4333-8333-333333330003';

    setIsPlaying(false);
    setOffRouteEnabled(false);
    setVoiceSubmitResult(null);
    cancelContextAndResetLocalAudio(`Switched to Scenario ${scenario}`);
    setSelectedOrderId(targetOrderId);
    simProgressRef.current = 0;
    setSimProgressM(0);
    setLatestSpoken(null);
    setSpokenHistory([]);
    setVoiceSubmitResult(null);
    setVoiceTrace(null);
    setRecentPersistedKnowledge(null);
    await loadBackendSnapshots(targetOrderId, 0);
  }

  async function handleOpenVoiceCapture(): Promise<{
    capture: ActiveCaptureUiState | null;
    error?: string;
  }> {
    if (!activeOrder) return { capture: null, error: 'No active delivery order selected.' };
    setVoiceSubmitResult(null);
    setIsPlaying(false);

    const pos = routePosition ?? {
      lat: activeOrder.pickupCoords.lat,
      lng: activeOrder.pickupCoords.lng,
      bearingDeg: 88.4,
    };

    const res = await fetch('/api/voice/capture/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partnerId: activePartnerId,
        orderId: activeOrder.id,
        lat: pos.lat,
        lng: pos.lng,
        accuracyM,
        bearingDeg: pos.bearingDeg,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      const errMsg = `Capture blocked (${res.status}): ${data.error}`;
      setVoiceSubmitResult({
        status: 'REJECTED',
        confirmationText: '',
        error: errMsg,
      });
      return { capture: null, error: data.error ?? errMsg };
    }
    setActiveCapture(data.capture);
    return { capture: data.capture };
  }

  async function commitVoiceContribution(input: {
    capture: ActiveCaptureUiState;
    rawTranscript: string;
    sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API';
  }): Promise<{
    ok: boolean;
    contributionId?: string | null;
    status?: string;
    confirmationText?: string;
    clarificationPrompt?: string | null;
    error?: string;
  }> {
    if (!activeOrder) {
      return { ok: false, error: 'No active delivery selected.' };
    }
    const pos = routePosition ?? {
      lat: activeOrder.pickupCoords.lat,
      lng: activeOrder.pickupCoords.lng,
    };

    const res = await fetch('/api/voice/contribute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        captureId: input.capture.captureId,
        partnerId: activePartnerId,
        orderId: activeOrder.id,
        sourceType: input.sourceType,
        rawTranscript: input.rawTranscript,
        languageHint: activeSession?.preferred_language ?? 'en',
        currentLat: pos.lat,
        currentLng: pos.lng,
        currentAccuracyM: accuracyM,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      setActiveCapture(null);
      const errMsg = data.error ?? `HTTP ${res.status}`;
      setVoiceSubmitResult({
        status: 'REJECTED',
        confirmationText: '',
        error: errMsg,
      });
      return { ok: false, error: errMsg };
    }

    setVoiceTrace({
      at: new Date().toISOString(),
      rawTranscript: input.rawTranscript,
      sourceType: input.sourceType,
      status: data.status,
      nluProvider: data.interpretation?.nluProvider,
      fallbackUsed: data.interpretation?.fallbackUsed,
      fallbackReason: data.interpretation?.fallbackReason,
      observations: data.interpretation?.observations,
      driftCheck: data.driftCheck,
      persistedIds: {
        contributionId: data.contributionId,
        landmarkId: data.landmarkId,
        instructionIds: data.instructionIds,
        destinationObservationIds: data.destinationObservationIds,
      },
      confirmationText: data.confirmationText,
      clarificationPrompt: data.clarificationPrompt,
    });

    setVoiceSubmitResult({
      status: data.status,
      confirmationText: data.confirmationText,
      clarificationPrompt: data.clarificationPrompt,
    });

    if (data.status !== 'NEEDS_CLARIFICATION') {
      setActiveCapture(null);
    }

    await loadBackendSnapshots(activeOrder.id, simProgressM);

    if (data.status !== 'NEEDS_CLARIFICATION') {
      setRecentPersistedKnowledge({
        contributionId: data.contributionId ?? null,
        landmarkId: data.landmarkId ?? null,
        instructionIds: data.instructionIds ?? [],
        destinationObservationIds: data.destinationObservationIds ?? [],
        orderId: activeOrder.id,
        summary: data.confirmationText,
        at: Date.now(),
      });
    }

    return {
      ok: true,
      contributionId: data.contributionId ?? null,
      status: data.status,
      confirmationText: data.confirmationText,
      clarificationPrompt: data.clarificationPrompt,
    };
  }

  async function undoLastVoiceContribution(input?: {
    contributionId?: string | null;
  }): Promise<{ ok: boolean; undone?: boolean; message: string }> {
    const res = await fetch('/api/voice/contribute/undo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partnerId: activePartnerId,
        contributionId: input?.contributionId ?? null,
        orderId: activeOrder?.id ?? null,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, message: data.error ?? 'Could not undo last contribution.' };
    }
    if (data.undone) {
      setRecentPersistedKnowledge(null);
      setVoiceSubmitResult(null);
      await loadBackendSnapshots(activeOrder?.id, simProgressM);
    }
    return {
      ok: true,
      undone: Boolean(data.undone),
      message: data.message ?? 'Undid last saved contribution.',
    };
  }

  async function handleRepeatInstruction() {
    if (voiceAssistant.pendingDialog) {
      await voiceAssistant.submitManualOrWisprText('repeat', 'WISPR_FLOW_DICTATION');
      return;
    }
    if (!activeOrder) return;

    const currentLang = activeSession?.preferred_language ?? 'en';
    const textToSpeak = describeCurrentNavigationInstruction({
      orderStatus: activeOrder.status,
      navState: lastTick?.navState ?? null,
      safetyState: activeSession?.safety_state ?? 'MOVING',
      lang: currentLang,
      upcomingTurn: routePosition?.upcomingTurn ?? null,
      roadName: routePosition?.roadName,
      remainingRouteM: routePosition?.remainingRouteM,
      observedEntranceDesc: mapRiderCtx.observedEntrance?.description,
    });
    if (!textToSpeak) return;

    playbackRef.current?.unlockAudio();
    setAudioUnlocked(true);
    playbackRef.current?.interruptNonEssential('Repeat current navigation instruction');

    await dispatchAudioCue(
      [
        {
          cueKey: `repeat:${Date.now()}`,
          orderId: activeOrder.id,
          priority: 90,
          category: 'IMMINENT_TURN',
          source: 'BASELINE_ROUTING',
          provenance: ['BASELINE_ROUTING'],
          language: currentLang,
          spokenText: textToSpeak,
          triggerStartM: 0,
          expiresAtProgressM: (activeOrder.route?.totalLengthM ?? 9999) + 100,
          ttlMs: 12000,
        },
      ],
      activeOrder.id,
      simProgressRef.current,
      contextEpochRef.current
    );
  }

  async function handleStartDeliveryAndMove(
    orderId: string
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await handleTriggerLifecycle(orderId, 'STOP_ACTIVATED');
    if (!res.ok) return res;
    await handleSetSafetyState('MOVING');
    setIsPlaying(true);
    return { ok: true };
  }

  async function handleControlGps(
    action: 'START' | 'PAUSE' | 'RESUME' | 'SLOW_DOWN' | 'SPEED_UP'
  ): Promise<{ ok: boolean; message: string }> {
    const speeds: SimulatorSpeed[] = [0.5, 1, 2, 4];

    if (action === 'SLOW_DOWN') {
      const idx = speeds.indexOf(speed);
      if (idx <= 0) return { ok: true, message: 'Already at minimum speed of 0.5x.' };
      const next = speeds[idx - 1];
      setSpeed(next);
      return { ok: true, message: `Speed reduced to ${next}x.` };
    }

    if (action === 'SPEED_UP') {
      const idx = speeds.indexOf(speed);
      if (idx < 0 || idx >= speeds.length - 1) {
        return { ok: true, message: 'Already at maximum speed of 4x.' };
      }
      const next = speeds[idx + 1];
      setSpeed(next);
      return { ok: true, message: `Speed increased to ${next}x.` };
    }

    if (action === 'PAUSE') {
      setIsPlaying(false);
      await handleSetSafetyState(
        activeSession?.safety_state === 'SAFELY_PARKED' ? 'SAFELY_PARKED' : 'STOPPED_IN_TRAFFIC'
      );
      return { ok: true, message: 'Navigation paused.' };
    }

    if (!activeOrder || !['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)) {
      return { ok: false, message: 'Start a delivery stop first before moving.' };
    }
    playbackRef.current?.unlockAudio();
    setAudioUnlocked(true);
    await handleSetSafetyState('MOVING');
    setIsPlaying(true);
    await sendSerializedNavigationTick(simProgressRef.current, {
      parkedConfirmed: false,
      speedKmh: Math.round(10 * speed * 3.6),
      interactionReason: action === 'RESUME' ? 'RESUME' : 'START',
    });
    return {
      ok: true,
      message: action === 'START' ? 'Starting movement.' : 'Resuming navigation.',
    };
  }

  const handleNavigateWebsite = useCallback(
    (target: WebNavigationTarget, label: string, heardText: string) => {
      setWebNavFeedback({ target, label, heardText, at: Date.now() });
      if (typeof window === 'undefined') return;
      const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const behavior: ScrollBehavior = prefersReduced ? 'auto' : 'smooth';

      if (target === 'TOP') {
        window.scrollTo({ top: 0, behavior });
        return;
      }

      const idMap: Record<Exclude<WebNavigationTarget, 'TOP'>, string> = {
        VOICE: 'voice-waypoint',
        MAP: 'map-waypoint',
        LANDMARKS: 'landmarks-waypoint',
        CONTROLS: 'controls-waypoint',
      };
      const el = document.getElementById(idMap[target]);
      el?.scrollIntoView({ behavior, block: 'center' });
    },
    []
  );

  useEffect(() => {
    if (!webNavFeedback) return;
    const t = window.setTimeout(() => setWebNavFeedback(null), 5000);
    return () => window.clearTimeout(t);
  }, [webNavFeedback]);

  const voiceAssistant = useVoiceAssistant({
    playbackController: playbackRef.current!,
    partnerId: activePartnerId,
    partnerLang: activeSession?.preferred_language ?? 'en',
    safetyState: activeSession?.safety_state ?? 'MOVING',
    isGpsPlaying: isPlaying,
    activeOrder,
    routePosition,
    lastTick,
    latestSpoken,
    landmarks: mapRiderCtx.landmarks,
    observedEntrance: mapRiderCtx.observedEntrance,
    pinToEntranceDisplacementM: mapRiderCtx.pinToEntranceDisplacementM,
    contextEpoch: activeSession?.context_epoch ?? contextEpochRef.current,
    onUnlockAudio: () => {
      playbackRef.current?.unlockAudio();
      setAudioUnlocked(true);
    },
    onStartDeliveryAndMove: handleStartDeliveryAndMove,
    onTriggerLifecycle: handleTriggerLifecycle,
    onControlGps: handleControlGps,
    onChangePartnerLanguage: handleChangeLanguage,
    onBeginParkingStop: async () => {
      setIsPlaying(false);
      await handleSetSafetyState('STOPPED_IN_TRAFFIC');
    },
    onConfirmParkedState: () => {
      // Explicit rider confirmation ("I'm parked" / "I've safely parked") pauses simulated GPS immediately
      setIsPlaying(false);
      return handleSetSafetyState('SAFELY_PARKED');
    },
    onEnterTrafficStop: () => {
      setIsPlaying(false);
      return handleSetSafetyState('STOPPED_IN_TRAFFIC');
    },
    onOpenVoiceCapture: handleOpenVoiceCapture,
    onCommitVoiceContribution: commitVoiceContribution,
    onUndoLastContribution: undoLastVoiceContribution,
    onCancelVoiceCapture: () => setActiveCapture(null),
    onNavigateWebsite: handleNavigateWebsite,
  });

  async function handleValidateMemory(
    targetType: 'LANDMARK' | 'ROUTE_INSTRUCTION' | 'DESTINATION_OBSERVATION',
    targetId: string,
    verdict: 'CONFIRM' | 'CONFLICT'
  ) {
    const res = await fetch('/api/memory/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetType,
        targetId,
        validatorPartnerId: activePartnerId,
        verdict,
        notes: `${verdict} from ${activePartnerId}`,
      }),
    });
    if (res.ok) {
      await loadBackendSnapshots(activeOrder?.id, simProgressM);
    }
  }

  function resetLocalReplaySessionState(progressM: number, clearPersistedBanner: boolean) {
    setIsPlaying(false);
    setOffRouteEnabled(false);
    voiceAssistant.clearTrafficMode();
    voiceAssistant.cancelPendingInteractions(false);
    setSpokenHistory([]);
    setLatestSpoken(null);
    setVoiceTrace(null);
    setVoiceSubmitResult(null);
    if (clearPersistedBanner) {
      setRecentPersistedKnowledge(null);
    }
    simProgressRef.current = progressM;
    setSimProgressM(progressM);
  }

  async function handleRestartDelivery() {
    if (!activeOrder) return;
    setReplayLoading('restart');
    setResetMessage(null);
    setIsPlaying(false);
    setOffRouteEnabled(false);
    cancelContextAndResetLocalAudio('Restart Delivery executed');
    try {
      const res = await fetch('/api/demo/restart-delivery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: activeOrder.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        setResetMessage(`Restart blocked (${res.status}): ${data.error}`);
        return;
      }
      resetLocalReplaySessionState(0, false);
      contextEpochRef.current = data.contextEpoch;
      await loadBackendSnapshots(activeOrder.id, 0);
      setResetMessage(
        `Delivery restarted (${data.previousStatus} → ASSIGNED). Shared knowledge preserved.`
      );
    } finally {
      setReplayLoading(null);
    }
  }

  async function handleReplayFinalApproach() {
    if (!activeOrder) return;
    playbackRef.current?.unlockAudio();
    setAudioUnlocked(true);
    setReplayLoading('approach');
    setResetMessage(null);
    setIsPlaying(false);
    setOffRouteEnabled(false);
    cancelContextAndResetLocalAudio('Replay Final Approach executed');
    try {
      const res = await fetch('/api/demo/replay-final-approach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: activeOrder.id, metersBeforeDestination: 100 }),
      });
      const data = await res.json();
      if (!res.ok) {
        setResetMessage(`Replay blocked (${res.status}): ${data.error}`);
        return;
      }
      resetLocalReplaySessionState(data.progressM, false);
      contextEpochRef.current = data.contextEpoch;
      await loadBackendSnapshots(activeOrder.id, data.progressM);
      setResetMessage(
        `Final approach ready (${Math.round(data.remainingRouteM)}m before entrance). Shared knowledge preserved.`
      );
      await sendSerializedNavigationTick(data.progressM, {
        parkedConfirmed: false,
        speedKmh: 20,
        orderOverride: data.order,
      });
    } finally {
      setReplayLoading(null);
    }
  }

  async function handleDemoReset() {
    setResetLoading(true);
    setResetMessage(null);
    setIsPlaying(false);
    setOffRouteEnabled(false);
    cancelContextAndResetLocalAudio('Demo Reset executed');
    try {
      const res = await fetch('/api/demo/reset', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setResetMessage(`Reset blocked (${res.status}): ${data.error}`);
      } else {
        resetLocalReplaySessionState(0, true);
        setSelectedOrderId('33333333-3333-4333-8333-333333330001');
        setResetMessage(`Demo baseline restored at ${data.resetAt} (0 shared memories).`);
        await loadBackendSnapshots('33333333-3333-4333-8333-333333330001', 0);
      }
    } finally {
      setResetLoading(false);
    }
  }

  trafficEnvStateRef.current = voiceAssistant.trafficTelemetry.state;

  const canRepeatGuidance = Boolean(latestSpoken || routePosition?.upcomingTurn);

  const assistantSubmitWisprRef = useRef<
    (text: string, sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API') => Promise<void>
  >(async () => {});
  const assistantClearTrafficFlagRef = useRef<() => void>(() => {});

  const handleClearWebNavFeedback = useCallback(() => {
    setWebNavFeedback(null);
  }, []);

  const handleUnlockAudio = useCallback(() => {
    playbackRef.current?.unlockAudio();
    setAudioUnlocked(true);
  }, []);

  const handleSubmitWisprCommand = useCallback(async (text: string) => {
    await assistantSubmitWisprRef.current(text, 'WISPR_FLOW_DICTATION');
  }, []);

  const handleOpenLandmarkVoiceCapture = useCallback(async () => {
    await assistantSubmitWisprRef.current('remember this landmark', 'WISPR_FLOW_DICTATION');
  }, []);

  const assistantUiProps: RiderVoiceAssistantUiProps = useMemo(
    () => ({
      enabled: voiceAssistant.enabled,
      ambientMonitorActive: voiceAssistant.ambientMonitorActive,
      status: voiceAssistant.status,
      statusLabel: voiceAssistant.statusLabel,
      statusDetail: voiceAssistant.statusDetail,
      lastHeard: voiceAssistant.lastHeard,
      interimHeard: voiceAssistant.interimHeard,
      lastReply: voiceAssistant.lastReply,
      pendingDialog: voiceAssistant.pendingDialog,
      simulatedCall: voiceAssistant.simulatedCall,
      trafficTelemetry: voiceAssistant.trafficTelemetry,
      trafficDiagnosticsStore: voiceAssistant.trafficDiagnosticsStore,
      voiceDiagnosticsStore: voiceAssistant.voiceDiagnosticsStore,
      onSetTrafficSensitivity: voiceAssistant.setTrafficSensitivity,
      onRunTrafficFileTest: voiceAssistant.runTrafficFileTest,
      onClearTrafficMode: voiceAssistant.clearTrafficMode,
      onToggleAmbientMonitor: voiceAssistant.toggleAmbientMonitor,
      onToggleListening: voiceAssistant.toggleAssistantListening,
      onStopSpeaking: voiceAssistant.stopSpeaking,
      onRecoverVoiceSession: voiceAssistant.recoverVoiceSession,
      lastSavedContribution: voiceAssistant.lastSavedContribution,
      onUndoLastContribution: () => voiceAssistant.undoLastContribution(true),
      onSubmitTextCommand: handleSubmitWisprCommand,
      onRespondConfirmation: voiceAssistant.respondToConfirmation,
      onStartCustomerCall: voiceAssistant.startCallDirect,
      onEndCustomerCall: voiceAssistant.endSimulatedCall,
    }),
    [
      voiceAssistant.enabled,
      voiceAssistant.ambientMonitorActive,
      voiceAssistant.status,
      voiceAssistant.statusLabel,
      voiceAssistant.statusDetail,
      voiceAssistant.lastHeard,
      voiceAssistant.interimHeard,
      voiceAssistant.lastReply,
      voiceAssistant.pendingDialog,
      voiceAssistant.simulatedCall,
      voiceAssistant.trafficTelemetry,
      voiceAssistant.trafficDiagnosticsStore,
      voiceAssistant.voiceDiagnosticsStore,
      voiceAssistant.setTrafficSensitivity,
      voiceAssistant.runTrafficFileTest,
      voiceAssistant.clearTrafficMode,
      voiceAssistant.toggleAmbientMonitor,
      voiceAssistant.toggleAssistantListening,
      voiceAssistant.stopSpeaking,
      voiceAssistant.recoverVoiceSession,
      voiceAssistant.lastSavedContribution,
      voiceAssistant.undoLastContribution,
      handleSubmitWisprCommand,
      voiceAssistant.respondToConfirmation,
      voiceAssistant.startCallDirect,
      voiceAssistant.endSimulatedCall,
    ]
  );

  assistantSubmitWisprRef.current = voiceAssistant.submitManualOrWisprText;
  assistantClearTrafficFlagRef.current = voiceAssistant.clearTrafficGpsPauseFlag;

  const cockpitMapContext = useMemo(
    () => ({
      network,
      pickup: mapRiderCtx.pickup,
      customerPin: mapRiderCtx.customerPin,
      observedEntrance: mapRiderCtx.observedEntrance,
      pinToEntranceDisplacementM: mapRiderCtx.pinToEntranceDisplacementM,
      landmarks: mapRiderCtx.landmarks,
      maneuverMarkers: mapRiderCtx.maneuverMarkers,
    }),
    [network, mapRiderCtx]
  );

  const actionsRef = useRef({
    handleRepeatInstruction,
    handleControlGps,
    handleStartDeliveryAndMove,
    handleNavigateWebsite,
    handleChangeLanguage,
    handleTriggerLifecycle,
    handleValidateMemory,
    handleSelectScenario,
    handleSetSafetyState,
    handleRestartDelivery,
    handleReplayFinalApproach,
    handleDemoReset,
    loadBackendSnapshots,
    sendSerializedNavigationTick,
  });
  actionsRef.current = {
    handleRepeatInstruction,
    handleControlGps,
    handleStartDeliveryAndMove,
    handleNavigateWebsite,
    handleChangeLanguage,
    handleTriggerLifecycle,
    handleValidateMemory,
    handleSelectScenario,
    handleSetSafetyState,
    handleRestartDelivery,
    handleReplayFinalApproach,
    handleDemoReset,
    loadBackendSnapshots,
    sendSerializedNavigationTick,
  };

  const stateSnapshotRef = useRef({
    activeOrder,
    isPlaying,
    activeSession,
    latestSpoken,
    offRouteEnabled,
    simProgressM,
  });
  stateSnapshotRef.current = {
    activeOrder,
    isPlaying,
    activeSession,
    latestSpoken,
    offRouteEnabled,
    simProgressM,
  };

  const stableCallbacks = useMemo(
    () => ({
      repeatInstruction: () => actionsRef.current.handleRepeatInstruction(),
      startOrResumeVoice: async () => {
        const ord = stateSnapshotRef.current.activeOrder;
        if (!ord) return;
        if (ord.status === 'STOP_ACTIVATED' || ord.status === 'DESTINATION_ARRIVED') {
          await actionsRef.current.handleControlGps('RESUME');
        } else {
          await actionsRef.current.handleStartDeliveryAndMove(ord.id);
        }
      },
      pauseMovementVoice: async () => {
        await actionsRef.current.handleControlGps('PAUSE');
      },
      jumpToMapMarker: () => {
        actionsRef.current.handleNavigateWebsite('MAP', 'Navigation Map', 'Show saved marker on map');
      },
      changeLanguage: (lang: SupportedVoiceLanguage) => actionsRef.current.handleChangeLanguage(lang),
      selectActiveOrder: (ordId: string) => {
        setIsPlaying(false);
        tickSeqRef.current += 1;
        playbackRef.current?.cancelAll('Selected queued order');
        setActiveCapture(null);
        setLastTick(null);
        setLatestSpoken(null);
        setSelectedOrderId(ordId);
        setRecentPersistedKnowledge(null);
        simProgressRef.current = 0;
        setSimProgressM(0);
        void actionsRef.current.loadBackendSnapshots(ordId, 0);
      },
      triggerLifecycle: (orderId: string, eventType: string) =>
        actionsRef.current.handleTriggerLifecycle(orderId, eventType),
      validateMemory: (
        targetType: 'LANDMARK' | 'ROUTE_INSTRUCTION' | 'DESTINATION_OBSERVATION',
        targetId: string,
        verdict: 'CONFIRM' | 'CONFLICT'
      ) => actionsRef.current.handleValidateMemory(targetType, targetId, verdict),
      selectScenario: (scenario: 'A' | 'B' | 'C') => actionsRef.current.handleSelectScenario(scenario),
      toggleCockpitPlayPause: () => {
        const s = stateSnapshotRef.current;
        if (!s.activeOrder) return;
        if (!s.isPlaying) {
          playbackRef.current?.unlockAudio();
          setAudioUnlocked(true);
          if (
            s.activeOrder.status === 'STOP_ACTIVATED' ||
            s.activeOrder.status === 'DESTINATION_ARRIVED'
          ) {
            void actionsRef.current.handleControlGps('RESUME');
          } else {
            void actionsRef.current.handleStartDeliveryAndMove(s.activeOrder.id);
          }
        } else {
          void actionsRef.current.handleControlGps('PAUSE');
        }
      },
      toggleControlsPlayPause: () => {
        const s = stateSnapshotRef.current;
        if (!s.isPlaying) {
          assistantClearTrafficFlagRef.current();
          playbackRef.current?.unlockAudio();
          setAudioUnlocked(true);
          if (
            s.activeOrder &&
            !['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(s.activeOrder.status)
          ) {
            void actionsRef.current.handleStartDeliveryAndMove(s.activeOrder.id);
          } else {
            void actionsRef.current.handleControlGps('RESUME');
          }
        } else {
          assistantClearTrafficFlagRef.current();
          setIsPlaying(false);
        }
      },
      previewProgress: (m: number) => {
        simProgressRef.current = m;
        setSimProgressM(m);
      },
      seekProgress: (m: number) => {
        const s = stateSnapshotRef.current;
        if (!s.activeOrder?.route) return;
        const clamped = Math.max(0, Math.min(s.activeOrder.route.totalLengthM, m));
        playbackRef.current?.unlockAudio();
        setAudioUnlocked(true);
        tickSeqRef.current += 1;
        playbackRef.current?.cancelAll('Explicit GPS seek');
        playbackRef.current?.queue.invalidateForSeek(s.activeOrder.id, clamped);
        if (s.latestSpoken) {
          setLatestSpoken(null);
        }
        simProgressRef.current = clamped;
        setSimProgressM(clamped);

        if (seekDebounceTimerRef.current) {
          clearTimeout(seekDebounceTimerRef.current);
        }
        seekDebounceTimerRef.current = setTimeout(() => {
          seekDebounceTimerRef.current = null;
          const latest = stateSnapshotRef.current;
          void actionsRef.current.sendSerializedNavigationTick(clamped, {
            isSeek: true,
            interactionReason: 'SEEK',
            parkedConfirmed: latest.activeSession?.safety_state === 'SAFELY_PARKED',
            speedKmh:
              latest.isPlaying && latest.activeSession?.safety_state === 'MOVING'
                ? Math.round(10 * speedRef.current * 3.6)
                : 0,
          });
        }, 120);
      },
      stepProgress: (deltaM: number) => {
        const s = stateSnapshotRef.current;
        if (!s.activeOrder?.route) return;
        const nextM = Math.max(
          0,
          Math.min(s.activeOrder.route.totalLengthM, simProgressRef.current + deltaM)
        );
        playbackRef.current?.unlockAudio();
        setAudioUnlocked(true);
        tickSeqRef.current += 1;
        playbackRef.current?.cancelAll('Explicit GPS step seek');
        playbackRef.current?.queue.invalidateForSeek(s.activeOrder.id, nextM);
        if (s.latestSpoken) {
          setLatestSpoken(null);
        }
        simProgressRef.current = nextM;
        setSimProgressM(nextM);

        if (seekDebounceTimerRef.current) {
          clearTimeout(seekDebounceTimerRef.current);
        }
        seekDebounceTimerRef.current = setTimeout(() => {
          seekDebounceTimerRef.current = null;
          const latest = stateSnapshotRef.current;
          void actionsRef.current.sendSerializedNavigationTick(nextM, {
            isSeek: true,
            interactionReason: 'SEEK',
            parkedConfirmed: latest.activeSession?.safety_state === 'SAFELY_PARKED',
            speedKmh:
              latest.isPlaying && latest.activeSession?.safety_state === 'MOVING'
                ? Math.round(10 * speedRef.current * 3.6)
                : 0,
          });
        }, 120);
      },
      setControlsSafetyState: async (st: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED') => {
        if (st === 'SAFELY_PARKED' || st === 'MOVING') {
          assistantClearTrafficFlagRef.current();
        }
        await actionsRef.current.handleSetSafetyState(st);
      },
      setAccuracyMode: (acc: number, jitter: boolean) => {
        setAccuracyM(acc);
        setJitterEnabled(jitter);
      },
      triggerLargeJump: () => {
        const s = stateSnapshotRef.current;
        if (!s.activeOrder?.route) return;
        setIsPlaying(false);
        const jumpM = computeLargeJumpProgressM(s.activeOrder.route, s.simProgressM, 110);
        tickSeqRef.current += 1;
        playbackRef.current?.cancelAll('Large GPS jump seek');
        playbackRef.current?.queue.invalidateForSeek(s.activeOrder.id, jumpM);
        simProgressRef.current = jumpM;
        setSimProgressM(jumpM);
        void actionsRef.current.sendSerializedNavigationTick(jumpM, {
          isSeek: true,
          interactionReason: 'SEEK',
          parkedConfirmed: s.activeSession?.safety_state === 'SAFELY_PARKED',
          speedKmh: Math.round(10 * speedRef.current * 3.6),
        });
      },
      toggleOffRoute: () => {
        const s = stateSnapshotRef.current;
        const next = !s.offRouteEnabled;
        setOffRouteEnabled(next);
        void actionsRef.current.sendSerializedNavigationTick(s.simProgressM, {
          offRouteOverride: next,
          parkedConfirmed: s.activeSession?.safety_state === 'SAFELY_PARKED',
          speedKmh: s.activeSession?.safety_state === 'MOVING' ? 22 : 0,
        });
      },
      toggleOfflineMap: () => setForceOfflineGeoJson((v) => !v),
      restartDelivery: () => actionsRef.current.handleRestartDelivery(),
      replayFinalApproach: () => actionsRef.current.handleReplayFinalApproach(),
      demoReset: () => actionsRef.current.handleDemoReset(),
    }),
    []
  );

  return (
    <div id="top-waypoint" className="relative min-h-screen overflow-x-clip bg-dv-bg text-dv-text">
      {/* Minimal Borderless Brand Emblem on Hero Map */}
      <div className="pointer-events-none absolute left-5 top-3.5 z-20 flex items-center gap-2 sm:left-8 sm:top-4 lg:left-14 xl:left-20">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3C8.686 3 6 5.686 6 9c0 4.35 6 11 6 11s6-6.65 6-11c0-3.314-2.686-6-6-6Z"
            fill="#2563EB"
          />
          <circle cx="12" cy="9" r="2.3" fill="#FFFFFF" />
          <path
            d="M18.8 6.4a6.2 6.2 0 0 1 0 5.2"
            stroke="#0D9488"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </svg>
        <span className="text-sm font-extrabold tracking-tight text-dv-text">DeliveryVoice</span>
      </div>

      {/* Preserved Phone-Lens Hero */}
      <DeliveryPhoneLensMap />

      {/* Continuous Scroll-Driven Cartographic Map World */}
      <main id="interactive-demo" className="w-full">
        <ScrollMapCanvas
          waypoints={ROUTE_WAYPOINTS}
          activeVoiceTarget={webNavFeedback?.target ?? null}
        >
          <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-12 px-4 pb-20 pt-4 sm:gap-16 sm:px-8 sm:pt-6 lg:gap-20 lg:px-14">
            {loadError && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50/95 px-5 py-3.5 text-xs text-rose-900">
                <span>{loadError}</span>
                <button
                  type="button"
                  onClick={() => void loadBackendSnapshots()}
                  className="rounded-xl bg-rose-700 px-4 py-1.5 font-semibold text-white hover:bg-rose-800"
                >
                  Retry
                </button>
              </div>
            )}

            {/* Waypoint 1 (Left lane): Voice Interaction & Real-State Causal Chain */}
            <div className="w-full lg:ml-[2%] lg:w-[70%]">
              <VoiceMapWaypoint
                assistant={assistantUiProps}
                activeOrder={activeOrder}
                safetyState={activeSession?.safety_state ?? 'MOVING'}
                isGpsPlaying={isPlaying}
                canRepeat={canRepeatGuidance}
                activeCapture={activeCapture}
                voiceTrace={voiceTrace}
                recentPersistedKnowledge={recentPersistedKnowledge}
                latestSpoken={latestSpoken}
                webNavFeedback={webNavFeedback}
                highlighted={webNavFeedback?.target === 'VOICE'}
                onRepeatInstruction={stableCallbacks.repeatInstruction}
                onStartOrResume={stableCallbacks.startOrResumeVoice}
                onPauseMovement={stableCallbacks.pauseMovementVoice}
                onJumpToMapMarker={stableCallbacks.jumpToMapMarker}
              />
            </div>

            {/* Waypoint 2 (Right lane dominant): Operational MapLibre Navigation Cockpit */}
            <div
              id="map-waypoint"
              className={`w-full rounded-[28px] transition-all duration-300 lg:ml-auto lg:mr-[2%] lg:w-[88%] ${
                webNavFeedback?.target === 'MAP' ? 'ring-2 ring-dv-primary/55' : ''
              }`}
            >
              <RiderModeCockpit
                activePartnerId={activePartnerId}
                partnerName={activeSession?.display_name ?? activePartnerId}
                partnerLang={activeSession?.preferred_language ?? 'en'}
                safetyState={activeSession?.safety_state ?? 'MOVING'}
                activeOrder={activeOrder}
                partnerOrders={partnerOrders}
                routePosition={routePosition}
                lastTick={lastTick}
                mapContext={cockpitMapContext}
                mapStyleUrl={initialHealth.capabilities.mapTiles.styleUrl}
                forceOfflineGeoJson={forceOfflineGeoJson}
                onMapEngineStatus={setMapEngineStatus}
                audioUnlocked={audioUnlocked}
                onUnlockAudio={handleUnlockAudio}
                latestSpoken={latestSpoken}
                initialLoading={initialLoading}
                recentPersistedKnowledge={recentPersistedKnowledge}
                isGpsPlaying={isPlaying}
                speed={speed}
                progressM={simProgressM}
                totalLengthM={activeOrder?.route?.totalLengthM ?? 0}
                replayLoading={replayLoading}
                resetLoading={resetLoading}
                resetMessage={resetMessage}
                onTogglePlayPause={stableCallbacks.toggleCockpitPlayPause}
                onChangeSpeed={setSpeed}
                onPreviewProgress={stableCallbacks.previewProgress}
                onSeekProgress={stableCallbacks.seekProgress}
                onStepProgress={stableCallbacks.stepProgress}
                onSetSafetyState={stableCallbacks.setControlsSafetyState}
                onSelectScenario={stableCallbacks.selectScenario}
                onRestartDelivery={stableCallbacks.restartDelivery}
                onReplayFinalApproach={stableCallbacks.replayFinalApproach}
                assistant={assistantUiProps}
                onChangePartnerLanguage={stableCallbacks.changeLanguage}
                onSelectActiveOrder={stableCallbacks.selectActiveOrder}
                onTriggerLifecycle={stableCallbacks.triggerLifecycle}
                onOpenVoiceCapture={handleOpenLandmarkVoiceCapture}
                onRepeatInstruction={stableCallbacks.repeatInstruction}
                onQuickValidateMemory={stableCallbacks.validateMemory}
              />
            </div>

            {/* Waypoint 3 (Left lane): Shared Geographical Knowledge & Landmarks */}
            <div className="w-full lg:ml-[2%] lg:w-[82%]">
              <SharedLandmarksWaypoint
                activePartnerId={activePartnerId}
                activeOrder={activeOrder}
                inspectData={inspectData}
                addressEvidence={addressEvidence}
                voiceTrace={voiceTrace}
                spokenHistory={spokenHistory}
                recentPersistedKnowledge={recentPersistedKnowledge}
                highlighted={webNavFeedback?.target === 'LANDMARKS'}
                onValidateMemory={stableCallbacks.validateMemory}
              />
            </div>

            {/* Waypoint 4 (Right lane): Advanced Technical Diagnostics & Demo Reset */}
            <div className="w-full lg:ml-auto lg:mr-[2%] lg:w-[74%]">
              <DeliveryControlsWaypoint
                capabilities={initialHealth.capabilities}
                mapEngineStatus={mapEngineStatus}
                activeOrder={activeOrder}
                accuracyM={accuracyM}
                jitterEnabled={jitterEnabled}
                offRouteEnabled={offRouteEnabled}
                forceOfflineGeoJson={forceOfflineGeoJson}
                lastTick={lastTick}
                resetLoading={resetLoading}
                replayLoading={replayLoading}
                resetMessage={resetMessage}
                highlighted={webNavFeedback?.target === 'CONTROLS'}
                onSetAccuracyMode={stableCallbacks.setAccuracyMode}
                onTriggerLargeJump={stableCallbacks.triggerLargeJump}
                onToggleOffRoute={stableCallbacks.toggleOffRoute}
                onToggleOfflineMap={stableCallbacks.toggleOfflineMap}
                onDemoReset={stableCallbacks.demoReset}
              />
            </div>

            {/* Quiet Map Attribution Line on Canvas */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 text-[11px] text-dv-text-secondary">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-dv-primary" aria-hidden="true" />
                <span className="font-bold text-dv-text">DeliveryVoice</span>
                <span>· © OpenStreetMap contributors</span>
              </div>
              <Link href="/diagnostics" className="font-semibold text-dv-primary hover:underline">
                System Diagnostics
              </Link>
            </div>
          </div>
        </ScrollMapCanvas>
      </main>

      {/* Persistent Map-Integrated Voice Companion */}
      <PersistentVoiceCompanion
        assistant={assistantUiProps}
        webNavFeedback={webNavFeedback}
        onClearNavFeedback={handleClearWebNavFeedback}
      />
    </div>
  );
}
