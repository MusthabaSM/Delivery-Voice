'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Keyboard,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  RotateCcw,
  Send,
  ShieldCheck,
  Volume2,
  X,
} from 'lucide-react';
import type { OrderRecord, OrderStatus } from '@/lib/delivery/lifecycle';
import type { InterpolatedRoutePosition } from '@/lib/sim/gps-simulator';
import type { SpokenLogEntry } from '@/lib/voice/audio-controller';
import type { OrchestrationTickResult } from '@/lib/voice/orchestrator/decision-engine';
import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';
import type {
  PendingAssistantDialog,
  SimulatedCustomerCallState,
  VoiceAssistantStatus,
} from '@/lib/voice/use-voice-assistant';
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
  onToggleListening: () => void;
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
  } | null;
  pinToEntranceDisplacementM: number | null;
  landmarks: MapEligibleLandmark[];
  maneuverMarkers: MapManeuverMarker[];
}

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
    return { label: 'Parked Safely', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' };
  if (s === 'STOPPED_IN_TRAFFIC')
    return { label: 'In Traffic', cls: 'bg-amber-50 text-amber-800 border-amber-200' };
  return { label: 'Moving', cls: 'bg-rose-50 text-rose-800 border-rose-200' };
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

function assistantBadgeCls(status: VoiceAssistantStatus): string {
  switch (status) {
    case 'LISTENING':
      return 'bg-teal-50 text-dv-teal border-teal-200';
    case 'UNDERSTANDING':
      return 'bg-blue-50 text-dv-primary border-blue-200';
    case 'SPEAKING':
      return 'bg-blue-50 text-dv-primary border-blue-200';
    case 'WAITING_CONFIRMATION':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'UNAVAILABLE':
      return 'bg-slate-100 text-slate-600 border-slate-200';
    case 'PAUSED':
    default:
      return 'bg-slate-100 text-dv-text-secondary border-dv-border';
  }
}

export function RiderModeCockpit({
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
  activeCapture,
  voiceSubmitResult,
  assistant,
  onChangePartnerLanguage,
  onSelectActiveOrder,
  onTriggerLifecycle,
  onOpenVoiceCapture,
  onRepeatInstruction,
  onQuickValidateMemory,
}: {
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
  activeCapture: ActiveCaptureUiState | null;
  voiceSubmitResult: {
    status: string;
    confirmationText: string;
    clarificationPrompt?: string | null;
    error?: string | null;
  } | null;
  assistant: RiderVoiceAssistantUiProps;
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
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [manualInputOpen, setManualInputOpen] = useState(false);
  const [submittingText, setSubmittingText] = useState(false);

  const isParked = safetyState === 'SAFELY_PARKED';
  const orderActiveForCapture = Boolean(
    activeOrder && ['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)
  );
  const canContribute = Boolean(isParked && orderActiveForCapture);

  const awaitingObservation =
    assistant.pendingDialog?.kind === 'AWAITING_LANDMARK_NAME' ||
    assistant.pendingDialog?.kind === 'AWAITING_LANDMARK_DIRECTIONS' ||
    assistant.pendingDialog?.kind === 'AWAITING_ENTRANCE_DESCRIPTION' ||
    assistant.pendingDialog?.kind === 'AWAITING_CORRECTION_TARGET';
  const waitingConfirm =
    assistant.pendingDialog?.kind === 'CONFIRM_CONTRIBUTION' ||
    assistant.pendingDialog?.kind === 'CONFIRM_COMPLETE_DELIVERY' ||
    assistant.pendingDialog?.kind === 'CONFIRM_PARKING';

  useEffect(() => {
    if (awaitingObservation || activeCapture) {
      setManualInputOpen(true);
      setTimeout(() => inputRef.current?.focus(), 80);
    }
  }, [awaitingObservation, activeCapture]);

  async function handleManualSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = textInput.trim();
    if (!cleaned || submittingText) return;
    setSubmittingText(true);
    try {
      await assistant.onSubmitTextCommand(cleaned);
      setTextInput('');
    } finally {
      setSubmittingText(false);
    }
  }

  /* ── Glanceable Navigation State ── */
  const upcomingTurn = routePosition?.upcomingTurn ?? null;
  const isNavigating = Boolean(
    activeOrder && ['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)
  );
  const isOffRoute = lastTick?.navState === 'OFF_ROUTE';

  const maneuverText =
    activeOrder?.status === 'DESTINATION_ARRIVED'
      ? 'Arrived at destination'
      : isOffRoute
        ? 'Off active route — return to highlighted corridor'
        : upcomingTurn
          ? `${upcomingTurn.actionType === 'TURN_RIGHT' ? 'Turn right' : upcomingTurn.actionType === 'TURN_LEFT' ? 'Turn left' : upcomingTurn.actionType === 'U_TURN' ? 'U-turn' : 'Continue'} onto ${upcomingTurn.toRoadName}`
          : routePosition?.completed
            ? 'Approaching destination'
            : isNavigating
              ? `Continue on ${routePosition?.roadName ?? 'active route'}`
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

  const safetyBadge = humanSafety(safetyState);
  const nextAction = activeOrder ? nextLifecycleAction(activeOrder.status) : null;
  const canStartAssistant = assistant.status !== 'UNAVAILABLE';

  return (
    <div className="flex flex-col gap-4">
      {/* ═══ Top Navigation HUD — dark high-contrast instruction banner ═══ */}
      <div className="rounded-xl bg-slate-950 p-4 text-white sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-3.5">
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl sm:h-14 sm:w-14 ${
                isOffRoute ? 'bg-rose-600' : 'bg-dv-primary'
              }`}
            >
              <ManeuverIcon className="h-7 w-7 text-white" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                {activeOrder && (
                  <span className="rounded-full bg-slate-800 px-2.5 py-0.5 font-semibold text-white">
                    {humanStatus(activeOrder.status)}
                  </span>
                )}
                {upcomingTurn ? (
                  <span className="font-semibold text-sky-300">
                    {upcomingTurn.distanceToManeuverM} m to turn
                  </span>
                ) : null}
                {routePosition && isNavigating ? (
                  <span>{Math.round(routePosition.remainingRouteM)} m remaining</span>
                ) : activeOrder?.route ? (
                  <span>{Math.round(activeOrder.route.totalLengthM)} m route</span>
                ) : null}
              </div>
              <p className="mt-1 text-lg font-bold leading-snug text-white sm:text-2xl">
                {maneuverText}
              </p>
            </div>
          </div>

          {!audioUnlocked ? (
            <button
              type="button"
              onClick={onUnlockAudio}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-500 transition-colors"
            >
              <Volume2 className="h-4 w-4" /> Enable Audio
            </button>
          ) : (
            <span className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-emerald-400">
              <Volume2 className="h-3.5 w-3.5" /> Voice Guidance Ready
            </span>
          )}
        </div>

        {/* Active Spoken Navigation Guidance */}
        {latestSpoken && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3 text-sm text-slate-100">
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
      </div>

      {/* ═══ Centralized Conversational Voice Assistant Bar ═══ */}
      <div className="rounded-xl border border-dv-border bg-dv-surface p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Primary single mic activation control */}
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <button
              type="button"
              disabled={!canStartAssistant}
              onClick={assistant.onToggleListening}
              className={`inline-flex min-h-[48px] items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold transition-colors ${
                !canStartAssistant
                  ? 'cursor-not-allowed bg-slate-100 text-slate-400'
                  : assistant.enabled
                    ? 'bg-dv-teal text-white hover:bg-teal-700'
                    : 'bg-dv-primary text-white hover:bg-dv-primary-hover'
              }`}
            >
              {assistant.enabled ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              {!canStartAssistant
                ? 'Microphone Unavailable'
                : assistant.enabled
                  ? 'Stop Listening'
                  : 'Start Voice Assistant'}
            </button>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${assistantBadgeCls(
                    assistant.status
                  )}`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      assistant.status === 'LISTENING'
                        ? 'bg-dv-teal animate-pulse'
                        : assistant.status === 'SPEAKING' || assistant.status === 'UNDERSTANDING'
                          ? 'bg-dv-primary animate-pulse'
                          : assistant.status === 'WAITING_CONFIRMATION'
                            ? 'bg-amber-600'
                            : 'bg-slate-400'
                    }`}
                  />
                  {assistant.statusLabel}
                </span>
                <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${safetyBadge.cls}`}>
                  <ShieldCheck className="h-3 w-3" />
                  {safetyBadge.label}
                </span>
              </div>
              <p className="mt-1 text-xs text-dv-text-secondary">
                {assistant.interimHeard
                  ? `Hearing: "${assistant.interimHeard}"`
                  : assistant.statusDetail
                    ? assistant.statusDetail
                    : awaitingObservation
                      ? 'Speak your landmark or entrance observation (or use Wispr Flow below).'
                      : assistant.lastReply
                        ? assistant.lastReply
                        : 'Try "Start delivery", "Where should I turn?", "How far?", or "Remember this landmark".'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setManualInputOpen((v) => !v);
              setTimeout(() => inputRef.current?.focus(), 60);
            }}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-dv-border bg-slate-50 px-3 py-1.5 text-xs font-semibold text-dv-text-secondary hover:bg-slate-100 transition-colors"
          >
            <Keyboard className="h-3.5 w-3.5" />
            {manualInputOpen ? 'Hide Input' : 'Wispr Flow / Type'}
          </button>
        </div>

        {/* Last Heard & Active Multi-Turn Confirmation Controls */}
        {(assistant.lastHeard || waitingConfirm) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dv-border pt-2.5 text-xs">
            <div className="min-w-0 flex-1 text-dv-text-secondary">
              {assistant.lastHeard && (
                <span>
                  Heard: <span className="font-medium text-dv-text">&ldquo;{assistant.lastHeard}&rdquo;</span>
                </span>
              )}
              {waitingConfirm && assistant.pendingDialog?.kind === 'CONFIRM_CONTRIBUTION' && (
                <p className="mt-1 font-medium text-dv-text">
                  {assistant.pendingDialog.summaryPrompt}
                </p>
              )}
              {waitingConfirm && assistant.pendingDialog?.kind === 'CONFIRM_COMPLETE_DELIVERY' && (
                <p className="mt-1 font-medium text-dv-text">
                  Confirm marking delivery {assistant.pendingDialog.externalOrderId} complete?
                </p>
              )}
              {waitingConfirm && assistant.pendingDialog?.kind === 'CONFIRM_PARKING' && (
                <p className="mt-1 font-medium text-dv-text">
                  Movement stopped. Confirm you are safely parked?
                </p>
              )}
            </div>

            {waitingConfirm && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void assistant.onRespondConfirmation('CONFIRM')}
                  className="inline-flex min-h-[40px] items-center gap-1 rounded-lg bg-dv-teal px-3.5 py-1.5 text-xs font-bold text-white hover:bg-teal-700 transition-colors"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {assistant.pendingDialog?.kind === 'CONFIRM_PARKING' ? 'Yes, Parked Safely' : 'Confirm & Save'}
                </button>
                {assistant.pendingDialog?.kind === 'CONFIRM_CONTRIBUTION' && (
                  <button
                    type="button"
                    onClick={() => void assistant.onRespondConfirmation('REJECT')}
                    className="inline-flex min-h-[40px] items-center rounded-lg border border-dv-border bg-white px-3 py-1.5 text-xs font-semibold text-dv-text hover:bg-slate-50 transition-colors"
                  >
                    Re-describe
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void assistant.onRespondConfirmation('CANCEL')}
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-dv-border bg-white px-3 py-1.5 text-xs font-semibold text-dv-text-secondary hover:bg-slate-50 transition-colors"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}

        {/* Active capture accuracy caution when GPS is coarse */}
        {activeCapture?.poorGpsAccuracyWarning && awaitingObservation && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            GPS accuracy is coarse (±{activeCapture.captureAccuracyM}m) — observation will be flagged instead of falsely anchored.
          </div>
        )}

        {/* Manual / Wispr Flow Dictation & Command Fallback Input */}
        {(manualInputOpen || assistant.status === 'UNAVAILABLE' || awaitingObservation) && (
          <form onSubmit={(e) => void handleManualSubmit(e)} className="flex flex-wrap items-center gap-2 border-t border-dv-border pt-2.5">
            <input
              ref={inputRef}
              type="text"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder={
                assistant.pendingDialog?.kind === 'AWAITING_LANDMARK_NAME'
                  ? 'Speak landmark name (e.g. "Ganesh Medical")…'
                  : assistant.pendingDialog?.kind === 'AWAITING_LANDMARK_DIRECTIONS'
                    ? 'Add directions (e.g. "Turn right after this landmark") or type "No"…'
                    : assistant.pendingDialog?.kind === 'AWAITING_ENTRANCE_DESCRIPTION'
                      ? 'Describe entrance (e.g. "White house with blue gate on the left")…'
                      : awaitingObservation
                        ? 'Dictate via Wispr Flow or type observation…'
                        : 'Dictate with Wispr Flow hotkey or type a voice command…'
              }
              className="min-w-0 flex-1 rounded-lg border border-dv-border bg-dv-bg px-3 py-2.5 text-sm text-dv-text placeholder:text-slate-400 focus:border-dv-primary focus:outline-none"
            />
            <button
              type="submit"
              disabled={!textInput.trim() || submittingText}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-dv-primary px-4 py-2 text-xs font-bold text-white hover:bg-dv-primary-hover disabled:opacity-50 transition-colors"
            >
              <Send className="h-3.5 w-3.5" />
              {submittingText ? 'Processing…' : 'Send'}
            </button>
            {awaitingObservation && (
              <button
                type="button"
                onClick={() => void assistant.onRespondConfirmation('CANCEL')}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-dv-border bg-white px-3 py-2 text-xs font-semibold text-dv-text-secondary hover:bg-slate-50"
              >
                Cancel
              </button>
            )}
          </form>
        )}

        {/* Simulated Customer Call Active Indicator */}
        {assistant.simulatedCall?.active && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Phone className="h-4 w-4 text-dv-primary shrink-0 animate-pulse" />
              <div className="min-w-0">
                <span className="font-bold text-dv-text">
                  Simulated Customer Relay Call · {assistant.simulatedCall.externalOrderId}
                </span>
                <span className="ml-2 text-dv-text-secondary truncate">
                  {assistant.simulatedCall.address}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void assistant.onEndCustomerCall()}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700 transition-colors"
            >
              <PhoneOff className="h-3.5 w-3.5" /> End Call
            </button>
          </div>
        )}

        {/* Contribution feedback banner */}
        {voiceSubmitResult && (
          <div
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
              voiceSubmitResult.error || voiceSubmitResult.status === 'NEEDS_CLARIFICATION'
                ? 'border-amber-200 bg-amber-50 text-amber-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900'
            }`}
          >
            {voiceSubmitResult.error || voiceSubmitResult.status === 'NEEDS_CLARIFICATION' ? (
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            )}
            <span className="min-w-0 break-words font-medium">
              {voiceSubmitResult.error
                ? voiceSubmitResult.error
                : voiceSubmitResult.clarificationPrompt ?? voiceSubmitResult.confirmationText}
            </span>
          </div>
        )}
      </div>

      {/* ═══ Prominent Interactive Navigation Map ═══ */}
      <IndiranagarMap
        orderId={activeOrder?.id ?? null}
        styleUrl={mapStyleUrl}
        network={mapContext.network}
        route={activeOrder?.route ?? null}
        riderPosition={{
          lat: routePosition?.lat ?? activeOrder?.pickupCoords.lat ?? 12.972019,
          lng: routePosition?.lng ?? activeOrder?.pickupCoords.lng ?? 77.641239,
          bearingDeg: routePosition?.bearingDeg ?? 88.4,
          offRoute: isOffRoute,
        }}
        pickup={mapContext.pickup}
        customerPin={mapContext.customerPin}
        observedEntrance={mapContext.observedEntrance}
        landmarks={mapContext.landmarks}
        maneuverMarkers={mapContext.maneuverMarkers}
        forceOfflineGeoJson={forceOfflineGeoJson}
        onMapEngineStatus={onMapEngineStatus}
      />

      {/* ═══ Stop Details & Grouped Actions ═══ */}
      <div className="rounded-xl border border-dv-border bg-dv-surface p-4 space-y-3.5">
        {activeOrder ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-bold text-dv-text">{activeOrder.rawAddressText}</span>
                  {activeOrder.rawUnitText && (
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-dv-text-secondary">
                      {activeOrder.rawUnitText}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-dv-text-secondary">
                  {partnerName} · Stop {activeOrder.externalOrderId}
                  {mapContext.pinToEntranceDisplacementM !== null
                    ? ` · Entrance ${mapContext.pinToEntranceDisplacementM}m from pin`
                    : ''}
                </p>
              </div>

              {/* Language selector */}
              <div className="flex items-center gap-1 rounded-lg bg-slate-50 p-1 border border-dv-border">
                {(['en', 'ta', 'hi'] as const).map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => void onChangePartnerLanguage(l)}
                    className={`min-h-[36px] rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                      partnerLang === l
                        ? 'bg-dv-primary text-white'
                        : 'text-dv-text-secondary hover:bg-white'
                    }`}
                  >
                    {l === 'en' ? 'EN' : l === 'ta' ? 'TA' : 'HI'}
                  </button>
                ))}
              </div>
            </div>

            {mapContext.observedEntrance && (
              <div className="flex items-start gap-2 rounded-lg border border-teal-100 bg-teal-50/50 px-3 py-2 text-xs text-dv-text">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-dv-teal" />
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
              </div>
            )}

            {/* Primary lifecycle + secondary grouped action buttons (consistent min-h-[44px]) */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-2">
                {nextAction ? (
                  <button
                    type="button"
                    onClick={() => void onTriggerLifecycle(activeOrder.id, nextAction.eventType)}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-dv-primary px-5 py-2 text-sm font-bold text-white hover:bg-dv-primary-hover transition-colors"
                  >
                    {nextAction.label}
                  </button>
                ) : (
                  <span className="inline-flex min-h-[44px] items-center rounded-lg bg-emerald-50 px-3.5 text-xs font-bold text-emerald-800 border border-emerald-200">
                    Delivery Complete
                  </span>
                )}

                <button
                  type="button"
                  disabled={!canContribute}
                  title={isParked ? 'Record shared landmark or entrance note' : 'Park safely to contribute'}
                  onClick={() => void onOpenVoiceCapture()}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold transition-colors ${
                    canContribute
                      ? 'bg-dv-teal text-white hover:bg-teal-700'
                      : 'cursor-not-allowed border border-dv-border bg-slate-50 text-slate-400'
                  }`}
                >
                  <Mic className="h-4 w-4" />
                  Add Note
                </button>

                <button
                  type="button"
                  disabled={!latestSpoken && !routePosition?.upcomingTurn}
                  onClick={() => void onRepeatInstruction()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-dv-border bg-white px-3.5 py-2 text-xs font-semibold text-dv-text hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 transition-colors"
                >
                  <Volume2 className="h-4 w-4" />
                  Repeat
                </button>

                <button
                  type="button"
                  disabled={!isParked || !activeOrder}
                  title={isParked ? 'Start simulated customer relay call' : 'Park safely to call customer'}
                  onClick={() => void assistant.onStartCustomerCall()}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
                    isParked && activeOrder
                      ? 'border-dv-border bg-white text-dv-text hover:bg-slate-50'
                      : 'cursor-not-allowed border-dv-border bg-slate-50 text-slate-400'
                  }`}
                >
                  <Phone className="h-4 w-4" />
                  Call Customer
                </button>
              </div>

              <button
                type="button"
                onClick={() => setQueueOpen((q) => !q)}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-dv-border bg-slate-50 px-3.5 py-2 text-xs font-semibold text-dv-text-secondary hover:bg-slate-100 transition-colors"
              >
                Stops ({partnerOrders.length})
                {queueOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            </div>

            {!isParked && (
              <p className="text-xs text-dv-text-secondary">
                Park safely to unlock voice notes, customer calls, and nearby landmark confirmation.
              </p>
            )}

            {/* Quick parked validation */}
            {isParked && mapContext.landmarks[0] && (
              <div className="flex flex-wrap items-center gap-2 border-t border-dv-border pt-3 text-xs">
                <span className="font-semibold text-dv-text-secondary">Verify nearby landmark:</span>
                <button
                  type="button"
                  onClick={() =>
                    void onQuickValidateMemory('LANDMARK', mapContext.landmarks[0].landmarkId, 'CONFIRM')
                  }
                  className="inline-flex min-h-[36px] items-center rounded-lg border border-emerald-200 bg-white px-3 py-1 font-medium text-emerald-800 hover:bg-emerald-50 transition-colors"
                >
                  ✓ Confirm {mapContext.landmarks[0].name}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void onQuickValidateMemory('LANDMARK', mapContext.landmarks[0].landmarkId, 'CONFLICT')
                  }
                  className="inline-flex min-h-[36px] items-center rounded-lg border border-rose-200 bg-white px-3 py-1 font-medium text-rose-800 hover:bg-rose-50 transition-colors"
                >
                  <X className="mr-1 h-3.5 w-3.5" /> Flag Issue
                </button>
              </div>
            )}

            {queueOpen && (
              <div className="space-y-1.5 border-t border-dv-border pt-3">
                {partnerOrders.map((ord) => (
                  <button
                    key={ord.id}
                    type="button"
                    onClick={() => onSelectActiveOrder(ord.id)}
                    className={`flex min-h-[44px] w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                      ord.id === activeOrder.id
                        ? 'border-dv-primary bg-blue-50'
                        : 'border-dv-border bg-dv-surface hover:bg-slate-50'
                    }`}
                  >
                    <span className="truncate font-medium text-dv-text">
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
          <div className="rounded-lg border border-dashed border-dv-border bg-slate-50 p-6 text-center text-sm text-dv-text-secondary">
            {initialLoading
              ? 'Loading active delivery stop…'
              : 'No active delivery. Select a scenario in the Demonstration panel to begin.'}
          </div>
        )}
      </div>
    </div>
  );
}
