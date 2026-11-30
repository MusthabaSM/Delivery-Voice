'use client';

import { memo, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Mic,
  MicOff,
  Navigation,
  Pause,
  Phone,
  PhoneOff,
  Play,
  RotateCcw,
  ShieldCheck,
  StepBack,
  StepForward,
  Volume2,
  X,
} from 'lucide-react';
import type { OrderRecord, OrderStatus } from '@/lib/delivery/lifecycle';
import type { InterpolatedRoutePosition, SimulatorSpeed } from '@/lib/sim/gps-simulator';
import type { SpokenLogEntry } from '@/lib/voice/audio-controller';
import type { OrchestrationTickResult } from '@/lib/voice/orchestrator/decision-engine';
import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';
import type { TrafficSensitivityLevel } from '@/lib/voice/traffic-noise-engine';
import type { VoiceDiagnosticsStore } from '@/lib/voice/recovery-watchdog';
import type {
  EnvironmentalDiagnosticsStore,
  EnvironmentalTrafficTelemetry,
  LastSavedContributionInfo,
  PendingAssistantDialog,
  SimulatedCustomerCallState,
  VoiceAssistantStatus,
} from '@/lib/voice/use-voice-assistant';
import {
  formatVisualDetailTags,
  type ObservedEntranceVisualDetails,
} from '@/components/map/geojson-helpers';
import {
  IndiranagarMap,
  type MapEligibleLandmark,
  type MapManeuverMarker,
  type MapNetworkData,
} from '@/components/map/IndiranagarMap';

export interface ActiveCaptureUiState {
  captureId: string;
  matchedSegmentId: string | null;
  routeProgressM: number;
  captureAccuracyM: number;
  poorGpsAccuracyWarning: boolean;
  expiresAt: string;
}

export interface RecentPersistedKnowledge {
  contributionId: string | null;
  landmarkId: string | null;
  instructionIds: string[];
  destinationObservationIds: string[];
  orderId: string;
  summary: string;
  at: number;
}

export interface RiderVoiceAssistantUiProps {
  enabled: boolean;
  status: VoiceAssistantStatus;
  statusLabel: string;
  statusDetail: string | null;
  lastHeard: string | null;
  interimHeard: string;
  lastReply: string | null;
  pendingDialog: PendingAssistantDialog;
  simulatedCall: SimulatedCustomerCallState | null;
  ambientMonitorActive?: boolean;
  trafficTelemetry?: EnvironmentalTrafficTelemetry;
  trafficDiagnosticsStore?: EnvironmentalDiagnosticsStore;
  voiceDiagnosticsStore?: VoiceDiagnosticsStore;
  onSetTrafficSensitivity?: (level: TrafficSensitivityLevel) => void;
  onRunTrafficFileTest?: (file: File) => Promise<void>;
  onClearTrafficMode?: () => Promise<void>;
  onToggleAmbientMonitor?: () => void;
  onToggleListening: () => void;
  onStopSpeaking?: () => boolean | void;
  onRecoverVoiceSession?: () => void;
  lastSavedContribution?: LastSavedContributionInfo | null;
  onUndoLastContribution?: () => Promise<unknown> | void;
  onSubmitTextCommand: (text: string) => Promise<void>;
  onRespondConfirmation: (action: 'CONFIRM' | 'REJECT' | 'CANCEL') => Promise<void>;
  onStartCustomerCall: () => Promise<void>;
  onEndCustomerCall: () => Promise<void> | void;
}

interface RiderMapContext {
  network: MapNetworkData | null;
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
}

const SCENARIO_PILLS = [
  { key: 'A' as const, partnerId: 'partner-a', shortTitle: 'Rider A · Teach' },
  { key: 'B' as const, partnerId: 'partner-b', shortTitle: 'Rider B · Reuse (HI)' },
  { key: 'C' as const, partnerId: 'partner-c', shortTitle: 'Rider C · Selective' },
] as const;

function humanStatus(status: OrderStatus): string {
  const map: Record<string, string> = {
    ASSIGNED: 'Assigned',
    PICKUP_STARTED: 'Heading to Pickup',
    PICKUP_ARRIVED: 'At Pickup',
    ITEM_COLLECTED: 'Collected',
    STOP_ACTIVATED: 'En Route',
    DESTINATION_ARRIVED: 'At Destination',
    DELIVERY_COMPLETED: 'Completed',
    DELIVERY_FAILED: 'Failed',
    ORDER_CANCELLED: 'Cancelled',
  };
  return map[status] ?? status;
}

function humanSafety(s: string): { label: string; cls: string } {
  if (s === 'SAFELY_PARKED')
    return { label: 'Parked Safely', cls: 'bg-teal-50 text-dv-teal border-teal-200' };
  if (s === 'STOPPED_IN_TRAFFIC')
    return { label: 'Traffic Stop', cls: 'bg-amber-50 text-amber-800 border-amber-200' };
  return { label: 'In Motion', cls: 'bg-blue-50 text-dv-primary border-blue-200' };
}

function nextLifecycleAction(status: OrderStatus): {
  eventType: string;
  label: string;
} | null {
  switch (status) {
    case 'ASSIGNED':
      return { eventType: 'STOP_ACTIVATED', label: 'Start Delivery' };
    case 'PICKUP_STARTED':
      return { eventType: 'PICKUP_ARRIVED', label: 'Arrived at Pickup' };
    case 'PICKUP_ARRIVED':
      return { eventType: 'ITEM_COLLECTED', label: 'Collect Item' };
    case 'ITEM_COLLECTED':
      return { eventType: 'STOP_ACTIVATED', label: 'Start Delivery' };
    case 'STOP_ACTIVATED':
      return { eventType: 'DESTINATION_ARRIVED', label: 'Arrived at Destination' };
    case 'DESTINATION_ARRIVED':
      return { eventType: 'DELIVERY_COMPLETED', label: 'Complete Delivery' };
    default:
      return null;
  }
}

const LIFECYCLE_CHECKPOINTS = [
  { key: 'ASSIGNED', label: 'Assigned' },
  { key: 'PICKUP', label: 'Collected' },
  { key: 'EN_ROUTE', label: 'En Route' },
  { key: 'ARRIVED', label: 'Arrived' },
  { key: 'COMPLETED', label: 'Completed' },
] as const;

function lifecycleCheckpointIndex(status: OrderStatus): number {
  switch (status) {
    case 'ASSIGNED':
    case 'PICKUP_STARTED':
    case 'PICKUP_ARRIVED':
      return 0;
    case 'ITEM_COLLECTED':
      return 1;
    case 'STOP_ACTIVATED':
      return 2;
    case 'DESTINATION_ARRIVED':
      return 3;
    case 'DELIVERY_COMPLETED':
      return 4;
    default:
      return 0;
  }
}

export const RiderModeCockpit = memo(function RiderModeCockpit({
  activePartnerId,
  partnerName,
  partnerLang,
  safetyState,
  activeOrder,
  partnerOrders,
  routePosition,
  lastTick,
  mapContext,
  mapStyleUrl,
  forceOfflineGeoJson,
  onMapEngineStatus,
  audioUnlocked,
  onUnlockAudio,
  latestSpoken,
  initialLoading = false,
  isGpsPlaying = false,
  speed = 1,
  progressM = 0,
  totalLengthM = 0,
  replayLoading = null,
  resetLoading = false,
  resetMessage = null,
  recentPersistedKnowledge = null,
  assistant,
  onTogglePlayPause,
  onChangeSpeed,
  onPreviewProgress,
  onSeekProgress,
  onStepProgress,
  onSetSafetyState,
  onSelectScenario,
  onRestartDelivery,
  onReplayFinalApproach,
  onChangePartnerLanguage,
  onSelectActiveOrder,
  onTriggerLifecycle,
  onOpenVoiceCapture,
  onRepeatInstruction,
  onQuickValidateMemory,
}: {
  activePartnerId?: string;
  partnerName: string;
  partnerLang: SupportedVoiceLanguage;
  safetyState: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
  activeOrder: OrderRecord | null;
  partnerOrders: OrderRecord[];
  routePosition: InterpolatedRoutePosition | null;
  lastTick: OrchestrationTickResult | null;
  mapContext: RiderMapContext;
  mapStyleUrl: string;
  forceOfflineGeoJson: boolean;
  onMapEngineStatus: (s: 'online-tiles' | 'offline-geojson' | 'webgl-unavailable') => void;
  audioUnlocked: boolean;
  onUnlockAudio: () => void;
  latestSpoken: SpokenLogEntry | null;
  initialLoading?: boolean;
  isGpsPlaying?: boolean;
  speed?: SimulatorSpeed;
  progressM?: number;
  totalLengthM?: number;
  replayLoading?: 'restart' | 'approach' | null;
  resetLoading?: boolean;
  resetMessage?: string | null;
  recentPersistedKnowledge?: RecentPersistedKnowledge | null;
  assistant: RiderVoiceAssistantUiProps;
  onTogglePlayPause?: () => void;
  onChangeSpeed?: (s: SimulatorSpeed) => void;
  onPreviewProgress?: (m: number) => void;
  onSeekProgress?: (m: number) => void;
  onStepProgress?: (deltaM: number) => void;
  onSetSafetyState?: (state: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED') => Promise<void>;
  onSelectScenario?: (scenario: 'A' | 'B' | 'C') => Promise<void>;
  onRestartDelivery?: () => Promise<void>;
  onReplayFinalApproach?: () => Promise<void>;
  onChangePartnerLanguage: (lang: SupportedVoiceLanguage) => Promise<void>;
  onSelectActiveOrder: (orderId: string) => void;
  onTriggerLifecycle: (orderId: string, eventType: string) => Promise<unknown>;
  onOpenVoiceCapture: () => Promise<unknown>;
  onRepeatInstruction: () => Promise<void>;
  onQuickValidateMemory: (
    targetType: 'LANDMARK' | 'DESTINATION_OBSERVATION',
    targetId: string,
    verdict: 'CONFIRM' | 'CONFLICT'
  ) => Promise<void>;
}) {
  const [queueOpen, setQueueOpen] = useState(false);
  const [loadingScenario, setLoadingScenario] = useState<'A' | 'B' | 'C' | null>(null);
  const [draggingProgressM, setDraggingProgressM] = useState<number | null>(null);

  const isParked = safetyState === 'SAFELY_PARKED';
  const orderActiveForCapture = Boolean(
    activeOrder && ['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)
  );
  const canMoveGps = orderActiveForCapture;
  const canContribute = Boolean(isParked && orderActiveForCapture);

  const upcomingTurn = routePosition?.upcomingTurn ?? null;
  const isNavigating = orderActiveForCapture;
  const isOffRoute = lastTick?.navState === 'OFF_ROUTE';

  const maneuverText =
    activeOrder?.status === 'DESTINATION_ARRIVED'
      ? 'Arrived at destination'
      : isOffRoute
        ? 'Off active route — return to highlighted corridor'
        : upcomingTurn
          ? `${upcomingTurn.actionType === 'TURN_RIGHT' ? 'Turn right' : upcomingTurn.actionType === 'TURN_LEFT' ? 'Turn left' : upcomingTurn.actionType === 'U_TURN' ? 'U-turn' : 'Continue'} onto ${upcomingTurn.toRoadName}`
          : routePosition?.completed && isNavigating
            ? 'Approaching destination'
            : isNavigating
              ? `Continue straight along ${routePosition?.roadName ?? 'active route'}`
              : 'Ready to start delivery';

  const ManeuverIcon = isOffRoute
    ? AlertTriangle
    : activeOrder?.status === 'DESTINATION_ARRIVED'
      ? Flag
      : upcomingTurn?.actionType === 'TURN_RIGHT'
        ? CornerUpRight
        : upcomingTurn?.actionType === 'TURN_LEFT'
          ? CornerUpLeft
          : upcomingTurn?.actionType === 'U_TURN'
            ? RotateCcw
            : ArrowUp;

  const totalRouteM = totalLengthM > 0 ? totalLengthM : (activeOrder?.route?.totalLengthM ?? 0);
  const clampedTotal = Math.max(totalRouteM, 1);
  const effectiveProgressM = draggingProgressM ?? routePosition?.progressM ?? progressM;
  const routePct =
    totalRouteM > 0
      ? Math.max(0, Math.min(100, Math.round((effectiveProgressM / totalRouteM) * 100)))
      : 0;

  const safetyBadge = humanSafety(safetyState);
  const nextAction = activeOrder ? nextLifecycleAction(activeOrder.status) : null;
  const canStartAssistant = assistant.status !== 'UNAVAILABLE';
  const waitingConfirm =
    assistant.pendingDialog?.kind === 'CONFIRM_CONTRIBUTION' ||
    assistant.pendingDialog?.kind === 'CONFIRM_COMPLETE_DELIVERY' ||
    assistant.pendingDialog?.kind === 'CONFIRM_PARKING' ||
    assistant.pendingDialog?.kind === 'AWAITING_COMMAND_CLARIFICATION';

  const riderLat = routePosition?.lat ?? activeOrder?.pickupCoords.lat ?? 12.972019;
  const riderLng = routePosition?.lng ?? activeOrder?.pickupCoords.lng ?? 77.641239;
  const riderBearingDeg = routePosition?.bearingDeg ?? 88.4;
  const remainingRouteM = routePosition?.remainingRouteM ?? Math.max(0, totalRouteM - effectiveProgressM);
  const isArrived = activeOrder?.status === 'DESTINATION_ARRIVED';
  const resolvedPartnerId = activePartnerId ?? activeOrder?.partnerId ?? 'partner-a';
  const demoBusy = resetLoading || replayLoading !== null;

  const mapNavigationState = useMemo(
    () => ({
      isNavigating,
      isPlaying: isGpsPlaying,
      isArrived,
      remainingRouteM,
      progressM: effectiveProgressM,
    }),
    [isNavigating, isGpsPlaying, isArrived, remainingRouteM, effectiveProgressM]
  );

  const mapRiderPosition = useMemo(
    () => ({
      lat: riderLat,
      lng: riderLng,
      bearingDeg: riderBearingDeg,
      offRoute: isOffRoute,
    }),
    [riderLat, riderLng, riderBearingDeg, isOffRoute]
  );

  const highlightedLandmarkId = recentPersistedKnowledge?.landmarkId ?? null;
  const highlightedEntrance = Boolean(recentPersistedKnowledge?.destinationObservationIds.length);

  async function handleScenarioClick(key: 'A' | 'B' | 'C') {
    if (!onSelectScenario) return;
    setLoadingScenario(key);
    try {
      await onSelectScenario(key);
    } finally {
      setLoadingScenario(null);
    }
  }

  function commitSliderSeek(rawValue: number) {
    setDraggingProgressM(null);
    onSeekProgress?.(rawValue);
  }

  return (
    <div className="w-full space-y-2">
      {/* Compact Top Operational Waypoint Bar: Scenario Switcher + Mic + Safety */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-route-anchor="true"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-blue-200 bg-white text-dv-primary shadow-xs"
            aria-hidden="true"
          >
            <Navigation className="h-3.5 w-3.5" />
          </span>

          {onSelectScenario ? (
            <div className="dv-tactile-groove inline-flex flex-wrap items-center gap-0.5 rounded-xl border border-slate-200/90 p-0.5">
              {SCENARIO_PILLS.map((sc) => {
                const active = resolvedPartnerId === sc.partnerId;
                return (
                  <button
                    key={sc.key}
                    type="button"
                    disabled={loadingScenario !== null || demoBusy}
                    onClick={() => void handleScenarioClick(sc.key)}
                    className={`h-7 rounded-lg px-2.5 text-[11px] transition ${
                      active
                        ? 'dv-tactile-cap-teal font-bold'
                        : 'font-semibold text-dv-text-secondary hover:bg-white/80 hover:text-dv-text'
                    }`}
                  >
                    {loadingScenario === sc.key ? 'Loading…' : sc.shortTitle}
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="rounded-lg bg-white/95 px-2.5 py-1 text-xs font-bold text-dv-text ring-1 ring-slate-200/80">
              {partnerName}
            </span>
          )}

          {activeOrder && (
            <span className="rounded-lg bg-white/90 px-2 py-1 font-mono text-[11px] font-medium text-dv-text-secondary ring-1 ring-slate-200/80">
              {activeOrder.externalOrderId}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {assistant.trafficTelemetry &&
            (assistant.trafficTelemetry.state === 'TRAFFIC_NOISE_MODE' ||
              assistant.trafficTelemetry.state === 'RECOVERING') && (
              <span className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-2.5 text-xs font-semibold text-amber-900">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                {assistant.trafficTelemetry.state === 'RECOVERING'
                  ? `Traffic Quieting (${assistant.trafficTelemetry.recoverySecondsRemaining}s)`
                  : 'Traffic Noise'}
              </span>
            )}

          <span
            className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-semibold ${safetyBadge.cls}`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {safetyBadge.label}
          </span>

          <button
            type="button"
            disabled={!canStartAssistant}
            onClick={assistant.onToggleListening}
            className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-all ${
              !canStartAssistant
                ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
                : assistant.enabled
                  ? 'dv-tactile-cap-teal border-teal-700/20'
                  : 'dv-tactile-cap border-slate-300/90 text-dv-text'
            }`}
          >
            {assistant.enabled ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5 text-dv-primary" />}
            {!canStartAssistant
              ? 'Mic Off'
              : assistant.enabled
                ? assistant.statusLabel
                : 'Voice Mic'}
          </button>
        </div>
      </div>

      {/* Outer Navigation Instrument Frame wrapping HUD + Compact Map + Integrated Controls */}
      <div className="dv-nav-card rounded-3xl border border-slate-200/90 p-2 sm:p-2.5">
        <div className="overflow-hidden rounded-[20px] border border-slate-200/90 bg-dv-surface divide-y divide-dv-border">
          {/* 1. Prominent Navigation Instrument Banner */}
          <div className="bg-slate-950 px-4 py-3 text-white sm:px-5 sm:py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <div
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl sm:h-12 sm:w-12 ${
                    isOffRoute ? 'bg-rose-600 text-white' : 'dv-tactile-cap-blue'
                  }`}
                >
                  <ManeuverIcon className="h-5 w-5 text-white sm:h-6 sm:w-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                    {activeOrder && (
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-slate-800 px-2 py-0.5 font-semibold text-white">
                        <span className="h-1.5 w-1.5 rounded-full bg-blue-400" />
                        {humanStatus(activeOrder.status)}
                      </span>
                    )}
                    {upcomingTurn ? (
                      <span className="font-semibold text-sky-300">
                        {upcomingTurn.distanceToManeuverM} m to turn
                      </span>
                    ) : null}
                    {routePosition && isNavigating ? (
                      <span className="font-mono text-slate-300">{Math.round(remainingRouteM)} m left</span>
                    ) : totalRouteM > 0 ? (
                      <span className="font-mono text-slate-400">{Math.round(totalRouteM)} m route</span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate text-base font-bold leading-snug text-white sm:text-lg lg:text-xl">
                    {maneuverText}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {!audioUnlocked ? (
                  <button
                    type="button"
                    onClick={onUnlockAudio}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-dv-teal px-3 text-xs font-semibold text-white transition-colors hover:bg-teal-700"
                  >
                    <Volume2 className="h-4 w-4" /> Enable Audio
                  </button>
                ) : (
                  <span className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-teal-500/30 bg-slate-900 px-3 text-xs font-semibold text-teal-300">
                    <Volume2 className="h-3.5 w-3.5" /> Audio On
                  </span>
                )}
              </div>
            </div>

            {totalRouteM > 0 && (
              <div className="mt-2.5 space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-dv-primary transition-[width] duration-200 ease-out"
                    style={{ width: `${routePct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
                  <span>{activeOrder?.pickupName ?? 'Pickup'}</span>
                  <span>
                    {Math.round(effectiveProgressM)}m / {Math.round(totalRouteM)}m ({routePct}%)
                  </span>
                  <span>Destination</span>
                </div>
              </div>
            )}

            {latestSpoken && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2 text-xs text-slate-100">
                <p className="min-w-0 flex-1 font-medium">{latestSpoken.spokenText}</p>
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <span className="rounded-full bg-slate-800 px-2 py-0.5 font-semibold text-teal-300">
                    {latestSpoken.source === 'FUSED'
                      ? 'Route + Shared'
                      : latestSpoken.source === 'RIDER_MEMORY'
                        ? 'Shared Knowledge'
                        : 'Route'}
                  </span>
                  {latestSpoken.outcome === 'BLOCKED_AUTOPLAY' && (
                    <button
                      type="button"
                      onClick={onUnlockAudio}
                      className="rounded-full bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-300 hover:bg-amber-500/30"
                    >
                      Tap to enable audio
                    </button>
                  )}
                </div>
              </div>
            )}

            {waitingConfirm && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-900 px-3 py-2 text-xs ring-1 ring-teal-500/40">
                <span className="font-medium text-teal-200">
                  {assistant.pendingDialog?.kind === 'CONFIRM_CONTRIBUTION'
                    ? assistant.pendingDialog.summaryPrompt
                    : assistant.pendingDialog?.kind === 'CONFIRM_PARKING'
                      ? 'Movement stopped. Are you safely parked?'
                      : assistant.pendingDialog?.kind === 'CONFIRM_COMPLETE_DELIVERY'
                        ? `Confirm completing ${assistant.pendingDialog.externalOrderId}?`
                        : ''}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void assistant.onRespondConfirmation('CONFIRM')}
                    className="rounded-full bg-dv-teal px-3.5 py-1 font-bold text-white hover:bg-teal-600"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => void assistant.onRespondConfirmation('CANCEL')}
                    className="rounded-full bg-slate-800 px-3 py-1 font-semibold text-slate-300 hover:bg-slate-700"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 2. Compact Interactive MapLibre Viewport */}
          <IndiranagarMap
            orderId={activeOrder?.id ?? null}
            styleUrl={mapStyleUrl}
            network={mapContext.network}
            route={activeOrder?.route ?? null}
            navigationState={mapNavigationState}
            riderPosition={mapRiderPosition}
            pickup={mapContext.pickup}
            customerPin={mapContext.customerPin}
            observedEntrance={mapContext.observedEntrance}
            landmarks={mapContext.landmarks}
            maneuverMarkers={mapContext.maneuverMarkers}
            highlightedLandmarkId={highlightedLandmarkId}
            highlightedEntrance={highlightedEntrance}
            framed={false}
            forceOfflineGeoJson={forceOfflineGeoJson}
            onMapEngineStatus={onMapEngineStatus}
          />

          {/* 3. Integrated Simulation, Destination & Replay Dock */}
          <div className="bg-dv-surface px-4 py-3.5 sm:px-5 space-y-3">
            {activeOrder ? (
              <>
                {/* Destination, Language & Safety Segmented Control */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-bold text-dv-text">{activeOrder.rawAddressText}</span>
                      {activeOrder.rawUnitText && (
                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-dv-text-secondary">
                          {activeOrder.rawUnitText}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-dv-text-secondary">
                      {partnerName} · Stop {activeOrder.externalOrderId}
                      {mapContext.pinToEntranceDisplacementM !== null
                        ? ` · Observed entrance ${mapContext.pinToEntranceDisplacementM}m from pin`
                        : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {/* Language Switcher */}
                    <div className="dv-tactile-groove inline-flex items-center gap-0.5 rounded-xl border border-slate-200/90 p-1">
                      {(['en', 'ta', 'hi'] as const).map((l) => (
                        <button
                          key={l}
                          type="button"
                          onClick={() => void onChangePartnerLanguage(l)}
                          className={`h-7 rounded-lg px-2 text-xs font-bold transition-all ${
                            partnerLang === l
                              ? 'dv-tactile-cap-blue'
                              : 'text-dv-text-secondary hover:text-dv-text'
                          }`}
                        >
                          {l === 'en' ? 'EN' : l === 'ta' ? 'TA' : 'HI'}
                        </button>
                      ))}
                    </div>

                    {/* Safety Segmented Control */}
                    {onSetSafetyState && (
                      <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/90 bg-slate-100/80 p-1">
                        {(
                          [
                            ['MOVING', 'Moving'],
                            ['STOPPED_IN_TRAFFIC', 'Traffic'],
                            ['SAFELY_PARKED', 'Parked'],
                          ] as const
                        ).map(([st, label]) => {
                          const active = safetyState === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              onClick={() => void onSetSafetyState(st)}
                              className={`h-7 rounded-lg px-2.5 text-xs font-semibold transition ${
                                active
                                  ? st === 'SAFELY_PARKED'
                                    ? 'dv-tactile-cap-teal'
                                    : st === 'STOPPED_IN_TRAFFIC'
                                      ? 'bg-amber-600 text-white shadow-xs'
                                      : 'dv-tactile-cap-blue'
                                  : 'text-dv-text-secondary hover:bg-white/80 hover:text-dv-text'
                              }`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* Integrated GPS Scrubbing, Play/Pause, +/-25m Seek & Speed Bar */}
                <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/80 bg-slate-50/85 px-3 py-2">
                  {onTogglePlayPause && (
                    <button
                      type="button"
                      onClick={onTogglePlayPause}
                      disabled={!activeOrder.route}
                      className={`inline-flex h-8 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition ${
                        isGpsPlaying
                          ? 'bg-amber-600 text-white shadow-xs hover:bg-amber-700'
                          : 'dv-tactile-cap-blue disabled:opacity-45'
                      }`}
                    >
                      {isGpsPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                      {isGpsPlaying ? 'Pause' : 'Play GPS'}
                    </button>
                  )}

                  {onStepProgress && (
                    <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-white p-0.5">
                      <button
                        type="button"
                        onClick={() => onStepProgress(-25)}
                        disabled={!canMoveGps}
                        aria-label="Step back 25 meters"
                        title="Seek back 25m"
                        className="inline-flex h-7 items-center gap-0.5 rounded-lg px-2 text-xs font-semibold text-dv-text hover:bg-slate-100 disabled:opacity-45"
                      >
                        <StepBack className="h-3 w-3" />
                        25m
                      </button>
                      <button
                        type="button"
                        onClick={() => onStepProgress(25)}
                        disabled={!canMoveGps}
                        aria-label="Step forward 25 meters"
                        title="Seek forward 25m"
                        className="inline-flex h-7 items-center gap-0.5 rounded-lg px-2 text-xs font-semibold text-dv-text hover:bg-slate-100 disabled:opacity-45"
                      >
                        25m
                        <StepForward className="h-3 w-3" />
                      </button>
                    </div>
                  )}

                  <div className="flex min-w-[160px] flex-1 items-center gap-2.5 px-1">
                    <input
                      type="range"
                      min={0}
                      max={clampedTotal}
                      step={5}
                      value={Math.min(effectiveProgressM, clampedTotal)}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setDraggingProgressM(val);
                        onPreviewProgress?.(val);
                      }}
                      onPointerUp={(e) => commitSliderSeek(Number(e.currentTarget.value))}
                      onMouseUp={(e) => commitSliderSeek(Number(e.currentTarget.value))}
                      onTouchEnd={(e) => commitSliderSeek(Number(e.currentTarget.value))}
                      onKeyUp={(e) => {
                        if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') {
                          commitSliderSeek(Number(e.currentTarget.value));
                        }
                      }}
                      disabled={!canMoveGps}
                      aria-label="GPS Route Progress Scrubber"
                      className="h-2 w-full cursor-pointer accent-dv-primary disabled:cursor-not-allowed disabled:opacity-45"
                    />
                    <span className="shrink-0 font-mono text-[11px] font-semibold text-dv-text-secondary">
                      {Math.round(effectiveProgressM)}m
                    </span>
                  </div>

                  {onChangeSpeed && (
                    <div className="inline-flex rounded-xl border border-slate-200/90 bg-white p-0.5">
                      {([0.5, 1, 2, 4] as SimulatorSpeed[]).map((spd) => (
                        <button
                          key={spd}
                          type="button"
                          onClick={() => onChangeSpeed(spd)}
                          className={`h-7 rounded-lg px-2 font-mono text-[11px] font-bold transition ${
                            speed === spd
                              ? 'dv-tactile-cap-blue'
                              : 'text-dv-text-secondary hover:text-dv-text'
                          }`}
                        >
                          {spd}×
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Observed Entrance & Visual Building Details Strip */}
                {mapContext.observedEntrance && (
                  <div className="flex items-start gap-2 rounded-xl border border-teal-200/80 bg-teal-50/70 px-3 py-2 text-xs text-dv-text">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-dv-teal" />
                    <div className="space-y-1 leading-relaxed">
                      <div>
                        <span className="font-semibold text-dv-teal">
                          {mapContext.observedEntrance.reliabilityLabel}:
                        </span>{' '}
                        {mapContext.observedEntrance.description}
                        {mapContext.observedEntrance.unitNotes.length > 0 && (
                          <span className="text-dv-text-secondary">
                            {' '}
                            · {mapContext.observedEntrance.unitNotes.join('; ')}
                          </span>
                        )}
                      </div>
                      {formatVisualDetailTags(mapContext.observedEntrance.visualDetails).length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {formatVisualDetailTags(mapContext.observedEntrance.visualDetails).map(
                            (tag) => (
                              <span
                                key={tag}
                                className="rounded-md border border-teal-200/90 bg-white/90 px-2 py-0.5 text-[10px] font-semibold text-teal-900"
                              >
                                {tag}
                              </span>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {assistant.simulatedCall?.active && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/80 px-3 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <Phone className="h-4 w-4 shrink-0 text-dv-primary" />
                      <span className="font-semibold text-dv-text">
                        Customer Relay · {assistant.simulatedCall.externalOrderId}
                      </span>
                      <span className="truncate text-dv-text-secondary">
                        ({assistant.simulatedCall.address})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void assistant.onEndCustomerCall()}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-700"
                    >
                      <PhoneOff className="h-3.5 w-3.5" /> End Call
                    </button>
                  </div>
                )}

                {/* Lifecycle Checkpoints */}
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {LIFECYCLE_CHECKPOINTS.map((cp, idx) => {
                    const currentIdx = lifecycleCheckpointIndex(activeOrder.status);
                    const done =
                      idx < currentIdx || (idx === 4 && activeOrder.status === 'DELIVERY_COMPLETED');
                    const current =
                      idx === currentIdx && activeOrder.status !== 'DELIVERY_COMPLETED';
                    return (
                      <div key={cp.key} className="flex min-w-fit flex-1 items-center gap-2">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold transition-colors ${
                              done
                                ? 'bg-dv-teal text-white'
                                : current
                                  ? 'bg-dv-primary text-white ring-2 ring-blue-100'
                                  : 'bg-slate-100 text-dv-text-secondary'
                            }`}
                          >
                            {done ? <Check className="h-3 w-3" /> : idx + 1}
                          </span>
                          <span
                            className={`whitespace-nowrap text-[11px] ${
                              done || current ? 'font-bold text-dv-text' : 'font-medium text-dv-text-secondary'
                            }`}
                          >
                            {cp.label}
                          </span>
                        </div>
                        {idx < LIFECYCLE_CHECKPOINTS.length - 1 && (
                          <span
                            className={`h-[2px] min-w-[12px] flex-1 rounded-full ${
                              idx < currentIdx ? 'bg-dv-teal' : 'bg-slate-200'
                            }`}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Primary Actions + Demo Replay Controls Right Inside Cockpit */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {nextAction ? (
                      <button
                        type="button"
                        onClick={() => void onTriggerLifecycle(activeOrder.id, nextAction.eventType)}
                        className="dv-tactile-cap-blue inline-flex h-9 items-center justify-center rounded-xl px-4 text-xs font-bold sm:text-sm"
                      >
                        {nextAction.label}
                      </button>
                    ) : (
                      <span className="inline-flex h-9 items-center rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-800">
                        Delivery Complete
                      </span>
                    )}

                    <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/90 bg-slate-50/80 p-1">
                      <button
                        type="button"
                        disabled={!canContribute}
                        title={isParked ? 'Mark landmark at current point' : 'Park safely to contribute'}
                        onClick={() => void onOpenVoiceCapture()}
                        className={`inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition-all ${
                          canContribute
                            ? 'dv-tactile-cap-teal'
                            : 'cursor-not-allowed text-slate-400'
                        }`}
                      >
                        <Mic className="h-3.5 w-3.5" />
                        Mark Landmark
                      </button>

                      <button
                        type="button"
                        disabled={!isParked || !activeOrder}
                        title={isParked ? 'Simulated parked customer relay call' : 'Park safely to call customer'}
                        onClick={() => void assistant.onStartCustomerCall()}
                        className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold transition-all ${
                          isParked && activeOrder
                            ? 'dv-tactile-cap border-slate-200/80 text-dv-text'
                            : 'cursor-not-allowed border-transparent text-slate-400'
                        }`}
                      >
                        <Phone className="h-3.5 w-3.5" />
                        Call
                      </button>

                      <button
                        type="button"
                        disabled={!isNavigating && !latestSpoken && !assistant.pendingDialog}
                        onClick={() => void onRepeatInstruction()}
                        aria-label="Repeat current instruction"
                        title="Repeat current instruction"
                        className="dv-tactile-cap inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200/80 text-dv-primary disabled:opacity-45"
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {onRestartDelivery && (
                      <button
                        type="button"
                        onClick={() => void onRestartDelivery()}
                        disabled={demoBusy}
                        title="Restart selected delivery while preserving shared knowledge"
                        className="dv-tactile-cap inline-flex h-9 items-center gap-1.5 rounded-xl border border-blue-200/90 bg-blue-50/70 px-3 text-xs font-semibold text-dv-primary hover:bg-blue-100/70 disabled:opacity-50"
                      >
                        <RotateCcw
                          className={`h-3.5 w-3.5 ${replayLoading === 'restart' ? 'animate-spin' : ''}`}
                        />
                        {replayLoading === 'restart' ? 'Restarting…' : 'Restart Delivery'}
                      </button>
                    )}

                    {onReplayFinalApproach && (
                      <button
                        type="button"
                        onClick={() => void onReplayFinalApproach()}
                        disabled={demoBusy}
                        title="Replay ~100m final approach with entrance guidance"
                        className="dv-tactile-cap inline-flex h-9 items-center gap-1.5 rounded-xl border border-teal-200/90 bg-teal-50/70 px-3 text-xs font-semibold text-dv-teal hover:bg-teal-100/70 disabled:opacity-50"
                      >
                        <Navigation
                          className={`h-3.5 w-3.5 ${replayLoading === 'approach' ? 'animate-pulse' : ''}`}
                        />
                        {replayLoading === 'approach' ? 'Loading ~100m…' : 'Replay ~100m'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setQueueOpen((q) => !q)}
                      className="dv-tactile-cap inline-flex h-9 items-center gap-1 rounded-xl border border-slate-200/90 px-3 text-xs font-semibold text-dv-text-secondary hover:text-dv-text"
                    >
                      Stops ({partnerOrders.length})
                      {queueOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                {resetMessage && (
                  <p className="rounded-lg border border-teal-200 bg-teal-50/90 px-3 py-1.5 text-xs font-medium text-dv-teal">
                    {resetMessage}
                  </p>
                )}

                {isParked && mapContext.landmarks[0] && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-dv-border pt-2.5 text-xs">
                    <span className="font-semibold text-dv-text-secondary">Verify nearby landmark:</span>
                    <button
                      type="button"
                      onClick={() =>
                        void onQuickValidateMemory('LANDMARK', mapContext.landmarks[0].landmarkId, 'CONFIRM')
                      }
                      className="dv-tactile-cap inline-flex h-7 items-center rounded-lg border border-emerald-200 px-2.5 font-semibold text-emerald-800"
                    >
                      Confirm {mapContext.landmarks[0].name}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void onQuickValidateMemory('LANDMARK', mapContext.landmarks[0].landmarkId, 'CONFLICT')
                      }
                      className="dv-tactile-cap inline-flex h-7 items-center gap-1 rounded-lg border border-rose-200 px-2.5 font-semibold text-rose-800"
                    >
                      <X className="h-3 w-3" /> Flag Issue
                    </button>
                  </div>
                )}

                {queueOpen && (
                  <div className="space-y-1.5 border-t border-dv-border pt-2.5">
                    {partnerOrders.map((ord) => (
                      <button
                        key={ord.id}
                        type="button"
                        onClick={() => onSelectActiveOrder(ord.id)}
                        className={`flex min-h-[40px] w-full items-center justify-between rounded-xl border px-3 py-1.5 text-left text-xs transition-colors ${
                          ord.id === activeOrder.id
                            ? 'border-dv-primary bg-blue-50/75'
                            : 'border-dv-border bg-dv-bg hover:bg-slate-100'
                        }`}
                      >
                        <span className="truncate font-semibold text-dv-text">
                          #{ord.queuePosition} {ord.externalOrderId} · {ord.rawAddressText}
                        </span>
                        <span className="ml-2 shrink-0 text-dv-text-secondary">
                          {humanStatus(ord.status)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="rounded-2xl border border-dashed border-dv-border bg-dv-bg p-6 text-center text-sm text-dv-text-secondary">
                {initialLoading
                  ? 'Loading active delivery stop…'
                  : 'No active delivery. Select a rider scenario above to begin.'}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
