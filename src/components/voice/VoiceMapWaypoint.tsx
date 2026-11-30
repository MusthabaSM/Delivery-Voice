'use client';

import { memo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Compass,
  MapPin,
  Mic,
  MicOff,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useAnimationActive } from '@/lib/perf/use-animation-visibility';
import type { OrderRecord } from '@/lib/delivery/lifecycle';
import type {
  ActiveCaptureUiState,
  RecentPersistedKnowledge,
  RiderVoiceAssistantUiProps,
} from '@/components/rider/RiderModeCockpit';
import type { VoiceTraceData } from '@/components/demo/DemoControlCentre';
import type { SpokenLogEntry } from '@/lib/voice/audio-controller';
import type { WebsiteNavFeedback } from '@/components/voice/PersistentVoiceCompanion';
import type {
  VoiceDiagnosticsSnapshot,
  VoiceDiagnosticsStore,
} from '@/lib/voice/recovery-watchdog';
import type {
  EnvironmentalDiagnosticsStore,
  EnvironmentalTrafficTelemetry,
  VoiceAssistantStatus,
} from '@/lib/voice/use-voice-assistant';

export interface VoiceMapWaypointProps {
  assistant: RiderVoiceAssistantUiProps;
  activeOrder: OrderRecord | null;
  safetyState: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
  isGpsPlaying: boolean;
  canRepeat: boolean;
  activeCapture: ActiveCaptureUiState | null;
  voiceTrace: VoiceTraceData | null;
  recentPersistedKnowledge: RecentPersistedKnowledge | null;
  latestSpoken: SpokenLogEntry | null;
  webNavFeedback: WebsiteNavFeedback | null;
  highlighted?: boolean;
  onRepeatInstruction: () => Promise<void>;
  onStartOrResume: () => Promise<void>;
  onPauseMovement: () => Promise<void>;
  onJumpToMapMarker?: () => void;
}

function LiveSignalBars({ status }: { status: VoiceAssistantStatus }) {
  const isListening = status === 'LISTENING';
  const isBusy = status === 'SPEAKING' || status === 'UNDERSTANDING';
  const isActive = isListening || isBusy;
  const delays = ['0ms', '110ms', '220ms', '70ms', '180ms', '250ms', '90ms'];
  const restHeights = [6, 9, 14, 17, 14, 9, 6];

  return (
    <div className="flex h-6 items-center gap-[3px]" aria-hidden="true">
      {delays.map((delay, idx) => (
        <span
          key={idx}
          className={`w-[3px] rounded-full transition-colors ${
            isListening
              ? 'h-6 dv-wave-bar bg-dv-teal'
              : isBusy
                ? 'h-6 dv-wave-bar bg-dv-primary'
                : 'bg-slate-300'
          }`}
          style={{
            height: isActive ? undefined : `${restHeights[idx]}px`,
            animationDelay: isActive ? delay : undefined,
          }}
        />
      ))}
    </div>
  );
}

const FALLBACK_DIAG_SNAPSHOT = {
  micLevelPct: 0,
  rmsAmplitude: 0,
  peakAmplitude: 0,
  pcmCallbackCount: 0,
  samplesCaptured: 0,
  audioCtxState: 'uninitialized' as const,
  actualSampleRate: null,
  trackMuted: null,
  trackReadyState: null,
  inferenceCount: 0,
  topPredictions: [],
  belowThresholdTraffic: [],
  trackInfo: null,
};

const EMPTY_SUBSCRIBE = () => () => {};
const GET_FALLBACK_DIAG = () => FALLBACK_DIAG_SNAPSHOT;

const FALLBACK_VOICE_DIAG_SNAPSHOT: VoiceDiagnosticsSnapshot = {
  rawTranscript: null,
  alternatives: [],
  normalizedTranscript: null,
  matchedCommand: null,
  similarityScore: null,
  confidenceBand: null,
  rejectionReason: null,
  conversationalState: 'NORMAL',
  pendingDialog: null,
  confirmationLatencyMs: null,
  confirmationLatencyBreakdown: null,
  recognitionStatus: 'IDLE',
  playbackStatus: 'IDLE',
  bargeInStatus: 'PAUSED',
  lastInterruptionReason: null,
  lastPlaybackCancellationReason: null,
  pendingQueueSize: 0,
  lastRecognitionError: null,
  lastPlaybackError: null,
  recoveryCount: 0,
  lastRecoveryReason: null,
  autoTrafficFeatureStatus: 'DISABLED_DEFAULT',
};
const GET_FALLBACK_VOICE_DIAG = () => FALLBACK_VOICE_DIAG_SNAPSHOT;

interface VoiceDiagnosticsBodyProps {
  open: boolean;
  diagnosticsStore?: VoiceDiagnosticsStore;
}

const VoiceDiagnosticsBody = memo(function VoiceDiagnosticsBody({
  open,
  diagnosticsStore,
}: VoiceDiagnosticsBodyProps) {
  const diag = useSyncExternalStore(
    open && diagnosticsStore ? diagnosticsStore.subscribe : EMPTY_SUBSCRIBE,
    open && diagnosticsStore ? diagnosticsStore.getSnapshot : GET_FALLBACK_VOICE_DIAG,
    GET_FALLBACK_VOICE_DIAG
  );

  if (!open) return null;

  return (
    <div className="mt-3 space-y-2.5 border-t border-slate-200/80 pt-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-dv-text-secondary">
            Transcript & NLU
          </div>
          <div className="mt-1 break-words font-mono text-[11px] font-semibold text-dv-text">
            {diag.rawTranscript ? `"${diag.rawTranscript}"` : 'No final utterance yet'}
          </div>
          <div className="mt-1 break-words font-mono text-[10px] text-dv-text-secondary">
            Norm: {diag.normalizedTranscript ?? 'none'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-dv-text-secondary">
            Intent · Pending · Latency
          </div>
          <div className="mt-1 font-mono text-[11px] font-bold text-dv-text">
            {diag.matchedCommand ?? 'NONE'}
            {diag.confidenceBand ? ` (${diag.confidenceBand})` : ''} ·{' '}
            {diag.similarityScore != null ? `${Math.round(diag.similarityScore * 100)}%` : 'n/a'}
          </div>
          <div className="mt-1 font-mono text-[10px] text-dv-text-secondary">
            Dialog:{diag.pendingDialog ?? 'none'} · Confirm:{' '}
            {diag.confirmationLatencyMs != null ? `${diag.confirmationLatencyMs}ms` : 'n/a'}
          </div>
          {diag.confirmationLatencyBreakdown && (
            <div className="mt-0.5 font-mono text-[9px] text-slate-500">
              {diag.confirmationLatencyBreakdown}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-dv-text-secondary">
            Pipeline · Barge-In · Auto-Traffic
          </div>
          <div className="mt-1 font-mono text-[11px] font-bold text-dv-text">
            Rec:{diag.recognitionStatus} · Play:{diag.playbackStatus} · Q:{diag.pendingQueueSize}
          </div>
          <div className="mt-1 font-mono text-[10px] text-dv-text-secondary">
            BargeIn:{diag.bargeInStatus} · Recov:{diag.recoveryCount}
          </div>
          <div className="mt-0.5 font-mono text-[9px] text-slate-500">
            AutoTraffic:{diag.autoTrafficFeatureStatus}
          </div>
        </div>
      </div>

      <div className="space-y-1 rounded-xl border border-slate-200 bg-white p-2.5 font-mono text-[10px] text-dv-text-secondary">
        <div>
          <span className="font-semibold text-dv-text">Alternatives:</span>{' '}
          {diag.alternatives.length > 0
            ? diag.alternatives
                .map(
                  (alt) =>
                    `"${alt.transcript}"${typeof alt.confidence === 'number' ? ` (${Math.round(alt.confidence * 100)}%)` : ''}`
                )
                .join(' | ')
            : 'none'}
        </div>
        {(diag.lastInterruptionReason || diag.lastPlaybackCancellationReason) && (
          <div>
            <span className="font-semibold text-dv-text">Last interrupt/cancel:</span>{' '}
            {diag.lastInterruptionReason ?? 'none'} / {diag.lastPlaybackCancellationReason ?? 'none'}
          </div>
        )}
        {diag.rejectionReason && (
          <div className="text-amber-800">
            <span className="font-semibold">Rejection reason:</span> {diag.rejectionReason}
          </div>
        )}
        {(diag.lastRecognitionError || diag.lastPlaybackError) && (
          <div className="text-rose-700">
            Errors: Rec={diag.lastRecognitionError ?? 'none'} · Play={diag.lastPlaybackError ?? 'none'}
          </div>
        )}
      </div>
    </div>
  );
});

interface EnvironmentalAudioDiagnosticsBodyProps {
  open: boolean;
  traffic: EnvironmentalTrafficTelemetry | undefined;
  diagnosticsStore?: EnvironmentalDiagnosticsStore;
  ambientMonitorActive?: boolean;
  onSetTrafficSensitivity?: (level: 'LOW' | 'BALANCED' | 'HIGH') => void;
  onRunTrafficFileTest?: (file: File) => Promise<void>;
  onToggleAmbientMonitor?: () => void;
}

const EnvironmentalAudioDiagnosticsBody = memo(function EnvironmentalAudioDiagnosticsBody({
  open,
  traffic,
  diagnosticsStore,
  ambientMonitorActive,
  onSetTrafficSensitivity,
  onRunTrafficFileTest,
  onToggleAmbientMonitor,
}: EnvironmentalAudioDiagnosticsBodyProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const diag = useSyncExternalStore(
    open && diagnosticsStore ? diagnosticsStore.subscribe : EMPTY_SUBSCRIBE,
    open && diagnosticsStore ? diagnosticsStore.getSnapshot : GET_FALLBACK_DIAG,
    GET_FALLBACK_DIAG
  );

  if (!open) return null;

  return (
    <div className="mt-3 space-y-2.5 border-t border-slate-200/80 pt-3">
      {traffic?.classifierNote && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-950">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
          <span>{traffic.classifierNote}</span>
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-dv-text-secondary">
            Mic Input Level
          </div>
          <div className="mt-1 flex items-center gap-2">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-dv-teal transition-[width] duration-150"
                style={{ width: `${diag.micLevelPct}%` }}
              />
            </div>
            <span className="font-mono text-[11px] font-bold text-dv-text">
              {diag.micLevelPct}%
            </span>
          </div>
          <div className="mt-1 font-mono text-[10px] text-dv-text-secondary">
            RMS:{diag.rmsAmplitude.toFixed(4)} · Pk:{diag.peakAmplitude.toFixed(4)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-dv-text-secondary">
            Traffic State
          </div>
          <div className="mt-1 font-mono text-[11px] font-bold text-dv-text">
            {traffic?.state ?? 'NORMAL'}
            {traffic?.activationSource && traffic.activationSource !== 'NONE'
              ? ` (${traffic.activationSource})`
              : ''}
          </div>
          <div className="mt-1 font-mono text-[10px] text-dv-text-secondary">
            Ctx:{diag.audioCtxState} · PCM:{diag.pcmCallbackCount}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-dv-text-secondary">
            Sustained Evidence
          </div>
          <div className="mt-1 font-mono text-[11px] font-bold text-dv-text">
            {traffic?.activeSecondsInWindow ?? 0}/{traffic?.windowSeconds ?? 4}s · need{' '}
            {traffic?.requiredSustainedSeconds ?? 3}s
          </div>
          <div className="mt-1 font-mono text-[10px] text-dv-text-secondary">
            16k samples:{diag.samplesCaptured}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-dv-text-secondary">
            Confidence · Runs
          </div>
          <div className="mt-1 font-mono text-[11px] font-bold text-dv-text">
            {Math.round((traffic?.latestConfidence ?? 0) * 100)}% · #{diag.inferenceCount}
          </div>
          <div className="mt-1 font-mono text-[10px] text-dv-text-secondary">
            Track:{diag.trackReadyState ?? 'none'} · Muted:{String(diag.trackMuted ?? 'n/a')}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-dv-text-secondary">
        <div>
          <span className="font-semibold text-dv-text">Detected families:</span>{' '}
          {traffic?.familyLabels.length
            ? traffic.familyLabels.join(', ')
            : `None above ${traffic?.minConfidencePct ?? 35}%`}
        </div>
        <div className="font-mono text-[10px]">
          SpeechRec:{traffic?.speechRecognitionActive ? 'on' : 'off'}
          {diag.trackInfo
            ? ` · AEC:${String(diag.trackInfo.echoCancellation ?? 'n/a')} · NS:${String(diag.trackInfo.noiseSuppression ?? 'n/a')} · Rate:${diag.trackInfo.sampleRate ?? diag.actualSampleRate ?? 'n/a'}Hz`
            : ''}
        </div>
      </div>

      {onSetTrafficSensitivity && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-dv-text-secondary">
            Detection Sensitivity
          </span>
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { level: 'HIGH', label: 'High (25% · 2/3s)' },
                { level: 'BALANCED', label: 'Balanced (35% · 3/4s)' },
                { level: 'LOW', label: 'Low (55% · 4/6s)' },
              ] as const
            ).map((preset) => {
              const active = (traffic?.sensitivity ?? 'BALANCED') === preset.level;
              return (
                <button
                  key={preset.level}
                  type="button"
                  onClick={() => onSetTrafficSensitivity(preset.level)}
                  className={`h-7 rounded-lg px-2 font-mono text-[10px] font-semibold transition ${
                    active
                      ? 'border border-dv-teal bg-teal-50 text-teal-950'
                      : 'border border-slate-200 bg-slate-50 text-dv-text-secondary hover:bg-slate-100 hover:text-dv-text'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {diag.topPredictions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-dv-text-secondary">
            YAMNet Top (Raw):
          </span>
          {diag.topPredictions.map((pred) => (
            <span
              key={pred.label}
              className="rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] text-dv-text"
            >
              {pred.label} ({Math.round(pred.score * 100)}%)
            </span>
          ))}
        </div>
      )}

      {diag.belowThresholdTraffic.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-800">
            Traffic Matches &lt;{traffic?.minConfidencePct ?? 35}%:
          </span>
          {diag.belowThresholdTraffic.map((pred) => (
            <span
              key={pred.label}
              className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 font-mono text-[10px] text-amber-950"
            >
              {pred.label} ({Math.round(pred.score * 100)}%)
            </span>
          ))}
        </div>
      )}

      {onRunTrafficFileTest && (
        <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-dv-text-secondary">
                Local Audio File Classifier Test (No Upload · No Mic)
              </div>
              <div className="text-[11px] text-dv-text-secondary">
                Decode a local WAV/MP3/M4A/OGG traffic recording in-browser via the same YAMNet model.
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (file) {
                  void onRunTrafficFileTest(file);
                }
              }}
            />
            <button
              type="button"
              disabled={traffic?.fileTestStatus === 'RUNNING'}
              onClick={() => fileInputRef.current?.click()}
              className="dv-tactile-cap inline-flex h-7 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-[11px] font-semibold text-dv-text disabled:opacity-50"
            >
              <Upload className="h-3 w-3" />
              {traffic?.fileTestStatus === 'RUNNING' ? 'Classifying…' : 'Test Audio File'}
            </button>
          </div>

          {traffic?.fileTestSummary && (
            <div className="space-y-1.5 rounded-lg border border-slate-200/80 bg-slate-50 p-2 font-mono text-[10px] text-dv-text">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  {traffic.fileTestSummary.fileName} ({traffic.fileTestSummary.durationSec}s @{' '}
                  {traffic.fileTestSummary.sampleRate}Hz · {traffic.fileTestSummary.windowsAnalyzed} windows · PkRMS{' '}
                  {traffic.fileTestSummary.peakRms})
                </span>
                <span className="rounded bg-slate-200 px-1.5 py-0.5 font-semibold">
                  Result: {traffic.fileTestSummary.finalState}
                </span>
              </div>
              {traffic.fileTestSummary.error ? (
                <div className="text-red-700">Error: {traffic.fileTestSummary.error}</div>
              ) : (
                <>
                  <div>
                    Families:{' '}
                    {traffic.fileTestSummary.detectedFamilies.length
                      ? traffic.fileTestSummary.detectedFamilies.join(', ')
                      : 'None'}
                  </div>
                  {traffic.fileTestSummary.topPredictions.length > 0 && (
                    <div>
                      Top Raw:{' '}
                      {traffic.fileTestSummary.topPredictions
                        .map((p) => `${p.label} (${Math.round(p.score * 100)}%)`)
                        .join(', ')}
                    </div>
                  )}
                  {traffic.fileTestSummary.belowThresholdTraffic.length > 0 && (
                    <div className="text-amber-900">
                      Traffic &lt;{traffic.minConfidencePct}%:{' '}
                      {traffic.fileTestSummary.belowThresholdTraffic
                        .map((p) => `${p.label} (${Math.round(p.score * 100)}%)`)
                        .join(', ')}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {onToggleAmbientMonitor && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-[11px] text-dv-text-secondary">
            {traffic?.autoDetectionEnabled
              ? traffic?.classifierStatus === 'ACTIVE'
                ? 'Experimental acoustic detection active (1 Hz, on-device).'
                : 'Experimental acoustic auto-detection enabled (starting classifier).'
              : 'Experimental · Disabled by default (manual Traffic voice/buttons active). Local file test still available.'}
          </span>
          <button
            type="button"
            onClick={onToggleAmbientMonitor}
            className={`h-7 rounded-lg px-2.5 text-[11px] font-semibold transition ${
              traffic?.autoDetectionEnabled && ambientMonitorActive
                ? 'border border-amber-300 bg-amber-50 text-amber-950'
                : 'dv-tactile-cap border border-slate-200 text-dv-text'
            }`}
          >
            {traffic?.autoDetectionEnabled && ambientMonitorActive
              ? 'Disable Experimental Auto-Traffic'
              : 'Enable Experimental Auto-Traffic'}
          </button>
        </div>
      )}
    </div>
  );
});

export const VoiceMapWaypoint = memo(function VoiceMapWaypoint({
  assistant,
  activeOrder,
  safetyState,
  isGpsPlaying,
  canRepeat,
  activeCapture,
  voiceTrace,
  recentPersistedKnowledge,
  latestSpoken,
  webNavFeedback,
  highlighted = false,
  onRepeatInstruction,
  onStartOrResume,
  onPauseMovement,
  onJumpToMapMarker,
}: VoiceMapWaypointProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const animActive = useAnimationActive(rootRef, '200px 0px');
  const [commandInput, setCommandInput] = useState('');
  const [diagOpen, setDiagOpen] = useState(false);
  const [voiceDiagOpen, setVoiceDiagOpen] = useState(false);

  const unavailable = assistant.status === 'UNAVAILABLE';
  const isListening = assistant.status === 'LISTENING';
  const isBusy = assistant.status === 'SPEAKING' || assistant.status === 'UNDERSTANDING';
  const isParked = safetyState === 'SAFELY_PARKED';
  const traffic = assistant.trafficTelemetry;
  const trafficActive =
    traffic?.state === 'TRAFFIC_NOISE_MODE' || traffic?.state === 'RECOVERING';
  const trafficPossible = traffic?.state === 'POSSIBLE_TRAFFIC';

  const recognizedSpeech =
    assistant.interimHeard ||
    assistant.lastHeard ||
    voiceTrace?.rawTranscript ||
    '';

  const understandingLabel =
    webNavFeedback
      ? `Navigate → ${webNavFeedback.label}`
      : Array.isArray(voiceTrace?.observations) && voiceTrace.observations.length > 0
        ? `${voiceTrace.observations.length} structured observation${voiceTrace.observations.length > 1 ? 's' : ''}`
        : assistant.status === 'UNDERSTANDING'
          ? 'Parsing spoken cue…'
          : '';

  const savedKnowledgeLabel =
    recentPersistedKnowledge?.summary ||
    (voiceTrace?.persistedIds?.landmarkId ? 'Landmark pinned to shared map' : '') ||
    (voiceTrace?.persistedIds?.destinationObservationIds?.length ? 'Customer entrance updated' : '');

  const navOutcomeLabel = latestSpoken?.spokenText || assistant.lastReply || '';

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = commandInput.trim();
    if (!trimmed) return;
    setCommandInput('');
    void assistant.onSubmitTextCommand(trimmed);
  }

  return (
    <div
      ref={rootRef}
      id="voice-waypoint"
      className={`dv-nav-card relative rounded-3xl border p-5 transition-all duration-300 sm:p-6 ${
        animActive ? '' : 'dv-anim-paused '
      }${
        highlighted
          ? 'border-dv-teal ring-2 ring-teal-200/80'
          : 'border-slate-200/90'
      }`}
    >
      {/* Primary Voice Control + Grouped Vehicle Actions */}
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <div
            data-route-anchor="true"
            className="relative flex shrink-0 items-center justify-center"
          >
            {isListening && (
              <span
                aria-hidden="true"
                className="dv-ring-ripple pointer-events-none absolute -inset-2 rounded-full border-2 border-dv-teal/40"
              />
            )}
            <button
              type="button"
              onClick={() => {
                if (unavailable && assistant.onToggleAmbientMonitor) {
                  assistant.onToggleAmbientMonitor();
                } else {
                  assistant.onToggleListening();
                }
              }}
              aria-label={
                assistant.enabled || assistant.ambientMonitorActive
                  ? 'Stop voice and environmental monitoring'
                  : unavailable
                    ? 'Activate environmental traffic monitor'
                    : 'Activate microphone'
              }
              title={
                assistant.enabled || assistant.ambientMonitorActive
                  ? 'Stop listening'
                  : unavailable
                    ? 'Speech recognition unavailable; tap to start ambient traffic detection'
                    : 'Tap to speak and monitor surroundings'
              }
              className={`relative flex h-16 w-16 items-center justify-center rounded-full border transition-all duration-150 focus-visible:ring-4 focus-visible:ring-dv-teal/30 ${
                isListening || (unavailable && assistant.ambientMonitorActive)
                  ? 'dv-tactile-cap-teal border-teal-700/20'
                  : isBusy
                    ? 'dv-tactile-cap-blue border-blue-700/20'
                    : 'dv-tactile-cap border-slate-300/90 text-dv-text hover:border-dv-teal/60 hover:text-dv-teal'
              }`}
            >
              {assistant.enabled || assistant.ambientMonitorActive ? (
                <Mic className="h-6 w-6" />
              ) : (
                <MicOff className="h-6 w-6" />
              )}
            </button>
          </div>

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <LiveSignalBars status={assistant.status} />
              <span
                className={`inline-flex items-center rounded-lg px-2 py-0.5 text-[11px] font-semibold tracking-tight ${
                  isListening
                    ? 'bg-teal-50 text-dv-teal ring-1 ring-teal-200/80'
                    : isBusy
                      ? 'bg-blue-50 text-dv-primary ring-1 ring-blue-200/80'
                      : 'bg-slate-100 text-dv-text-secondary'
                }`}
              >
                {assistant.enabled ? assistant.statusLabel : assistant.status === 'SPEAKING' ? 'Speaking' : 'Voice Ready'}
              </span>
              {assistant.status === 'SPEAKING' && assistant.onStopSpeaking && (
                <button
                  type="button"
                  onClick={() => void assistant.onStopSpeaking?.()}
                  title="Immediately interrupt current speech and listen"
                  className="inline-flex h-6 items-center gap-1 rounded-lg border border-blue-300 bg-blue-100/90 px-2.5 text-[11px] font-bold text-dv-primary transition hover:bg-blue-200/80"
                >
                  <VolumeX className="h-3 w-3" />
                  Tap to Interrupt
                </button>
              )}
              {assistant.onRecoverVoiceSession && (
                <button
                  type="button"
                  onClick={() => assistant.onRecoverVoiceSession?.()}
                  title="Restart voice recognition and audio playback without resetting delivery or GPS"
                  className="inline-flex h-6 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-semibold text-dv-text-secondary transition hover:border-dv-primary/40 hover:text-dv-primary"
                >
                  <RefreshCw className="h-3 w-3" />
                  Recover Voice
                </button>
              )}
              {assistant.lastSavedContribution && assistant.onUndoLastContribution && (
                <button
                  type="button"
                  onClick={() => void assistant.onUndoLastContribution?.()}
                  title="Undo last saved landmark or destination details without removing unrelated knowledge"
                  className="inline-flex h-6 items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 text-[11px] font-semibold text-amber-900 transition hover:bg-amber-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  Undo Last
                </button>
              )}
              {traffic?.classifierStatus === 'ACTIVE' && (
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-dv-text-secondary">
                  YAMNet Environmental Monitor
                </span>
              )}
              {(trafficActive || trafficPossible) && (
                <span className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                  <AlertTriangle className="h-3 w-3 text-amber-600" />
                  {traffic?.state === 'TRAFFIC_NOISE_MODE'
                    ? 'Traffic Noise Mode'
                    : traffic?.state === 'RECOVERING'
                      ? `Traffic Quieting (${traffic.recoverySecondsRemaining}s)`
                      : 'Possible Traffic'}
                  {traffic?.familyLabels.length ? ` · ${traffic.familyLabels.join(', ')}` : ''}
                </span>
              )}
              {activeCapture && (
                <span className="rounded-lg bg-teal-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-dv-teal ring-1 ring-teal-200/70">
                  ±{Math.round(activeCapture.captureAccuracyM)}m anchor
                </span>
              )}
            </div>
            <p className="text-sm font-medium leading-snug text-dv-text">
              {assistant.lastReply ??
                'Activate microphone or dictate below to guide delivery and save landmarks.'}
            </p>
            {assistant.statusDetail && assistant.statusDetail !== assistant.lastReply && (
              <p className="text-[11px] text-dv-text-secondary">{assistant.statusDetail}</p>
            )}
            {traffic?.classifierStatus === 'UNAVAILABLE' && traffic.classifierNote && (
              <p className="text-[11px] text-amber-800">{traffic.classifierNote}</p>
            )}
          </div>
        </div>

        {/* Deliberately Grouped Action Deck */}
        <div className="dv-tactile-groove inline-flex shrink-0 flex-wrap items-center gap-1.5 self-start rounded-2xl border border-slate-200/90 p-1.5 sm:self-center">
          <button
            type="button"
            disabled={!activeOrder}
            onClick={() => void (isGpsPlaying ? onPauseMovement() : onStartOrResume())}
            className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition ${
              isGpsPlaying
                ? 'bg-amber-600 text-white shadow-xs hover:bg-amber-700'
                : 'dv-tactile-cap-blue'
            }`}
          >
            {isGpsPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {isGpsPlaying
              ? 'Pause'
              : activeOrder?.status === 'STOP_ACTIVATED' || activeOrder?.status === 'DESTINATION_ARRIVED'
                ? 'Move'
                : 'Start Stop'}
          </button>

          <button
            type="button"
            disabled={!activeOrder}
            onClick={() =>
              void assistant.onSubmitTextCommand(isParked ? 'remember a landmark' : 'park the vehicle')
            }
            className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition ${
              isParked
                ? 'dv-tactile-cap-teal'
                : 'dv-tactile-cap border border-slate-200/90 text-dv-text hover:text-dv-teal'
            }`}
          >
            {isParked ? <MapPin className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5 text-dv-teal" />}
            {isParked ? 'Mark Landmark' : 'Park'}
          </button>

          {isParked && (
            <button
              type="button"
              disabled={!activeOrder}
              onClick={() => void assistant.onSubmitTextCommand('remember this house')}
              className="dv-tactile-cap inline-flex h-9 items-center gap-1.5 rounded-xl border border-teal-200/90 px-3 text-xs font-semibold text-dv-teal hover:bg-teal-50/70"
            >
              Describe Destination
            </button>
          )}

          <button
            type="button"
            disabled={!canRepeat}
            onClick={() => void onRepeatInstruction()}
            aria-label="Repeat last navigation guidance"
            title="Repeat last navigation guidance"
            className="dv-tactile-cap inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200/90 text-dv-text-secondary hover:text-dv-primary"
          >
            <Volume2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Adaptive Traffic Noise Banner + Manual Fallback Recovery */}
      {trafficActive && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50/90 px-4 py-2.5 text-xs">
          <div className="flex min-w-0 flex-1 items-center gap-2 text-amber-950">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>
              {traffic?.state === 'RECOVERING'
                ? `Surroundings quieting — restoring normal voice in ${traffic.recoverySecondsRemaining}s.`
                : 'Non-essential speech and new capture turns are temporarily restricted during heavy traffic.'}
              {assistant.pendingDialog ? ' Pending conversation context is preserved.' : ''}
            </span>
          </div>
          {assistant.onClearTrafficMode && (
            <button
              type="button"
              onClick={() => void assistant.onClearTrafficMode?.()}
              className="dv-tactile-cap h-8 shrink-0 rounded-lg border border-amber-300 bg-white px-3 text-xs font-semibold text-amber-950 hover:bg-amber-100"
            >
              Traffic Cleared
            </button>
          )}
        </div>
      )}

      {/* Contextual Multi-Turn Confirmation Strip */}
      {assistant.pendingDialog && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/95 px-4 py-2.5 text-xs">
          <span className="font-semibold text-amber-950">
            {assistant.lastReply ?? 'Confirm spoken action'}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void assistant.onRespondConfirmation('CONFIRM')}
              className="dv-tactile-cap-teal h-8 rounded-lg px-3.5 font-semibold"
            >
              Confirm
            </button>
            <button
              type="button"
              onClick={() => void assistant.onRespondConfirmation('REJECT')}
              className="dv-tactile-cap h-8 rounded-lg border border-slate-300 px-3 font-semibold text-dv-text"
            >
              No
            </button>
            <button
              type="button"
              onClick={() => void assistant.onRespondConfirmation('CANCEL')}
              className="h-8 rounded-lg px-2.5 font-medium text-dv-text-secondary hover:text-dv-text"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Causal Voice Loop: Speech -> Understanding -> Geographical Knowledge -> Navigation */}
      <div className="mt-4 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        <div
          className={`rounded-2xl border px-3.5 py-2.5 text-xs ${
            recognizedSpeech
              ? 'border-teal-200 bg-teal-50/65'
              : 'border-slate-200/80 bg-slate-50/80'
          }`}
        >
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-dv-teal">
            <span>Speech</span>
            <ArrowRight className="hidden h-3 w-3 text-slate-400 xl:block" />
          </div>
          <p className="mt-1 line-clamp-2 font-medium leading-relaxed text-dv-text">
            {recognizedSpeech ? `“${recognizedSpeech}”` : 'Awaiting utterance'}
          </p>
        </div>

        <div
          className={`rounded-2xl border px-3.5 py-2.5 text-xs ${
            understandingLabel
              ? 'border-blue-200 bg-blue-50/65'
              : 'border-slate-200/80 bg-slate-50/80'
          }`}
        >
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-dv-primary">
            <span className="inline-flex items-center gap-1">
              <Sparkles className="h-3 w-3" />
              Understanding
            </span>
            <ArrowRight className="hidden h-3 w-3 text-slate-400 xl:block" />
          </div>
          <p className="mt-1 line-clamp-2 font-medium leading-relaxed text-dv-text">
            {understandingLabel || 'Intent / NLU standby'}
          </p>
        </div>

        <button
          type="button"
          onClick={savedKnowledgeLabel && onJumpToMapMarker ? onJumpToMapMarker : undefined}
          className={`rounded-2xl border px-3.5 py-2.5 text-left text-xs transition ${
            savedKnowledgeLabel
              ? 'dv-knowledge-arrive border-teal-300 bg-teal-50/80 hover:bg-teal-100/70'
              : 'border-slate-200/80 bg-slate-50/80 cursor-default'
          }`}
        >
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-dv-teal">
            <span className="inline-flex items-center gap-1">
              {savedKnowledgeLabel && <CheckCircle2 className="h-3 w-3" />}
              Knowledge
            </span>
            <ArrowRight className="hidden h-3 w-3 text-slate-400 xl:block" />
          </div>
          <p className="mt-1 line-clamp-2 font-medium leading-relaxed text-dv-text">
            {savedKnowledgeLabel || 'Saved markers appear here'}
          </p>
        </button>

        <div
          className={`rounded-2xl border px-3.5 py-2.5 text-xs ${
            navOutcomeLabel
              ? 'border-blue-200 bg-blue-50/65'
              : 'border-slate-200/80 bg-slate-50/80'
          }`}
        >
          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-dv-primary">
            <Compass className="h-3 w-3" />
            Navigation
          </div>
          <p className="mt-1 line-clamp-2 font-medium leading-relaxed text-dv-text">
            {navOutcomeLabel || 'Spoken guidance & map cues'}
          </p>
        </div>
      </div>

      {/* Wispr Flow Command Bar + Map Jump Shortcuts */}
      <div className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <form
          onSubmit={handleSubmit}
          className="dv-tactile-groove flex h-10 flex-1 items-center gap-1.5 rounded-xl border border-slate-200/80 px-1.5 pl-3"
        >
          <input
            type="text"
            value={commandInput}
            onChange={(e) => setCommandInput(e.target.value)}
            placeholder="Dictate via Wispr Flow or type a command…"
            className="min-w-0 flex-1 bg-transparent text-xs font-medium text-dv-text outline-none placeholder:text-slate-400"
          />
          <button
            type="submit"
            disabled={!commandInput.trim()}
            className="dv-tactile-cap-blue inline-flex h-7.5 items-center gap-1 rounded-lg px-3 text-xs font-semibold"
          >
            <Send className="h-3 w-3" />
            Run
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-1.5">
          {[
            'Remember this house',
            'Show me the navigation map',
            'Show me the shared landmarks',
            'Take me to the delivery controls',
          ].map((cmd) => (
            <button
              key={cmd}
              type="button"
              onClick={() => void assistant.onSubmitTextCommand(cmd)}
              className="rounded-lg border border-slate-200/90 bg-slate-50 px-2.5 py-1.5 text-[11px] font-medium text-dv-text-secondary transition hover:border-dv-primary/40 hover:bg-blue-50/50 hover:text-dv-primary"
            >
              “{cmd}”
            </button>
          ))}
        </div>
      </div>

      {/* Collapsible Environmental Audio & YAMNet Classifier Diagnostics */}
      <details
        onToggle={(e) => setDiagOpen(e.currentTarget.open)}
        className="group mt-3.5 rounded-2xl border border-slate-200/80 bg-slate-50/75 px-3.5 py-2.5 text-xs"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold text-dv-text-secondary hover:text-dv-text">
          <span className="inline-flex items-center gap-2">
            <Activity className="h-3.5 w-3.5 text-dv-teal" />
            <span>Environmental Audio Diagnostics (Experimental)</span>
            {traffic && (
              <span
                className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                  !traffic.autoDetectionEnabled
                    ? 'bg-slate-200 text-slate-600'
                    : traffic.classifierStatus === 'ACTIVE'
                      ? 'bg-teal-100 text-teal-900'
                      : traffic.classifierStatus === 'LOADING'
                        ? 'bg-blue-100 text-blue-900'
                        : traffic.classifierStatus === 'UNAVAILABLE'
                          ? 'bg-amber-100 text-amber-900'
                          : 'bg-slate-200 text-slate-700'
                }`}
              >
                {traffic.autoDetectionEnabled ? traffic.classifierStatus : 'DISABLED DEFAULT'}
              </span>
            )}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 transition group-open:rotate-180" />
        </summary>

        <EnvironmentalAudioDiagnosticsBody
          open={diagOpen}
          traffic={traffic}
          diagnosticsStore={assistant.trafficDiagnosticsStore}
          ambientMonitorActive={assistant.ambientMonitorActive}
          onSetTrafficSensitivity={assistant.onSetTrafficSensitivity}
          onRunTrafficFileTest={assistant.onRunTrafficFileTest}
          onToggleAmbientMonitor={assistant.onToggleAmbientMonitor}
        />
      </details>

      {/* Collapsible Voice Recognition, NLU & Recovery Diagnostics */}
      <details
        onToggle={(e) => setVoiceDiagOpen(e.currentTarget.open)}
        className="group mt-2 rounded-2xl border border-slate-200/80 bg-slate-50/75 px-3.5 py-2.5 text-xs"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold text-dv-text-secondary hover:text-dv-text">
          <span className="inline-flex items-center gap-2">
            <Mic className="h-3.5 w-3.5 text-dv-primary" />
            <span>Voice Diagnostics</span>
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 transition group-open:rotate-180" />
        </summary>

        <VoiceDiagnosticsBody
          open={voiceDiagOpen}
          diagnosticsStore={assistant.voiceDiagnosticsStore}
        />
      </details>
    </div>
  );
});
