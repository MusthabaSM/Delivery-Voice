'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Map, Smartphone, Settings, Wrench } from 'lucide-react';
import DeliveryJourney from '@/components/landing/DeliveryJourneyUniversal';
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
import type {
  OrchestratedCue,
  OrchestrationTickResult,
} from '@/lib/voice/orchestrator/decision-engine';
import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';
import {
  RiderModeCockpit,
  type ActiveCaptureUiState,
} from '@/components/rider/RiderModeCockpit';
import {
  DemoControlCentre,
  type VoiceTraceData,
} from '@/components/demo/DemoControlCentre';
import type {
  MapEligibleLandmark,
  MapManeuverMarker,
  MapNetworkData,
} from '@/components/map/IndiranagarMap';
import type { MemoryInspectData } from '@/components/inspector/SharedMemoryInspector';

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

type ViewLayoutMode = 'split' | 'rider' | 'demo';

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

  const [layoutMode, setLayoutMode] = useState<ViewLayoutMode>('split');
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState('33333333-3333-4333-8333-333333330001');

  // Simulator controls
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<SimulatorSpeed>(1);
  const [simProgressM, setSimProgressM] = useState(0);
  const simProgressRef = useRef(0);
  useEffect(() => {
    simProgressRef.current = simProgressM;
  }, [simProgressM]);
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
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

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

  // Synchronize context keys & epoch cleanly
  useEffect(() => {
    activeContextKeyRef.current = `${activePartnerId}:${activeOrder?.id ?? ''}`;
    if (activeSession?.context_epoch) {
      contextEpochRef.current = activeSession.context_epoch;
    }
  }, [activePartnerId, activeOrder?.id, activeSession?.context_epoch]);

  const routePosition = useMemo(() => {
    if (!activeOrder?.route) return null;
    return interpolatePositionAtProgress(activeOrder.route, simProgressM);
  }, [activeOrder?.route, simProgressM]);

  const loadBackendSnapshots = useCallback(async (orderIdOverride?: string, progressOverride?: number) => {
    const targetOrderId = orderIdOverride ?? selectedOrderId;
    const targetProgress = progressOverride ?? simProgressM;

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
          contextEpochRef.current = sess.context_epoch;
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
  }, [selectedOrderId, simProgressM]);

  useEffect(() => {
    void loadBackendSnapshots();
    // Initial hydration only; subsequent refreshes are event-driven
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dispatchAudioCue = useCallback(
    async (cues: OrchestratedCue[], orderId: string, progressM: number, epoch: number) => {
      const ctrl = playbackRef.current!;
      const startCtx = activeContextKeyRef.current;
      ctrl.queue.setContext(orderId, progressM);
      ctrl.queue.enqueue(cues);

      await ctrl.queue.drain({
        onLifecycle: async (item) => {
          if (activeContextKeyRef.current !== startCtx) return;
          if (item.lifecycle === 'QUEUED' || item.lifecycle === 'PLAYING' || item.lifecycle === 'EXPIRED') {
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
              progressM,
              at: new Date().toISOString(),
            };
            if (item.lifecycle === 'PLAYING') {
              setLatestSpoken(tempEntry);
            }
            await fetch('/api/voice/orchestrate/ack', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                orderId: item.cue.orderId,
                cueKey: item.cue.cueKey,
                outcome: item.lifecycle,
                progressM,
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
            onResolved: (meta) => {
              resolvedProvider = meta.ttsProvider;
              fallbackUsed = meta.fallbackUsed;
              fallbackReason = meta.fallbackReason;
              resolvedReason = meta.reason;
            },
          });

          const resolvedOutcome: SpokenLogEntry['outcome'] = playRes.outcome;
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
            progressM,
            at: new Date().toISOString(),
          };
          if (activeContextKeyRef.current === startCtx) {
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
                resolvedOutcome === 'CANCELLED'
                  ? resolvedOutcome
                  : 'FAILED',
              progressM,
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

  // Single-flight serialized telemetry dispatcher with stale-request & server-epoch protection
  const sendSerializedNavigationTick = useCallback(
    async (
      progressOverride: number,
      opts?: {
        parkedConfirmed?: boolean;
        speedKmh?: number;
        offRouteOverride?: boolean;
        orderOverride?: OrderRecord | null;
      }
    ) => {
      const targetOrder = opts?.orderOverride ?? activeOrder;
      if (!targetOrder?.route || inFlightTickRef.current) return;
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

        const res = await fetch('/api/voice/orchestrate/tick', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orderId: targetOrder.id,
            partnerId: targetOrder.partnerId,
            lat: gps.lat,
            lng: gps.lng,
            speedKmh: opts?.speedKmh ?? (activeSession?.safety_state === 'MOVING' ? 22 : 0),
            accuracyM,
            parkedConfirmed:
              opts?.parkedConfirmed ?? activeSession?.safety_state === 'SAFELY_PARKED',
            targetLang: activeSession?.preferred_language,
            expectedEpoch: reqEpoch,
          }),
        });

        // Drop stale out-of-order response after context switch/reset or newer sequence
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
          await dispatchAudioCue(
            data.tick.eligibleCues,
            data.tick.orderId,
            data.tick.routeProgressM,
            data.tick.contextEpoch
          );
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

    const timer = setInterval(() => {
      setSimProgressM((prev) => {
        const { nextProgressM, reachedDestination } = advanceSimulatedProgressM(
          prev,
          totalLen,
          0.75,
          speed,
          10
        );
        void sendSerializedNavigationTick(nextProgressM, {
          parkedConfirmed: false,
          speedKmh: 22,
        });
        if (reachedDestination) {
          setIsPlaying(false);
        }
        return nextProgressM;
      });
    }, 750);

    return () => clearInterval(timer);
  }, [isPlaying, activeOrder?.route, speed, sendSerializedNavigationTick]);

  function cancelContextAndResetLocalAudio(reason: string) {
    tickSeqRef.current += 1;
    playbackRef.current?.cancelAll(reason);
    setActiveCapture(null);
    setLastTick(null);
    setLatestSpoken(null);
  }

  async function handleSetSafetyState(state: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED') {
    if (state === 'SAFELY_PARKED') {
      // Clarification 4: explicit parking pauses movement AND awaits server confirmation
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
      await loadBackendSnapshots(activeOrder?.id, simProgressM);
    }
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

  async function handleTriggerLifecycle(orderId: string, eventType: string) {
    if (eventType === 'STOP_ACTIVATED') {
      playbackRef.current?.unlockAudio();
      setAudioUnlocked(true);
    }
    if (['DELIVERY_COMPLETED', 'DELIVERY_FAILED', 'ORDER_CANCELLED', 'STOP_ACTIVATED'].includes(eventType)) {
      cancelContextAndResetLocalAudio(`Lifecycle event ${eventType}`);
      setIsPlaying(false);
      setSimProgressM(0);
    }

    const res = await fetch('/api/deliveries/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, eventType }),
    });
    const freshOrd = await loadBackendSnapshots(orderId, 0);

    if (res.ok && freshOrd && (eventType === 'STOP_ACTIVATED' || eventType === 'DESTINATION_ARRIVED')) {
      const targetProgress = eventType === 'STOP_ACTIVATED' ? 0 : simProgressM;
      activeContextKeyRef.current = `${freshOrd.partnerId}:${freshOrd.id}`;
      void sendSerializedNavigationTick(targetProgress, {
        parkedConfirmed: activeSession?.safety_state === 'SAFELY_PARKED',
        speedKmh: activeSession?.safety_state === 'SAFELY_PARKED' ? 0 : 12,
        orderOverride: freshOrd,
      });
    }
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
    setSimProgressM(0);
    setLatestSpoken(null);
    setSpokenHistory([]);
    setVoiceSubmitResult(null);
    setVoiceTrace(null);
    await loadBackendSnapshots(targetOrderId, 0);
  }

  async function handleOpenVoiceCapture() {
    if (!activeOrder) return;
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
      setVoiceSubmitResult({
        status: 'REJECTED',
        confirmationText: '',
        error: `Capture blocked (${res.status}): ${data.error}`,
      });
      return;
    }
    setActiveCapture(data.capture);
  }

  async function handleSubmitVoiceTranscript(
    rawTranscript: string,
    sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API'
  ) {
    if (!activeCapture || !activeOrder) {
      setVoiceSubmitResult({
        status: 'REJECTED',
        confirmationText: '',
        error: 'Start a parked capture session first.',
      });
      return;
    }
    const pos = routePosition ?? {
      lat: activeOrder.pickupCoords.lat,
      lng: activeOrder.pickupCoords.lng,
    };

    const res = await fetch('/api/voice/contribute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        captureId: activeCapture.captureId,
        partnerId: activePartnerId,
        orderId: activeOrder.id,
        sourceType,
        rawTranscript,
        languageHint: activeSession?.preferred_language ?? 'en',
        currentLat: pos.lat,
        currentLng: pos.lng,
        currentAccuracyM: accuracyM,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      setActiveCapture(null);
      setVoiceSubmitResult({
        status: 'REJECTED',
        confirmationText: '',
        error: data.error ?? `HTTP ${res.status}`,
      });
      return;
    }

    setVoiceTrace({
      at: new Date().toISOString(),
      rawTranscript,
      sourceType,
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

    // Speak confirmation feedback through serialized controller
    const confirmCue: OrchestratedCue = {
      cueKey: `confirm:${Date.now()}`,
      orderId: activeOrder.id,
      priority: 80,
      category: 'STOP_ORIENTATION',
      source: 'RIDER_MEMORY',
      provenance: ['RIDER_MEMORY'],
      language: data.confirmationLanguage ?? activeSession?.preferred_language ?? 'en',
      spokenText: data.clarificationPrompt ?? data.confirmationText,
      triggerStartM: 0,
      expiresAtProgressM: 9999,
      ttlMs: 12000,
    };
    await dispatchAudioCue(
      [confirmCue],
      activeOrder.id,
      simProgressM,
      contextEpochRef.current
    );
  }

  async function handleRepeatInstruction() {
    if (!latestSpoken || !activeOrder || activeSession?.safety_state !== 'SAFELY_PARKED') return;
    await dispatchAudioCue(
      [
        {
          cueKey: `repeat:${Date.now()}`,
          orderId: activeOrder.id,
          priority: 90,
          category: 'STOP_ORIENTATION',
          source: latestSpoken.source as 'BASELINE_ROUTING' | 'RIDER_MEMORY' | 'FUSED',
          provenance: [latestSpoken.source as 'BASELINE_ROUTING' | 'RIDER_MEMORY' | 'FUSED'],
          language: activeSession.preferred_language ?? latestSpoken.language,
          spokenText: latestSpoken.spokenText,
          triggerStartM: 0,
          expiresAtProgressM: 9999,
          ttlMs: 12000,
        },
      ],
      activeOrder.id,
      simProgressM,
      contextEpochRef.current
    );
  }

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
        setSpokenHistory([]);
        setLatestSpoken(null);
        setVoiceTrace(null);
        setVoiceSubmitResult(null);
        setSimProgressM(0);
        setSelectedOrderId('33333333-3333-4333-8333-333333330001');
        setResetMessage(`Demo baseline restored at ${data.resetAt} (0 shared memories).`);
        await loadBackendSnapshots('33333333-3333-4333-8333-333333330001', 0);
      }
    } finally {
      setResetLoading(false);
    }
  }

  return (
    <div className="min-h-screen overflow-x-hidden bg-dv-bg text-dv-text">
      {/* Minimal Application Bar */}
      <header className="sticky top-0 z-20 border-b border-dv-border bg-dv-surface/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 px-4 py-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-dv-primary text-[10px] font-extrabold text-white">
              DV
            </div>
            <div>
              <span className="block text-sm font-bold text-dv-text">DeliveryVoice</span>
              <p className="hidden text-[10px] text-dv-text-secondary sm:block">
                Voice-first shared geographical memory
              </p>
            </div>
            <span className="hidden rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 border border-amber-200 sm:inline-flex">
              Demo
            </span>
          </div>

          <div className="flex items-center gap-1">
            {/* View Mode Selector */}
            <div className="inline-flex rounded-lg border border-dv-border bg-slate-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setLayoutMode('rider')}
                className={`inline-flex min-h-[32px] items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition-colors ${
                  layoutMode === 'rider'
                    ? 'bg-dv-primary text-white'
                    : layoutMode === 'split'
                      ? 'bg-dv-primary text-white lg:bg-transparent lg:text-dv-text-secondary lg:hover:bg-white'
                      : 'text-dv-text-secondary hover:bg-white'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" /> Rider
              </button>
              <button
                type="button"
                onClick={() => setLayoutMode('split')}
                className={`hidden min-h-[32px] items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition-colors lg:inline-flex ${
                  layoutMode === 'split' ? 'bg-dv-primary text-white' : 'text-dv-text-secondary hover:bg-white'
                }`}
              >
                <Map className="h-3.5 w-3.5" /> Split
              </button>
              <button
                type="button"
                onClick={() => setLayoutMode('demo')}
                className={`inline-flex min-h-[32px] items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition-colors ${
                  layoutMode === 'demo' ? 'bg-dv-primary text-white' : 'text-dv-text-secondary hover:bg-white'
                }`}
              >
                <Settings className="h-3.5 w-3.5" /> Control
              </button>
            </div>

            <Link
              href="/diagnostics"
              title="System Diagnostics"
              aria-label="System Diagnostics"
              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-dv-border bg-dv-surface px-2.5 py-1 text-xs font-medium text-dv-text-secondary hover:bg-slate-50 transition-colors"
            >
              <Wrench className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Diagnostics</span>
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section — seamlessly integrated on page background */}
      <section className="mx-auto max-w-[1440px] px-3 pt-4 pb-1 sm:px-4 sm:pt-5 lg:px-5">
        <div className="mx-auto flex max-w-2xl flex-col items-center text-center gap-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-dv-text sm:text-3xl">
            Beyond coordinates. Navigate with knowledge.
          </h1>
          <p className="text-sm text-dv-text-secondary sm:text-base">
            Shared landmarks, local knowledge and voice guidance make every delivery easier.
          </p>
        </div>

        <DeliveryJourney className="mt-2" hint={null} />
      </section>

      {/* Main Interactive Workspace */}
      <main id="interactive-demo" className="mx-auto max-w-[1440px] px-2.5 pt-2 pb-4 sm:px-4 sm:pt-3 lg:px-5">
        {loadError && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900">
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void loadBackendSnapshots()}
              className="rounded-lg bg-rose-700 px-3 py-1.5 font-semibold text-white hover:bg-rose-800"
            >
              Retry
            </button>
          </div>
        )}
        <div
          className={
            layoutMode === 'split'
              ? 'grid gap-5 lg:grid-cols-12'
              : 'mx-auto max-w-4xl'
          }
        >
          {/* Rider Pane — 7 cols on desktop split (~60%) */}
          {(layoutMode === 'rider' || layoutMode === 'split') && (
            <section
              className={
                layoutMode === 'split'
                  ? 'min-w-0 lg:col-span-7'
                  : 'min-w-0 w-full'
              }
            >
              <RiderModeCockpit
                partnerId={activePartnerId}
                partnerName={activeSession?.display_name ?? activePartnerId}
                partnerLang={activeSession?.preferred_language ?? 'en'}
                safetyState={activeSession?.safety_state ?? 'MOVING'}
                activeOrder={activeOrder}
                partnerOrders={partnerOrders}
                routePosition={routePosition}
                lastTick={lastTick}
                mapContext={{
                  network,
                  pickup: mapRiderCtx.pickup,
                  customerPin: mapRiderCtx.customerPin,
                  observedEntrance: mapRiderCtx.observedEntrance,
                  pinToEntranceDisplacementM: mapRiderCtx.pinToEntranceDisplacementM,
                  landmarks: mapRiderCtx.landmarks,
                  maneuverMarkers: mapRiderCtx.maneuverMarkers,
                }}
                mapStyleUrl={initialHealth.capabilities.mapTiles.styleUrl}
                forceOfflineGeoJson={forceOfflineGeoJson}
                onMapEngineStatus={setMapEngineStatus}
                audioUnlocked={audioUnlocked}
                onUnlockAudio={() => {
                  playbackRef.current?.unlockAudio();
                  setAudioUnlocked(true);
                }}
                latestSpoken={latestSpoken}
                initialLoading={initialLoading}
                activeCapture={activeCapture}
                voiceSubmitResult={voiceSubmitResult}
                onChangePartnerLanguage={handleChangeLanguage}
                onSelectActiveOrder={(ordId) => {
                  setIsPlaying(false);
                  cancelContextAndResetLocalAudio('Selected queued order');
                  setSelectedOrderId(ordId);
                  setSimProgressM(0);
                  void loadBackendSnapshots(ordId, 0);
                }}
                onTriggerLifecycle={handleTriggerLifecycle}
                onOpenVoiceCapture={handleOpenVoiceCapture}
                onSubmitVoiceTranscript={handleSubmitVoiceTranscript}
                onCancelVoiceCapture={() => setActiveCapture(null)}
                onRepeatInstruction={handleRepeatInstruction}
                onQuickValidateMemory={(t, id, v) => handleValidateMemory(t, id, v)}
              />
            </section>
          )}

          {/* Demo Control Pane — 5 cols on desktop split (~40%) */}
          {(layoutMode === 'demo' || layoutMode === 'split') && (
            <section
              className={
                layoutMode === 'split'
                  ? 'hidden min-w-0 lg:col-span-5 lg:block'
                  : 'min-w-0 w-full'
              }
            >
              <DemoControlCentre
                capabilities={initialHealth.capabilities}
                mapEngineStatus={mapEngineStatus}
                activePartnerId={activePartnerId}
                activeOrder={activeOrder}
                safetyState={activeSession?.safety_state ?? 'MOVING'}
                isPlaying={isPlaying}
                speed={speed}
                progressM={simProgressM}
                totalLengthM={activeOrder?.route?.totalLengthM ?? 0}
                accuracyM={accuracyM}
                jitterEnabled={jitterEnabled}
                offRouteEnabled={offRouteEnabled}
                forceOfflineGeoJson={forceOfflineGeoJson}
                lastTick={lastTick}
                addressEvidence={addressEvidence}
                voiceTrace={voiceTrace}
                spokenHistory={spokenHistory}
                inspectData={inspectData}
                resetLoading={resetLoading}
                resetMessage={resetMessage}
                onSelectScenario={handleSelectScenario}
                onTogglePlayPause={() => {
                  if (!isPlaying) {
                    playbackRef.current?.unlockAudio();
                    setAudioUnlocked(true);
                    void handleSetSafetyState('MOVING');
                    setIsPlaying(true);
                  } else {
                    // Clarification 4: pausing simulation does NOT auto-set SAFELY_PARKED!
                    setIsPlaying(false);
                  }
                }}
                onChangeSpeed={setSpeed}
                onScrubProgress={(m) => {
                  // Clarification 7: scrubbing updates coordinates without invalidating completed DB cues
                  setIsPlaying(false);
                  if (latestSpoken && m + 15 < latestSpoken.progressM) {
                    setLatestSpoken(null);
                  }
                  simProgressRef.current = m;
                  setSimProgressM(m);
                  void sendSerializedNavigationTick(m, {
                    parkedConfirmed: activeSession?.safety_state === 'SAFELY_PARKED',
                    speedKmh: activeSession?.safety_state === 'MOVING' ? 20 : 0,
                  });
                }}
                onStepProgress={(deltaM) => {
                  if (!activeOrder?.route) return;
                  setIsPlaying(false);
                  const nextM = Math.max(
                    0,
                    Math.min(activeOrder.route.totalLengthM, simProgressRef.current + deltaM)
                  );
                  if (latestSpoken && nextM + 15 < latestSpoken.progressM) {
                    setLatestSpoken(null);
                  }
                  simProgressRef.current = nextM;
                  setSimProgressM(nextM);
                  void sendSerializedNavigationTick(nextM, {
                    parkedConfirmed: activeSession?.safety_state === 'SAFELY_PARKED',
                    speedKmh: activeSession?.safety_state === 'MOVING' ? 20 : 0,
                  });
                }}
                onSetSafetyState={handleSetSafetyState}
                onSetAccuracyMode={(acc, jitter) => {
                  setAccuracyM(acc);
                  setJitterEnabled(jitter);
                }}
                onTriggerLargeJump={() => {
                  if (!activeOrder?.route) return;
                  setIsPlaying(false);
                  const jumpM = computeLargeJumpProgressM(activeOrder.route, simProgressM, 110);
                  setSimProgressM(jumpM);
                  void sendSerializedNavigationTick(jumpM, {
                    parkedConfirmed: activeSession?.safety_state === 'SAFELY_PARKED',
                    speedKmh: 25,
                  });
                }}
                onToggleOffRoute={() => {
                  const next = !offRouteEnabled;
                  setOffRouteEnabled(next);
                  void sendSerializedNavigationTick(simProgressM, {
                    offRouteOverride: next,
                    parkedConfirmed: activeSession?.safety_state === 'SAFELY_PARKED',
                    speedKmh: activeSession?.safety_state === 'MOVING' ? 22 : 0,
                  });
                }}
                onToggleOfflineMap={() => setForceOfflineGeoJson((v) => !v)}
                onValidateMemory={(t, id, v) => handleValidateMemory(t, id, v)}
                onDemoReset={handleDemoReset}
              />
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
