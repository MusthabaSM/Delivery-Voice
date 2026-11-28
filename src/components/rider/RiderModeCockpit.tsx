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
  Lock,
  Mic,
  MicOff,
  PackageCheck,
  Radio,
  RotateCcw,
  ShieldCheck,
  Volume2,
  VolumeX,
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

function nextLifecycleAction(status: OrderStatus): {
  eventType:
    | 'PICKUP_STARTED'
    | 'PICKUP_ARRIVED'
    | 'ITEM_COLLECTED'
    | 'STOP_ACTIVATED'
    | 'DESTINATION_ARRIVED'
    | 'DELIVERY_COMPLETED';
  label: string;
} | null {
  switch (status) {
    case 'ASSIGNED':
      return { eventType: 'STOP_ACTIVATED', label: 'Start Delivery (Activate Stop)' };
    case 'PICKUP_STARTED':
      return { eventType: 'PICKUP_ARRIVED', label: 'Arrived at Pickup' };
    case 'PICKUP_ARRIVED':
      return { eventType: 'ITEM_COLLECTED', label: 'Collect Item' };
    case 'ITEM_COLLECTED':
      return { eventType: 'STOP_ACTIVATED', label: 'Start Delivery (Activate Stop)' };
    case 'STOP_ACTIVATED':
      return { eventType: 'DESTINATION_ARRIVED', label: 'Mark Arrived at Building' };
    case 'DESTINATION_ARRIVED':
      return { eventType: 'DELIVERY_COMPLETED', label: 'Complete Delivery' };
    default:
      return null;
  }
}

function sourceDisplayLabel(src: string | undefined): { label: string; cls: string } {
  if (src === 'FUSED') {
    return { label: 'Fused Guidance', cls: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40' };
  }
  if (src === 'RIDER_MEMORY') {
    return { label: 'Rider Knowledge', cls: 'bg-teal-500/20 text-teal-200 border-teal-400/40' };
  }
  return { label: 'Route Guidance', cls: 'bg-blue-500/20 text-blue-200 border-blue-400/40' };
}

function outcomeBadge(outcome: string | undefined): { label: string; cls: string } {
  if (outcome === 'SPOKEN') return { label: 'Spoken', cls: 'bg-emerald-600 text-white' };
  if (outcome === 'PLAYING') return { label: 'Speaking', cls: 'bg-sky-500 text-white' };
  if (outcome === 'BLOCKED_AUTOPLAY') {
    return { label: 'Blocked (Click Enable Voice)', cls: 'bg-amber-600 text-white' };
  }
  if (outcome === 'TEXT_ONLY') return { label: 'Text-Only Fallback', cls: 'bg-slate-600 text-white' };
  if (outcome === 'CANCELLED') return { label: 'Cancelled', cls: 'bg-slate-500 text-white' };
  if (outcome === 'FAILED') return { label: 'Audio Failed (Text Shown)', cls: 'bg-rose-600 text-white' };
  return { label: 'Ready', cls: 'bg-slate-700 text-slate-200' };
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

  const isParked = safetyState === 'SAFELY_PARKED';
  const orderActiveForCapture =
    activeOrder && ['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status);
  const canContribute = Boolean(isParked && orderActiveForCapture);

  useEffect(() => {
    if (activeCapture && isParked) {
      textareaRef.current?.focus();
    }
  }, [activeCapture, isParked]);

  function startBrowserStt() {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) {
      setSttStatus('Browser SpeechRecognition is not supported in this browser; use Wispr Flow.');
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
      setSttStatus(`Mic error (${ev.error}); Wispr Flow hotkey remains ready.`);
      setListening(false);
    };
    rec.onend = () => setListening(false);
    recRef.current = rec;
    rec.start();
    setListening(true);
    setSttStatus(`Listening (${rec.lang})...`);
  }

  async function handleSubmit() {
    if (!dictationText.trim()) return;
    setSubmitting(true);
    try {
      await onSubmitVoiceTranscript(dictationText.trim(), dictationSource);
      setDictationText('');
    } finally {
      setSubmitting(false);
    }
  }

  const upcomingTurn = routePosition?.upcomingTurn ?? null;
  const maneuverLabel =
    activeOrder?.status === 'DESTINATION_ARRIVED'
      ? 'Arrived at destination building'
      : lastTick?.navState === 'OFF_ROUTE'
        ? 'Off active route — stay on path'
        : upcomingTurn
          ? `${upcomingTurn.actionType.replace('TURN_', 'Turn ').replace('GO_STRAIGHT', 'Go straight')} onto ${upcomingTurn.toRoadName}`
          : routePosition?.completed
            ? 'Approaching destination stop'
            : activeOrder?.route
              ? `Continue on ${routePosition?.roadName ?? activeOrder.route.steps[0]?.roadName ?? 'route'}`
              : 'Activate stop to start route guidance';

  const ManeuverIcon =
    lastTick?.navState === 'OFF_ROUTE'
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

  const srcBadge = sourceDisplayLabel(latestSpoken?.source);
  const outBadge = outcomeBadge(latestSpoken?.outcome);
  const nextAction = activeOrder ? nextLifecycleAction(activeOrder.status) : null;

  return (
    <div className="flex flex-col gap-3">
      {/* High-Contrast Outdoor Top Navigation HUD */}
      <div className="rounded-xl bg-slate-950 p-4 text-white shadow-md">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${
                lastTick?.navState === 'OFF_ROUTE' ? 'bg-rose-600' : 'bg-blue-600'
              }`}
            >
              <ManeuverIcon className="h-7 w-7 text-white" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                <span className="font-semibold text-white">
                  {upcomingTurn ? `${upcomingTurn.distanceToManeuverM} m` : routePosition ? `${routePosition.remainingRouteM} m left` : 'Idle'}
                </span>
                <span>·</span>
                <span>{routePosition ? `${routePosition.remainingRouteM} m total remaining` : 'Indiranagar Demo'}</span>
              </div>
              <div className="mt-0.5 text-base font-bold leading-snug text-white sm:text-lg">
                {maneuverLabel}
              </div>
            </div>
          </div>

          {!audioUnlocked ? (
            <button
              type="button"
              onClick={onUnlockAudio}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white shadow hover:bg-emerald-500"
            >
              <Volume2 className="h-4 w-4" /> Enable Voice Guidance
            </button>
          ) : (
            <span className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
              <Volume2 className="h-3.5 w-3.5" /> Voice Active
            </span>
          )}
        </div>

        {/* Current Spoken Instruction Banner */}
        <div className="mt-3 rounded-lg border border-slate-800 bg-slate-900/90 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`rounded border px-2 py-0.5 font-semibold ${srcBadge.cls}`}>
                {srcBadge.label}
              </span>
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-slate-200">
                {(latestSpoken?.language ?? partnerLang).toUpperCase()}
              </span>
              <span className={`rounded px-2 py-0.5 font-semibold ${outBadge.cls}`}>
                {outBadge.label}
              </span>
            </div>
            {latestSpoken && (
              <span className="font-mono text-[10px] text-slate-400">
                {latestSpoken.ttsProvider}
              </span>
            )}
          </div>
          <p className="mt-1.5 text-sm font-medium text-slate-100">
            {latestSpoken?.spokenText ??
              (activeOrder?.status === 'ASSIGNED'
                ? 'Tap Start Delivery below to activate stop and load contextual voice guidance.'
                : 'Following route. Contextual voice cues trigger automatically along road progress.')}
          </p>
        </div>
      </div>

      {/* Central MapLibre GL JS Map */}
      <IndiranagarMap
        orderId={activeOrder?.id ?? null}
        styleUrl={mapStyleUrl}
        network={mapContext.network}
        route={activeOrder?.route ?? null}
        riderPosition={{
          lat: routePosition?.lat ?? activeOrder?.pickupCoords.lat ?? 12.972019,
          lng: routePosition?.lng ?? activeOrder?.pickupCoords.lng ?? 77.641239,
          bearingDeg: routePosition?.bearingDeg ?? 88.4,
          offRoute: lastTick?.navState === 'OFF_ROUTE',
        }}
        pickup={mapContext.pickup}
        customerPin={mapContext.customerPin}
        observedEntrance={mapContext.observedEntrance}
        landmarks={mapContext.landmarks}
        maneuverMarkers={mapContext.maneuverMarkers}
        forceOfflineGeoJson={forceOfflineGeoJson}
        onMapEngineStatus={onMapEngineStatus}
      />

      {/* Explicit Safety Banner + Voice Contribution Action Strip */}
      <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
                safetyState === 'SAFELY_PARKED'
                  ? 'bg-emerald-100 text-emerald-950 border border-emerald-300'
                  : safetyState === 'STOPPED_IN_TRAFFIC'
                    ? 'bg-amber-100 text-amber-950 border border-amber-300'
                    : 'bg-rose-100 text-rose-950 border border-rose-300'
              }`}
            >
              {safetyState === 'SAFELY_PARKED' ? (
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
              ) : (
                <Lock className="h-3.5 w-3.5" />
              )}
              {safetyState}
            </span>
            {!isParked && (
              <span className="text-xs text-slate-600">
                Voice capture locked — park safely first
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canContribute}
              onClick={() => void onOpenVoiceCapture()}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold transition ${
                canContribute
                  ? 'bg-emerald-700 text-white hover:bg-emerald-800 shadow-sm'
                  : 'cursor-not-allowed bg-slate-200 text-slate-500'
              }`}
            >
              <Radio className="h-4 w-4" />
              Contribute by Voice
            </button>

            <button
              type="button"
              disabled={!isParked || !latestSpoken}
              onClick={() => void onRepeatInstruction()}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold ${
                isParked && latestSpoken
                  ? 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                  : 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
              }`}
            >
              {latestSpoken ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              Repeat
            </button>
          </div>
        </div>

        {/* Active Capture Dictation Composer (strictly visible & enabled ONLY when SAFELY_PARKED) */}
        {canContribute && activeCapture && (
          <div className="space-y-2.5 rounded-lg border border-emerald-300 bg-emerald-50/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-semibold text-emerald-950">
                Ready for Wispr Flow — press your Wispr Flow hotkey and speak
              </div>
              <span className="font-mono text-[10px] text-emerald-800">
                Capture {activeCapture.captureId.slice(0, 8)} · seg={activeCapture.matchedSegmentId ?? 'none'} · ±{activeCapture.captureAccuracyM}m
              </span>
            </div>

            {activeCapture.poorGpsAccuracyWarning && (
              <div className="rounded bg-amber-100 px-2.5 py-1 text-[11px] font-medium text-amber-950">
                GPS accuracy (±{activeCapture.captureAccuracyM}m) is coarse — coordinates will not be falsely anchored.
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
              placeholder="Dictate with Wispr Flow or use Browser Mic below..."
              className="w-full rounded-lg border border-emerald-300 bg-white p-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => (listening ? recRef.current?.stop() : startBrowserStt())}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white ${
                    listening ? 'bg-rose-600' : 'bg-slate-800 hover:bg-slate-700'
                  }`}
                >
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  {listening ? 'Stop Mic' : 'Browser Mic'}
                </button>
                {sttStatus && <span className="text-[11px] text-slate-600">{sttStatus}</span>}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onCancelVoiceCapture}
                  className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={submitting || !dictationText.trim()}
                  onClick={() => void handleSubmit()}
                  className="min-h-[44px] rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Submit Observation'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Voice Submission Result / Clarification Feedback */}
        {voiceSubmitResult && (
          <div
            className={`rounded-lg border px-3 py-2 text-xs ${
              voiceSubmitResult.error || voiceSubmitResult.status === 'NEEDS_CLARIFICATION'
                ? 'border-amber-300 bg-amber-50 text-amber-950'
                : 'border-emerald-300 bg-emerald-50 text-emerald-950'
            }`}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              {voiceSubmitResult.error ? (
                <AlertTriangle className="h-4 w-4 text-rose-600" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-emerald-700" />
              )}
              <span>
                {voiceSubmitResult.error
                  ? voiceSubmitResult.error
                  : voiceSubmitResult.clarificationPrompt ?? voiceSubmitResult.confirmationText}
              </span>
            </div>
          </div>
        )}

        {/* Quick Parked Confirmation/Conflict on Contextual Landmark / Entrance */}
        {isParked && (mapContext.landmarks.length > 0 || mapContext.observedEntrance) && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2 text-[11px]">
            <span className="font-semibold text-slate-600">Parked Verification:</span>
            {mapContext.landmarks[0] && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void onQuickValidateMemory('LANDMARK', mapContext.landmarks[0].landmarkId, 'CONFIRM')
                  }
                  className="rounded border border-emerald-300 bg-white px-2 py-1 font-medium text-emerald-800 hover:bg-emerald-50"
                >
                  Confirm {mapContext.landmarks[0].name}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void onQuickValidateMemory('LANDMARK', mapContext.landmarks[0].landmarkId, 'CONFLICT')
                  }
                  className="rounded border border-rose-300 bg-white px-2 py-1 font-medium text-rose-800 hover:bg-rose-50"
                >
                  Flag Issue on {mapContext.landmarks[0].name}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Compact Rider, Language, Active Order & Multi-Stop Queue Strip */}
      <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-bold text-slate-900">{partnerName}</div>
            <div className="text-[11px] text-slate-500">ID: {partnerId}</div>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <span className="font-medium text-slate-600">Voice Lang:</span>
            {(['en', 'ta', 'hi'] as const).map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => void onChangePartnerLanguage(l)}
                className={`min-h-[36px] rounded-md px-2.5 py-1 text-xs font-semibold ${
                  partnerLang === l
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {l === 'en' ? 'English' : l === 'ta' ? 'Tamil' : 'Hindi'}
              </button>
            ))}
          </div>
        </div>

        {activeOrder && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <PackageCheck className="h-4 w-4 text-blue-600" />
                <span className="font-bold text-slate-900">{activeOrder.externalOrderId}</span>
                <span className="rounded bg-slate-200 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-800">
                  {activeOrder.status}
                </span>
                {activeOrder.resolutionBand && (
                  <span className="rounded bg-blue-100 px-2 py-0.5 text-[10px] font-semibold text-blue-900">
                    {activeOrder.resolutionBand}
                  </span>
                )}
              </div>

              {mapContext.pinToEntranceDisplacementM !== null && (
                <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">
                  Entrance {mapContext.pinToEntranceDisplacementM}m from customer pin
                </span>
              )}
            </div>

            <div className="text-xs text-slate-700">
              {activeOrder.rawAddressText}
              {activeOrder.rawUnitText ? ` · ${activeOrder.rawUnitText}` : ''}
            </div>

            {mapContext.observedEntrance && (
              <div className="rounded border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-slate-800">
                <span className="font-semibold text-emerald-800">
                  {mapContext.observedEntrance.reliabilityLabel}:{' '}
                </span>
                <span>{mapContext.observedEntrance.description}</span>
                {mapContext.observedEntrance.unitNotes.length > 0 && (
                  <span className="ml-2 text-slate-600">
                    ({mapContext.observedEntrance.unitNotes.join('; ')})
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {nextAction ? (
                <button
                  type="button"
                  onClick={() => void onTriggerLifecycle(activeOrder.id, nextAction.eventType)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-blue-700"
                >
                  {nextAction.label}
                </button>
              ) : (
                <span className="text-xs font-semibold text-emerald-700">
                  Stop lifecycle completed ({activeOrder.status})
                </span>
              )}

              <button
                type="button"
                onClick={() => setQueueOpen((q) => !q)}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Queued Stops ({partnerOrders.length})
                {queueOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            </div>

            {queueOpen && (
              <div className="space-y-1.5 border-t border-slate-200 pt-2">
                {partnerOrders.map((ord) => (
                  <button
                    key={ord.id}
                    type="button"
                    onClick={() => onSelectActiveOrder(ord.id)}
                    className={`flex w-full items-center justify-between rounded-md border px-2.5 py-2 text-left text-xs ${
                      ord.id === activeOrder.id
                        ? 'border-blue-500 bg-blue-50'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <span className="truncate font-medium text-slate-900">
                      #{ord.queuePosition} {ord.externalOrderId} · {ord.rawAddressText}
                    </span>
                    <span className="ml-2 shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px]">
                      {ord.status}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
