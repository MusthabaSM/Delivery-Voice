'use client';

import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Mic,
  MicOff,
  RotateCcw,
  ShieldCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { OrderRecord, OrderStatus } from '@/lib/delivery/lifecycle';
import type { InterpolatedRoutePosition } from '@/lib/sim/gps-simulator';
import type { SpokenLogEntry } from '@/lib/voice/audio-controller';
import type { OrchestrationTickResult } from '@/lib/voice/orchestrator/decision-engine';
import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';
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

interface BrowserSpeechRec {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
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

/* ── Human-readable helpers ── */

function humanStatus(status: OrderStatus): string {
  const map: Record<string, string> = {
    ASSIGNED: 'Assigned',
    PICKUP_STARTED: 'Heading to Pickup',
    PICKUP_ARRIVED: 'At Pickup',
    ITEM_COLLECTED: 'Item Collected',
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
    return { label: 'Parked Safely', cls: 'bg-emerald-100 text-emerald-900 border-emerald-300' };
  if (s === 'STOPPED_IN_TRAFFIC')
    return { label: 'Stopped in Traffic', cls: 'bg-amber-100 text-amber-900 border-amber-300' };
  return { label: 'Moving', cls: 'bg-rose-100 text-rose-900 border-rose-300' };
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
      return { eventType: 'DESTINATION_ARRIVED', label: 'Arrived at Building' };
    case 'DESTINATION_ARRIVED':
      return { eventType: 'DELIVERY_COMPLETED', label: 'Complete Delivery' };
    default:
      return null;
  }
}

function sourceLabel(src: string | undefined): string {
  if (src === 'FUSED') return 'Fused';
  if (src === 'RIDER_MEMORY') return 'Shared Knowledge';
  return 'Route';
}

function sourceCls(src: string | undefined): string {
  if (src === 'FUSED') return 'bg-emerald-100 text-emerald-800';
  if (src === 'RIDER_MEMORY') return 'bg-teal-100 text-teal-800';
  return 'bg-blue-100 text-blue-800';
}

export function RiderModeCockpit({
  partnerId,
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
  onChangePartnerLanguage,
  onSelectActiveOrder,
  onTriggerLifecycle,
  onOpenVoiceCapture,
  onSubmitVoiceTranscript,
  onCancelVoiceCapture,
  onRepeatInstruction,
  onQuickValidateMemory,
}: {
  partnerId: string;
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
  onChangePartnerLanguage: (lang: SupportedVoiceLanguage) => Promise<void>;
  onSelectActiveOrder: (orderId: string) => void;
  onTriggerLifecycle: (orderId: string, eventType: string) => Promise<void>;
  onOpenVoiceCapture: () => Promise<void>;
  onSubmitVoiceTranscript: (
    transcript: string,
    sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API'
  ) => Promise<void>;
  onCancelVoiceCapture: () => void;
  onRepeatInstruction: () => Promise<void>;
  onQuickValidateMemory: (
    targetType: 'LANDMARK' | 'DESTINATION_OBSERVATION',
    targetId: string,
    verdict: 'CONFIRM' | 'CONFLICT'
  ) => Promise<void>;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const recRef = useRef<BrowserSpeechRec | null>(null);

  const [queueOpen, setQueueOpen] = useState(false);
  const [dictationText, setDictationText] = useState('');
  const [dictationSource, setDictationSource] = useState<'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API'>(
    'WISPR_FLOW_DICTATION'
  );
  const [listening, setListening] = useState(false);
  const [sttStatus, setSttStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [captureDrawerOpen, setCaptureDrawerOpen] = useState(false);

  const isParked = safetyState === 'SAFELY_PARKED';
  const orderActiveForCapture =
    activeOrder && ['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status);
  const canContribute = Boolean(isParked && orderActiveForCapture);

  useEffect(() => {
    if (activeCapture && isParked) {
      setCaptureDrawerOpen(true);
      setTimeout(() => textareaRef.current?.focus(), 100);
    }
  }, [activeCapture, isParked]);

  function startBrowserStt() {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) {
      setSttStatus('Browser speech not supported — use Wispr Flow.');
      return;
    }
    const rec = new Ctor();
    rec.lang = partnerLang === 'ta' || partnerLang === 'tanglish' ? 'ta-IN' : partnerLang === 'hi' || partnerLang === 'hinglish' ? 'hi-IN' : 'en-IN';
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (ev) => {
      let combined = '';
      for (let i = 0; i < ev.results.length; i += 1) {
        combined += ev.results[i][0]?.transcript ?? '';
      }
      setDictationText(combined.trim());
      setDictationSource('WEB_SPEECH_API');
    };
    rec.onerror = (ev) => {
      setSttStatus(`Mic error (${ev.error})`);
      setListening(false);
    };
    rec.onend = () => setListening(false);
    recRef.current = rec;
    rec.start();
    setListening(true);
    setSttStatus(`Listening (${rec.lang})…`);
  }

  async function handleSubmit() {
    if (!dictationText.trim()) return;
    setSubmitting(true);
    try {
      await onSubmitVoiceTranscript(dictationText.trim(), dictationSource);
      setDictationText('');
      setCaptureDrawerOpen(false);
    } finally {
      setSubmitting(false);
    }
  }

  /* ── Navigation HUD ── */
  const upcomingTurn = routePosition?.upcomingTurn ?? null;
  const isNavigating = activeOrder && ['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status);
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
              ? `Continue on ${routePosition?.roadName ?? 'route'}`
              : 'Activate delivery to begin';

  const ManeuverIcon =
    isOffRoute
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

  return (
    <div className="flex flex-col gap-3">
      {/* ═══ Navigation HUD — dark, high-contrast, glanceable ═══ */}
      <div className="rounded-[var(--radius-card)] bg-slate-950 p-3.5 text-white shadow-lg sm:p-4">
        {/* Top row: maneuver + voice status */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl sm:h-12 sm:w-12 ${
                isOffRoute ? 'bg-rose-600' : 'bg-dv-primary'
              }`}
            >
              <ManeuverIcon className="h-6 w-6 text-white sm:h-7 sm:w-7" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-base font-bold leading-snug text-white sm:text-xl">{maneuverText}</p>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                {upcomingTurn ? (
                  <span className="font-semibold text-white">{upcomingTurn.distanceToManeuverM} m ahead</span>
                ) : routePosition && isNavigating ? (
                  <span className="font-semibold text-white">{routePosition.remainingRouteM} m remaining</span>
                ) : (
                  <span>Idle</span>
                )}
                {routePosition && isNavigating && upcomingTurn && (
                  <>
                    <span className="text-slate-600">·</span>
                    <span>{routePosition.remainingRouteM} m total</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Voice status pill */}
          {!audioUnlocked ? (
            <button
              type="button"
              onClick={onUnlockAudio}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white shadow hover:bg-emerald-500 transition-colors"
            >
              <Volume2 className="h-4 w-4" /> Enable Voice
            </button>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-400">
              <Volume2 className="h-3.5 w-3.5" /> Voice On
            </span>
          )}
        </div>

        {/* Current spoken instruction */}
        {latestSpoken && (
          <div className="mt-3 rounded-lg bg-slate-900/80 px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2">
                <span className={`rounded-full px-2 py-0.5 font-semibold ${sourceCls(latestSpoken.source)}`}>
                  {sourceLabel(latestSpoken.source)}
                </span>
                <span className="text-slate-400">{latestSpoken.language.toUpperCase()}</span>
              </div>
              {latestSpoken.outcome === 'BLOCKED_AUTOPLAY' && (
                <button
                  type="button"
                  onClick={onUnlockAudio}
                  className="rounded-full bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-300 hover:bg-amber-500/30"
                >
                  Audio blocked — tap Enable Voice
                </button>
              )}
              {latestSpoken.outcome === 'TEXT_ONLY' && (
                <span className="text-slate-400">Text fallback</span>
              )}
            </div>
            <p className="mt-1 text-sm font-medium text-slate-100">{latestSpoken.spokenText}</p>
          </div>
        )}
      </div>

      {/* ═══ Map ═══ */}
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

      {/* ═══ Control Strip — safety + actions ═══ */}
      <div className="rounded-[var(--radius-card)] border border-dv-border bg-dv-surface p-4 shadow-sm space-y-3">
        {/* Row 1: safety badge + contribute + repeat */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold ${safetyBadge.cls}`}>
              <ShieldCheck className="h-3.5 w-3.5" />
              {safetyBadge.label}
            </span>
            {!isParked && (
              <span className="text-xs text-dv-text-secondary">Park safely to contribute</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canContribute}
              onClick={() => void onOpenVoiceCapture()}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-card)] px-4 py-2 text-sm font-bold transition-colors ${
                canContribute
                  ? 'bg-dv-teal text-white hover:bg-teal-600 shadow-sm'
                  : 'cursor-not-allowed bg-slate-100 text-slate-400'
              }`}
            >
              <Mic className="h-4 w-4" />
              Contribute
            </button>
            <button
              type="button"
              disabled={!isParked || !latestSpoken}
              onClick={() => void onRepeatInstruction()}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-card)] border px-3 py-2 text-sm font-semibold transition-colors ${
                isParked && latestSpoken
                  ? 'border-dv-border bg-dv-surface text-dv-text hover:bg-slate-50'
                  : 'cursor-not-allowed border-slate-100 bg-slate-50 text-slate-300'
              }`}
            >
              {latestSpoken ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              Repeat
            </button>
          </div>
        </div>

        {/* Voice Contribution Drawer */}
        {captureDrawerOpen && canContribute && activeCapture && (
          <div className="space-y-3 rounded-[var(--radius-card)] border border-teal-200 bg-teal-50/50 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-dv-text">Share What You Know</h3>
                <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-semibold text-dv-teal">
                  {submitting
                    ? 'Saving observation…'
                    : listening
                      ? 'Listening…'
                      : dictationText.trim()
                        ? 'Ready to save'
                        : 'Step 1 · Dictate'}
                </span>
              </div>
              <button
                type="button"
                aria-label="Close voice capture"
                onClick={() => { setCaptureDrawerOpen(false); onCancelVoiceCapture(); }}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-dv-text-secondary">
              Press your Wispr Flow hotkey to dictate, or use the browser mic below.
            </p>

            {activeCapture.poorGpsAccuracyWarning && (
              <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 border border-amber-200">
                <AlertTriangle className="inline h-3.5 w-3.5 mr-1" />
                GPS accuracy is coarse (±{activeCapture.captureAccuracyM}m) — location won't be falsely anchored.
              </div>
            )}

            <textarea
              ref={textareaRef}
              rows={2}
              value={dictationText}
              onChange={(e) => {
                setDictationText(e.target.value);
                setDictationSource('WISPR_FLOW_DICTATION');
              }}
              placeholder="Speak or type your observation…"
              className="w-full rounded-lg border border-teal-200 bg-white p-3 text-sm text-dv-text placeholder:text-slate-400 focus:border-dv-teal focus:outline-none focus:ring-1 focus:ring-dv-teal"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => (listening ? recRef.current?.stop() : startBrowserStt())}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white transition-colors ${
                    listening ? 'bg-rose-600 hover:bg-rose-700' : 'bg-slate-800 hover:bg-slate-700'
                  }`}
                >
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  {listening ? 'Stop' : 'Browser Mic'}
                </button>
                {sttStatus && <span className="text-[11px] text-dv-text-secondary">{sttStatus}</span>}
              </div>

              <button
                type="button"
                disabled={submitting || !dictationText.trim()}
                onClick={() => void handleSubmit()}
                className="min-h-[44px] rounded-lg bg-dv-teal px-5 py-2 text-sm font-bold text-white hover:bg-teal-600 disabled:opacity-50 transition-colors"
              >
                {submitting ? 'Saving…' : 'Save Observation'}
              </button>
            </div>
          </div>
        )}

        {/* Voice result feedback */}
        {voiceSubmitResult && (
          <div
            className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm ${
              voiceSubmitResult.error || voiceSubmitResult.status === 'NEEDS_CLARIFICATION'
                ? 'border-amber-200 bg-amber-50 text-amber-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900'
            }`}
          >
            {voiceSubmitResult.error || voiceSubmitResult.status === 'NEEDS_CLARIFICATION' ? (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" />
            )}
            <span className="min-w-0 break-words font-medium">
              {voiceSubmitResult.error
                ? voiceSubmitResult.error
                : voiceSubmitResult.clarificationPrompt ?? voiceSubmitResult.confirmationText}
            </span>
          </div>
        )}

        {/* Quick parked validation */}
        {isParked && (mapContext.landmarks.length > 0 || mapContext.observedEntrance) && (
          <div className="flex flex-wrap items-center gap-2 border-t border-dv-border pt-3 text-xs">
            <span className="font-semibold text-dv-text-secondary">Verify nearby:</span>
            {mapContext.landmarks[0] && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void onQuickValidateMemory('LANDMARK', mapContext.landmarks[0].landmarkId, 'CONFIRM')
                  }
                  className="rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 font-medium text-emerald-800 hover:bg-emerald-50 transition-colors"
                >
                  ✓ Confirm {mapContext.landmarks[0].name}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void onQuickValidateMemory('LANDMARK', mapContext.landmarks[0].landmarkId, 'CONFLICT')
                  }
                  className="rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 font-medium text-rose-800 hover:bg-rose-50 transition-colors"
                >
                  ✗ Flag Issue
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* ═══ Delivery Info + Queue (compact) ═══ */}
      <div className="rounded-[var(--radius-card)] border border-dv-border bg-dv-surface p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-bold text-dv-text">{partnerName}</span>
            <div className="flex items-center gap-1">
              {(['en', 'ta', 'hi'] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => void onChangePartnerLanguage(l)}
                  className={`min-h-[32px] rounded-lg px-2 py-1 text-xs font-semibold transition-colors ${
                    partnerLang === l
                      ? 'bg-dv-primary text-white'
                      : 'bg-slate-100 text-dv-text-secondary hover:bg-slate-200'
                  }`}
                >
                  {l === 'en' ? 'EN' : l === 'ta' ? 'TA' : 'HI'}
                </button>
              ))}
            </div>
          </div>
          <span className="text-xs text-dv-text-secondary font-mono">{partnerId}</span>
        </div>

        {activeOrder && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-bold text-dv-text">{activeOrder.externalOrderId}</span>
                <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-dv-primary">
                  {humanStatus(activeOrder.status)}
                </span>
              </div>
              {mapContext.pinToEntranceDisplacementM !== null && (
                <span className="text-xs text-dv-teal font-medium">
                  Entrance {mapContext.pinToEntranceDisplacementM}m from pin
                </span>
              )}
            </div>

            <p className="text-xs text-dv-text-secondary">
              {activeOrder.rawAddressText}
              {activeOrder.rawUnitText ? ` · ${activeOrder.rawUnitText}` : ''}
            </p>

            {mapContext.observedEntrance && (
              <div className="flex items-start gap-2 rounded-lg border border-teal-100 bg-teal-50/50 px-3 py-2 text-xs text-dv-text">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5 text-dv-teal" />
                <div>
                  <span className="font-semibold text-dv-teal">{mapContext.observedEntrance.reliabilityLabel}:</span>{' '}
                  {mapContext.observedEntrance.description}
                  {mapContext.observedEntrance.unitNotes.length > 0 && (
                    <span className="text-dv-text-secondary"> · {mapContext.observedEntrance.unitNotes.join('; ')}</span>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {nextAction ? (
                <button
                  type="button"
                  onClick={() => void onTriggerLifecycle(activeOrder.id, nextAction.eventType)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-[var(--radius-card)] bg-dv-primary px-5 py-2 text-sm font-bold text-white shadow-sm hover:bg-dv-primary-hover transition-colors"
                >
                  {nextAction.label}
                </button>
              ) : (
                <span className="text-xs font-semibold text-emerald-700">Delivery complete</span>
              )}

              <button
                type="button"
                onClick={() => setQueueOpen((q) => !q)}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-dv-text-secondary hover:bg-slate-200 transition-colors"
              >
                {partnerOrders.length} stops
                {queueOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            </div>

            {queueOpen && (
              <div className="space-y-1 border-t border-dv-border pt-2">
                {partnerOrders.map((ord) => (
                  <button
                    key={ord.id}
                    type="button"
                    onClick={() => onSelectActiveOrder(ord.id)}
                    className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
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
          </div>
        )}

        {/* Loading or Empty state */}
        {!activeOrder && (
          <div className="rounded-lg border border-dashed border-dv-border bg-slate-50 p-6 text-center text-sm text-dv-text-secondary">
            {initialLoading
              ? 'Loading active delivery stop…'
              : 'No active delivery. Select a scenario in Control to begin.'}
          </div>
        )}
      </div>
    </div>
  );
}
