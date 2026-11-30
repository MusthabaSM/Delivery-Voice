'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ECHO_WINDOW_MS,
  evaluateBargeInCandidate,
  isAssistantSelfEcho,
  isNoiseOrIncompleteUtterance,
  normalizeEchoToken,
} from '@/lib/voice/echo-guard';
import {
  classifyVoiceCandidates,
  classifyVoiceCommand,
  parseConfirmationReply,
  summarizeObservationsForVoice,
  type RecognitionCandidate,
  type VoiceCommandIntent,
  type WebNavigationTarget,
} from '@/lib/voice/command-intent';
import { AUTO_ACOUSTIC_TRAFFIC_ENABLED_BY_DEFAULT } from '@/lib/voice/traffic-noise-engine';
import { applyDestinationAttributeCorrection } from '@/lib/voice/nlu/deterministic-nlu';
import { describeCurrentNavigationInstruction } from '@/lib/voice/guidance-renderer';
import {
  evaluateVoiceHealthAnomaly,
  type BargeInRuntimeStatus,
  type PlaybackActualStatus,
  type RecognitionActualStatus,
  type VoiceDiagnosticsSnapshot,
  type VoiceDiagnosticsStore,
} from '@/lib/voice/recovery-watchdog';
export type {
  BargeInRuntimeStatus,
  PlaybackActualStatus,
  RecognitionActualStatus,
  VoiceDiagnosticsSnapshot,
  VoiceDiagnosticsStore,
};
import {
  useEnvironmentalAudio,
  type EnvironmentalDiagnosticsStore,
  type EnvironmentalTrafficTelemetry,
} from '@/lib/voice/use-environmental-audio';
export type { EnvironmentalDiagnosticsStore, EnvironmentalTrafficTelemetry };
import type { VoicePlaybackController, SpokenLogEntry } from '@/lib/voice/audio-controller';
import type { ActiveCaptureUiState } from '@/components/rider/RiderModeCockpit';
import type { OrderRecord } from '@/lib/delivery/lifecycle';
import type { InterpolatedRoutePosition } from '@/lib/sim/gps-simulator';
import type { OrchestrationTickResult } from '@/lib/voice/orchestrator/decision-engine';
import type { SupportedVoiceLanguage, VoiceInterpretationResult } from '@/lib/voice/semantic-contract';
import type { MapEligibleLandmark } from '@/components/map/geojson-helpers';

export type VoiceAssistantStatus =
  | 'PAUSED'
  | 'LISTENING'
  | 'UNDERSTANDING'
  | 'SPEAKING'
  | 'WAITING_CONFIRMATION'
  | 'UNAVAILABLE';

/**
 * Live concurrent SpeechRecognition-while-speaking barge-in is disabled by default so
 * speaker leakage and duplex mic contention cannot interrupt automatic navigation speech.
 * Riders can interrupt speech at any time via the Tap to Interrupt button.
 */
export const HANDS_FREE_BARGE_IN_ENABLED = false;

export function formatAssistantStatusLabel(status: VoiceAssistantStatus): string {
  switch (status) {
    case 'LISTENING':
      return 'Listening';
    case 'UNDERSTANDING':
      return 'Understanding';
    case 'SPEAKING':
      return 'Speaking';
    case 'WAITING_CONFIRMATION':
      return 'Waiting for confirmation';
    case 'UNAVAILABLE':
      return 'Microphone unavailable';
    case 'PAUSED':
    default:
      return 'Paused';
  }
}

export type PendingAssistantDialog =
  | null
  | {
    kind: 'CONFIRM_PARKING';
    contextKey: string;
    contextEpoch: number;
  }
  | {
    kind: 'AWAITING_LANDMARK_NAME';
    capture: ActiveCaptureUiState;
    directionsText?: string;
    contextKey: string;
    contextEpoch: number;
  }
  | {
    kind: 'AWAITING_LANDMARK_DIRECTIONS';
    capture: ActiveCaptureUiState;
    landmarkName: string;
    contextKey: string;
    contextEpoch: number;
  }
  | {
    kind: 'AWAITING_ENTRANCE_DESCRIPTION';
    capture: ActiveCaptureUiState;
    contextKey: string;
    contextEpoch: number;
  }
  | {
    kind: 'AWAITING_ENTRANCE_SIDE';
    capture: ActiveCaptureUiState;
    draftDescription: string;
    summaryPreview: string;
    contextKey: string;
    contextEpoch: number;
  }
  | {
    kind: 'AWAITING_CORRECTION_TARGET';
    capture: ActiveCaptureUiState;
    contributionMode: 'LANDMARK' | 'ENTRANCE';
    landmarkName?: string;
    directionsText?: string;
    contextKey: string;
    contextEpoch: number;
  }
  | {
    kind: 'CONFIRM_CONTRIBUTION';
    contributionMode: 'LANDMARK' | 'ENTRANCE';
    capture: ActiveCaptureUiState;
    landmarkName?: string;
    directionsText?: string;
    rawTranscript: string;
    sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API';
    summaryPrompt: string;
    interpretation: VoiceInterpretationResult;
    contextKey: string;
    contextEpoch: number;
  }
  | {
    kind: 'CONFIRM_COMPLETE_DELIVERY';
    orderId: string;
    externalOrderId: string;
    contextKey: string;
    contextEpoch: number;
  }
  | {
    kind: 'AWAITING_COMMAND_CLARIFICATION';
    suggestedIntent: VoiceCommandIntent;
    humanLabel: string;
    originalTranscript: string;
    previousDialog: PendingAssistantDialog;
    contextKey: string;
    contextEpoch: number;
  };

export interface LastSavedContributionInfo {
  contributionId: string;
  mode: 'LANDMARK' | 'ENTRANCE';
  label: string;
  orderId: string;
  savedAt: number;
}

export interface SimulatedCustomerCallState {
  active: boolean;
  orderId: string;
  externalOrderId: string;
  address: string;
  startedAt: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
  confidence?: number;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  length?: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface BrowserSpeechRecInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives?: number;
  onstart?: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

function recognitionLocaleFor(lang: SupportedVoiceLanguage): string {
  if (lang === 'ta') return 'ta-IN';
  if (lang === 'hi') return 'hi-IN';
  return 'en-IN';
}

export interface UseVoiceAssistantParams {
  playbackController: VoicePlaybackController;
  partnerId: string;
  partnerLang: SupportedVoiceLanguage;
  safetyState: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
  isGpsPlaying: boolean;
  activeOrder: OrderRecord | null;
  routePosition: InterpolatedRoutePosition | null;
  lastTick: OrchestrationTickResult | null;
  latestSpoken: SpokenLogEntry | null;
  landmarks: MapEligibleLandmark[];
  observedEntrance: {
    description: string | null;
    reliabilityLabel: string;
    conflictWarning: boolean;
    unitNotes: string[];
  } | null;
  pinToEntranceDisplacementM: number | null;
  contextEpoch: number;
  onUnlockAudio: () => void;
  onStartDeliveryAndMove: (orderId: string) => Promise<{ ok: boolean; error?: string }>;
  onTriggerLifecycle: (orderId: string, eventType: string) => Promise<{ ok: boolean; error?: string }>;
  onControlGps: (
    action: 'START' | 'PAUSE' | 'RESUME' | 'SLOW_DOWN' | 'SPEED_UP'
  ) => Promise<{ ok: boolean; message: string }>;
  onChangePartnerLanguage: (lang: SupportedVoiceLanguage) => Promise<void>;
  onBeginParkingStop: () => Promise<void>;
  onConfirmParkedState: () => Promise<{ ok: boolean; error?: string }>;
  onEnterTrafficStop: () => Promise<{ ok: boolean; error?: string }>;
  onOpenVoiceCapture: () => Promise<{ capture: ActiveCaptureUiState | null; error?: string }>;
  onCommitVoiceContribution: (input: {
    capture: ActiveCaptureUiState;
    rawTranscript: string;
    sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API';
  }) => Promise<{
    ok: boolean;
    contributionId?: string | null;
    status?: string;
    confirmationText?: string;
    clarificationPrompt?: string | null;
    error?: string;
  }>;
  onUndoLastContribution?: (input?: { contributionId?: string | null }) => Promise<{
    ok: boolean;
    undone?: boolean;
    message: string;
  }>;
  onCancelVoiceCapture: () => void;
  onNavigateWebsite?: (target: WebNavigationTarget, label: string, heardText: string) => void;
}

export function useVoiceAssistant(params: UseVoiceAssistantParams) {
  const {
    playbackController,
    partnerId,
    partnerLang,
    safetyState,
    isGpsPlaying,
    activeOrder,
    routePosition,
    lastTick,
    latestSpoken,
    landmarks,
    observedEntrance,
    pinToEntranceDisplacementM,
    contextEpoch,
    onUnlockAudio,
    onStartDeliveryAndMove,
    onTriggerLifecycle,
    onControlGps,
    onChangePartnerLanguage,
    onBeginParkingStop,
    onConfirmParkedState,
    onEnterTrafficStop,
    onOpenVoiceCapture,
    onCommitVoiceContribution,
    onUndoLastContribution,
    onCancelVoiceCapture,
    onNavigateWebsite,
  } = params;

  const contextKey = `${partnerId}:${activeOrder?.id ?? 'none'}`;

  const [enabled, setEnabled] = useState(false);
  const [experimentalAutoTraffic, setExperimentalAutoTraffic] = useState(
    AUTO_ACOUSTIC_TRAFFIC_ENABLED_BY_DEFAULT
  );
  const experimentalAutoTrafficRef = useRef(experimentalAutoTraffic);
  experimentalAutoTrafficRef.current = experimentalAutoTraffic;
  const [ambientMonitorActive, setAmbientMonitorActive] = useState(
    AUTO_ACOUSTIC_TRAFFIC_ENABLED_BY_DEFAULT
  );
  const [status, setStatus] = useState<VoiceAssistantStatus>('PAUSED');
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [lastHeard, setLastHeard] = useState<string | null>(null);
  const [interimHeard, setInterimHeard] = useState<string>('');
  const [lastReply, setLastReply] = useState<string | null>(null);
  const [pendingDialog, setPendingDialog] = useState<PendingAssistantDialog>(null);
  const [simulatedCall, setSimulatedCall] = useState<SimulatedCustomerCallState | null>(null);
  const [lastSavedContribution, setLastSavedContribution] =
    useState<LastSavedContributionInfo | null>(null);
  const lastSavedRef = useRef<LastSavedContributionInfo | null>(null);
  lastSavedRef.current = lastSavedContribution;

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const safetyRef = useRef(safetyState);
  safetyRef.current = safetyState;
  const pendingRef = useRef(pendingDialog);
  pendingRef.current = pendingDialog;
  const callRef = useRef(simulatedCall);
  callRef.current = simulatedCall;
  const lastReplyRef = useRef<string | null>(lastReply);
  lastReplyRef.current = lastReply;
  const contextRef = useRef({ key: contextKey, epoch: contextEpoch });
  contextRef.current = { key: contextKey, epoch: contextEpoch };
  const partnerLangRef = useRef(partnerLang);
  partnerLangRef.current = partnerLang;

  const recRef = useRef<BrowserSpeechRecInstance | null>(null);
  const recRunningRef = useRef(false);
  const recStartingRef = useRef(false);
  const recStatusRef = useRef<RecognitionActualStatus>('IDLE');
  const recStartGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intentionalStopRef = useRef(false);
  const unavailableRef = useRef(false);
  const isSpeakingRef = useRef(false);
  const speakingStartedAtRef = useRef(0);
  const speakSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recStartRetryRef = useRef(0);
  const inFlightProcessRef = useRef(false);
  const processSeqRef = useRef(0);
  const processStartedAtRef = useRef(0);
  const statusRef = useRef<VoiceAssistantStatus>('PAUSED');
  statusRef.current = status;

  const recentSpokenRef = useRef<Array<{ norm: string; at: number }>>([]);
  const activeSpokenTextRef = useRef<string | null>(null);
  const ttsEndedAtRef = useRef(0);
  const bargeInStatusRef = useRef<BargeInRuntimeStatus>('PAUSED');
  const bargeInDedupRef = useRef<{ norm: string; at: number } | null>(null);
  const lastConfirmedDialogRef = useRef<{ key: string; at: number } | null>(null);
  const lastCommandRef = useRef<{ norm: string; key: string; epoch: number; at: number } | null>(null);
  const lastUnrecognizedNoticeAtRef = useRef(0);
  const pendingClarifyMetaRef = useRef<{ dialogKey: string; lastAskedAt: number; count: number } | null>(null);

  const voiceDiagSnapshotRef = useRef<VoiceDiagnosticsSnapshot>({
    rawTranscript: null,
    alternatives: [],
    normalizedTranscript: null,
    matchedCommand: null,
    similarityScore: null,
    confidenceBand: null,
    rejectionReason: null,
    conversationalState: 'PAUSED',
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
    autoTrafficFeatureStatus: AUTO_ACOUSTIC_TRAFFIC_ENABLED_BY_DEFAULT
      ? 'EXPERIMENTAL_ACTIVE'
      : 'DISABLED_DEFAULT',
  });
  const voiceDiagListenersRef = useRef<Set<() => void>>(new Set());

  const emitVoiceDiagnostics = useCallback((patch?: Partial<VoiceDiagnosticsSnapshot>) => {
    const playbackStatus: PlaybackActualStatus = isSpeakingRef.current
      ? playbackController.isActivelyPlaying()
        ? 'PLAYING'
        : speakSettleTimerRef.current
          ? 'SETTLING'
          : 'STALLED'
      : 'IDLE';

    voiceDiagSnapshotRef.current = {
      ...voiceDiagSnapshotRef.current,
      ...patch,
      conversationalState: pendingRef.current
        ? `${statusRef.current} (${pendingRef.current.kind})`
        : statusRef.current,
      pendingDialog: pendingRef.current ? pendingRef.current.kind : null,
      recognitionStatus: unavailableRef.current ? 'UNAVAILABLE' : recStatusRef.current,
      playbackStatus,
      bargeInStatus: unavailableRef.current || !HANDS_FREE_BARGE_IN_ENABLED
        ? 'TAP_FALLBACK'
        : !enabledRef.current
          ? 'PAUSED'
          : bargeInStatusRef.current,
      lastPlaybackCancellationReason:
        patch?.lastPlaybackCancellationReason !== undefined
          ? patch.lastPlaybackCancellationReason
          : playbackController.getLastCancellationReason(),
      pendingQueueSize: playbackController.queue.getPending().length,
      lastPlaybackError:
        patch?.lastPlaybackError !== undefined
          ? patch.lastPlaybackError
          : playbackController.getLastPlaybackError(),
      autoTrafficFeatureStatus: experimentalAutoTrafficRef.current
        ? 'EXPERIMENTAL_ACTIVE'
        : 'DISABLED_DEFAULT',
    };

    for (const listener of voiceDiagListenersRef.current) {
      listener();
    }
  }, [playbackController]);

  const voiceDiagnosticsStoreRef = useRef<VoiceDiagnosticsStore>({
    getSnapshot: () => voiceDiagSnapshotRef.current,
    subscribe: (listener) => {
      voiceDiagListenersRef.current.add(listener);
      return () => {
        voiceDiagListenersRef.current.delete(listener);
      };
    },
  });

  const processTranscriptRef = useRef<
    (
      raw: string,
      sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API',
      alternatives?: RecognitionCandidate[]
    ) => Promise<void>
  >(async () => { });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hasSpeech = Boolean(
      (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
    );
    if (!hasSpeech) {
      unavailableRef.current = true;
      setStatus('UNAVAILABLE');
      setStatusDetail('Browser speech recognition is unavailable — use Wispr Flow or text commands.');
    }
  }, []);

  const computeIdleOrDialogStatus = useCallback((): VoiceAssistantStatus => {
    if (unavailableRef.current) return 'UNAVAILABLE';
    if (isSpeakingRef.current) return 'SPEAKING';
    if (pendingRef.current) {
      return 'WAITING_CONFIRMATION';
    }
    return enabledRef.current && recRunningRef.current ? 'LISTENING' : 'PAUSED';
  }, []);

  const stopRecognitionSafely = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (recStartGuardTimerRef.current) {
      clearTimeout(recStartGuardTimerRef.current);
      recStartGuardTimerRef.current = null;
    }
    const rec = recRef.current;
    recRunningRef.current = false;
    recStartingRef.current = false;
    recStatusRef.current = unavailableRef.current ? 'UNAVAILABLE' : 'IDLE';
    if (rec) {
      intentionalStopRef.current = true;
      try {
        if (rec.abort) rec.abort();
        else rec.stop();
      } catch {
        // Ignore already-stopped errors
      }
      recRef.current = null;
    }
    emitVoiceDiagnostics();
  }, [emitVoiceDiagnostics]);

  const activeOrderRef = useRef(activeOrder);
  activeOrderRef.current = activeOrder;
  const isGpsPlayingRef = useRef(isGpsPlaying);
  isGpsPlayingRef.current = isGpsPlaying;
  const trafficStateRefEarly = useRef<string>('NORMAL');

  const interruptAssistantSpeech = useCallback(
    (reason = 'Rider interrupted assistant speech') => {
      if (speakSettleTimerRef.current) {
        clearTimeout(speakSettleTimerRef.current);
        speakSettleTimerRef.current = null;
      }
      const cancelled = playbackController.cancelAllForBargeIn(reason);
      isSpeakingRef.current = false;
      activeSpokenTextRef.current = null;
      speakingStartedAtRef.current = 0;
      ttsEndedAtRef.current = Date.now();
      inFlightProcessRef.current = false;
      processSeqRef.current += 1;
      bargeInStatusRef.current = 'INTERRUPTED_BY_RIDER';
      emitVoiceDiagnostics({
        lastInterruptionReason: reason,
        lastPlaybackCancellationReason: reason,
      });
      setStatus(computeIdleOrDialogStatus());
      return cancelled;
    },
    [computeIdleOrDialogStatus, emitVoiceDiagnostics, playbackController]
  );

  const startRecognitionSafely = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (
      !enabledRef.current ||
      unavailableRef.current ||
      (!HANDS_FREE_BARGE_IN_ENABLED && isSpeakingRef.current) ||
      recRunningRef.current ||
      recStartingRef.current
    ) {
      return;
    }

    const Ctor =
      (
        window as unknown as {
          SpeechRecognition?: new () => BrowserSpeechRecInstance;
          webkitSpeechRecognition?: new () => BrowserSpeechRecInstance;
        }
      ).SpeechRecognition ||
      (
        window as unknown as {
          webkitSpeechRecognition?: new () => BrowserSpeechRecInstance;
        }
      ).webkitSpeechRecognition;

    if (!Ctor) {
      unavailableRef.current = true;
      recStatusRef.current = 'UNAVAILABLE';
      enabledRef.current = false;
      setEnabled(false);
      setStatus('UNAVAILABLE');
      setStatusDetail('Speech recognition unavailable in this browser. Use Wispr Flow or text commands.');
      emitVoiceDiagnostics({ lastRecognitionError: 'SpeechRecognition API missing' });
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = recognitionLocaleFor(partnerLangRef.current);
      rec.interimResults = true;
      rec.continuous = true;
      // Request multiple ASR candidates where browser supports maxAlternatives
      try {
        rec.maxAlternatives = 5;
      } catch {
        // Unsupported property in browser; degrade cleanly
      }
      intentionalStopRef.current = false;
      recStartingRef.current = true;
      recStatusRef.current = 'STARTING';

      if (recStartGuardTimerRef.current) {
        clearTimeout(recStartGuardTimerRef.current);
      }
      recStartGuardTimerRef.current = setTimeout(() => {
        recStartGuardTimerRef.current = null;
        if (recRef.current === rec && recStartingRef.current && !recRunningRef.current) {
          recStartingRef.current = false;
          recStatusRef.current = 'IDLE';
          recRef.current = null;
          try {
            if (rec.abort) rec.abort();
            else rec.stop();
          } catch {
            // Ignore cleanup failure on stalled SpeechRecognition handle
          }
          emitVoiceDiagnostics({ lastRecognitionError: 'SpeechRecognition onstart timeout' });
        }
      }, 2600);

      rec.onstart = () => {
        if (recRef.current !== rec) return;
        if (recStartGuardTimerRef.current) {
          clearTimeout(recStartGuardTimerRef.current);
          recStartGuardTimerRef.current = null;
        }
        recStartingRef.current = false;
        recRunningRef.current = true;
        recStartRetryRef.current = 0;
        recStatusRef.current = 'ACTIVE';
        bargeInStatusRef.current = 'HANDS_FREE_READY';
        setStatus(computeIdleOrDialogStatus());
        emitVoiceDiagnostics();
      };

      rec.onresult = (ev) => {
        if (recRef.current !== rec) return;

        let finalChunk = '';
        let interimChunk = '';
        const mergedAltTexts: string[] = [];
        const mergedAltConf: number[] = [];
        const startIdx = ev.resultIndex ?? 0;

        for (let i = startIdx; i < ev.results.length; i += 1) {
          const res = ev.results[i];
          const primaryText = res?.[0]?.transcript ?? '';
          if (!primaryText) continue;
          if (res.isFinal) {
            finalChunk += `${primaryText} `;
            const altCount = Math.min(5, Math.max(1, res.length ?? 1));
            for (let a = 0; a < altCount; a += 1) {
              const altObj = res[a];
              const altText = altObj?.transcript?.trim();
              if (!altText) continue;
              mergedAltTexts[a] = `${mergedAltTexts[a] ?? ''} ${altText}`.trim();
              if (typeof altObj?.confidence === 'number') {
                mergedAltConf[a] = Math.max(mergedAltConf[a] ?? 0, altObj.confidence);
              }
            }
          } else {
            interimChunk += `${primaryText} `;
          }
        }

        const now = Date.now();
        const cleanedInterim = interimChunk.trim();
        const cleanedFinal = finalChunk.trim();

        // Hands-free Barge-In (guarded by HANDS_FREE_BARGE_IN_ENABLED to protect navigation cues)
        if (isSpeakingRef.current) {
          if (!HANDS_FREE_BARGE_IN_ENABLED) {
            return;
          }
          const utteranceText = cleanedFinal || cleanedInterim;
          if (!utteranceText || isNoiseOrIncompleteUtterance(utteranceText)) {
            return;
          }

          const evalCtx = {
            pendingDialogKind: pendingRef.current?.kind ?? null,
            orderStatus: activeOrderRef.current?.status ?? null,
            safetyState: safetyRef.current,
            trafficMode: trafficStateRefEarly.current === 'TRAFFIC_NOISE_MODE',
            isGpsPlaying: isGpsPlayingRef.current,
          };

          const candidatesForCheck: RecognitionCandidate[] = cleanedFinal
            ? mergedAltTexts
                .map((t, idx) => ({ transcript: t.trim(), confidence: mergedAltConf[idx] }))
                .filter((c) => c.transcript.length > 0 && !isNoiseOrIncompleteUtterance(c.transcript))
            : [{ transcript: utteranceText, confidence: undefined }];

          if (candidatesForCheck.length === 0) return;

          const previewEval = classifyVoiceCandidates(candidatesForCheck, evalCtx);
          const directConfirm =
            Boolean(pendingRef.current) && parseConfirmationReply(utteranceText) !== null;
          const exactDirect = classifyVoiceCommand(utteranceText, evalCtx).type !== 'UNRECOGNIZED_COMMAND';

          const bargeInCheck = evaluateBargeInCandidate({
            transcript: previewEval.chosenTranscript || utteranceText,
            isFinal: Boolean(cleanedFinal),
            confidence: candidatesForCheck[0]?.confidence,
            recentSpoken: recentSpokenRef.current,
            activeSpokenText: activeSpokenTextRef.current,
            nowMs: now,
            ttsStartedAtMs: speakingStartedAtRef.current,
            pendingDialogKind: pendingRef.current?.kind ?? null,
            isHighConfidenceCommand:
              previewEval.confidenceBand === 'HIGH' &&
              previewEval.intent.type !== 'UNRECOGNIZED_COMMAND',
            isDirectConfirmOrControl: directConfirm || exactDirect,
          });

          if (!bargeInCheck.allow) {
            return;
          }

          const normBarge = normalizeEchoToken(previewEval.chosenTranscript || utteranceText);
          // Immediately interrupt assistant playback & preserve pending conversational context
          interruptAssistantSpeech(`Rider barge-in: "${previewEval.chosenTranscript || utteranceText}"`);

          if (!cleanedFinal) {
            // Interim crisp command executed immediately — deduplicate trailing isFinal repeat
            bargeInDedupRef.current = { norm: normBarge, at: now };
            lastCommandRef.current = {
              norm: normBarge,
              key: contextRef.current.key,
              epoch: contextRef.current.epoch,
              at: now,
            };
            setInterimHeard('');
            void processTranscriptRef.current(
              previewEval.chosenTranscript || utteranceText,
              'WEB_SPEECH_API',
              candidatesForCheck
            );
            return;
          }
          // Fall through cleanly to process cleanedFinal with zero delay
        }

        if (cleanedInterim && !isNoiseOrIncompleteUtterance(cleanedInterim)) {
          setInterimHeard(cleanedInterim);
        }

        if (!cleanedFinal) return;
        setInterimHeard('');

        const norm = normalizeEchoToken(cleanedFinal);
        const recentBarge = bargeInDedupRef.current;
        if (
          recentBarge &&
          now - recentBarge.at < 2000 &&
          (recentBarge.norm === norm || norm.includes(recentBarge.norm))
        ) {
          return;
        }

        recentSpokenRef.current = recentSpokenRef.current.filter((r) => now - r.at <= ECHO_WINDOW_MS);

        if (
          isAssistantSelfEcho({
            transcript: cleanedFinal,
            recentSpoken: recentSpokenRef.current,
            nowMs: now,
            ttsActive: isSpeakingRef.current,
            ttsEndedAtMs: ttsEndedAtRef.current,
          })
        ) {
          return;
        }

        const candidateList: RecognitionCandidate[] = mergedAltTexts
          .map((t, idx) => ({
            transcript: t.trim(),
            confidence: mergedAltConf[idx],
          }))
          .filter((c) => c.transcript.length > 0 && !isNoiseOrIncompleteUtterance(c.transcript));

        if (candidateList.length === 0) {
          return;
        }

        const prev = lastCommandRef.current;
        const { key, epoch } = contextRef.current;
        if (
          prev &&
          prev.norm === norm &&
          prev.key === key &&
          prev.epoch === epoch &&
          now - prev.at < 1400
        ) {
          return;
        }
        lastCommandRef.current = { norm, key, epoch, at: now };

        void processTranscriptRef.current(candidateList[0].transcript, 'WEB_SPEECH_API', candidateList);
      };

      rec.onerror = (ev) => {
        if (recRef.current !== rec) return;
        recStartingRef.current = false;
        recRunningRef.current = false;
        if (recStartGuardTimerRef.current) {
          clearTimeout(recStartGuardTimerRef.current);
          recStartGuardTimerRef.current = null;
        }
        emitVoiceDiagnostics({ lastRecognitionError: ev.error });

        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          unavailableRef.current = true;
          recStatusRef.current = 'UNAVAILABLE';
          bargeInStatusRef.current = 'TAP_FALLBACK';
          enabledRef.current = false;
          setEnabled(false);
          setStatus('UNAVAILABLE');
          setStatusDetail('Microphone access denied. Allow mic permissions or use Wispr Flow / text input.');
          return;
        }
        if (ev.error === 'audio-capture') {
          unavailableRef.current = true;
          recStatusRef.current = 'UNAVAILABLE';
          bargeInStatusRef.current = 'TAP_FALLBACK';
          enabledRef.current = false;
          setEnabled(false);
          setStatus('UNAVAILABLE');
          setStatusDetail('No microphone detected. Use Wispr Flow or text commands.');
          return;
        }
        // If browser aborted recognition while TTS is playing, honestly expose Tap-to-Interrupt fallback
        if (isSpeakingRef.current) {
          bargeInStatusRef.current = 'TAP_FALLBACK';
        }
        recStatusRef.current = 'BACKOFF';
        if (ev.error === 'no-speech' || ev.error === 'aborted') {
          return;
        }
        setStatusDetail(`Mic notice (${ev.error}) — recovering…`);
      };

      rec.onend = () => {
        // Critical: ignore delayed onend from a superseded/aborted recognition instance
        if (recRef.current !== rec) return;
        if (recStartGuardTimerRef.current) {
          clearTimeout(recStartGuardTimerRef.current);
          recStartGuardTimerRef.current = null;
        }
        recStartingRef.current = false;
        recRunningRef.current = false;
        recRef.current = null;
        setInterimHeard('');
        if (isSpeakingRef.current && enabledRef.current && !intentionalStopRef.current && !unavailableRef.current) {
          bargeInStatusRef.current = 'TAP_FALLBACK';
        }
        if (
          enabledRef.current &&
          !intentionalStopRef.current &&
          (!isSpeakingRef.current || HANDS_FREE_BARGE_IN_ENABLED) &&
          !unavailableRef.current
        ) {
          const retryAttempt = recStartRetryRef.current;
          const backoffMs = Math.min(1800, 180 * Math.pow(1.5, retryAttempt));
          recStartRetryRef.current = Math.min(4, retryAttempt + 1);
          recStatusRef.current = 'BACKOFF';
          restartTimerRef.current = setTimeout(() => {
            restartTimerRef.current = null;
            startRecognitionSafely();
          }, backoffMs);
        } else {
          recStatusRef.current = unavailableRef.current ? 'UNAVAILABLE' : 'IDLE';
          setStatus(computeIdleOrDialogStatus());
        }
        emitVoiceDiagnostics();
      };

      recRef.current = rec;
      rec.start();
      setStatus(computeIdleOrDialogStatus());
      emitVoiceDiagnostics();
    } catch (err) {
      if (recStartGuardTimerRef.current) {
        clearTimeout(recStartGuardTimerRef.current);
        recStartGuardTimerRef.current = null;
      }
      recStartingRef.current = false;
      recRunningRef.current = false;
      recRef.current = null;
      const errMsg = err instanceof Error ? err.message : 'Unable to start speech recognition';
      // Bounded backoff retry on transient startup overlap; never kill mic on temporary busy state
      if (
        enabledRef.current &&
        !isSpeakingRef.current &&
        !unavailableRef.current &&
        recStartRetryRef.current < 4
      ) {
        const delayMs = Math.min(2400, 360 * Math.pow(1.6, recStartRetryRef.current));
        recStartRetryRef.current += 1;
        recStatusRef.current = 'BACKOFF';
        if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
        restartTimerRef.current = setTimeout(() => {
          restartTimerRef.current = null;
          startRecognitionSafely();
        }, delayMs);
        setStatus(computeIdleOrDialogStatus());
        emitVoiceDiagnostics({ lastRecognitionError: errMsg });
        return;
      }
      recStartRetryRef.current = 0;
      recStatusRef.current = 'IDLE';
      setStatusDetail('Speech recognition paused temporarily — tap Recover Voice or Speak Mic to resume.');
      setStatus(computeIdleOrDialogStatus());
      emitVoiceDiagnostics({ lastRecognitionError: errMsg });
    }
  }, [computeIdleOrDialogStatus, emitVoiceDiagnostics, interruptAssistantSpeech]);

  useEffect(() => {
    playbackController.setSpeakingListener((speaking, spokenText) => {
      if (speakSettleTimerRef.current) {
        clearTimeout(speakSettleTimerRef.current);
        speakSettleTimerRef.current = null;
      }
      if (restartTimerRef.current) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }

      if (speaking) {
        isSpeakingRef.current = true;
        speakingStartedAtRef.current = Date.now();
        activeSpokenTextRef.current = spokenText ?? null;
        if (spokenText) {
          recentSpokenRef.current.push({ norm: normalizeEchoToken(spokenText), at: Date.now() });
        }
        if (HANDS_FREE_BARGE_IN_ENABLED && enabledRef.current && !unavailableRef.current) {
          if (!recRunningRef.current && !recStartingRef.current) {
            startRecognitionSafely();
          }
          bargeInStatusRef.current =
            recRunningRef.current || recStartingRef.current ? 'HANDS_FREE_READY' : 'TAP_FALLBACK';
        } else {
          // Pause browser SpeechRecognition cleanly while TTS speaks so speaker leakage and
          // duplex OS mic contention never suppress or cut off automatic navigation cues.
          stopRecognitionSafely();
          bargeInStatusRef.current = 'TAP_FALLBACK';
        }
        setStatus('SPEAKING');
        emitVoiceDiagnostics();
      } else {
        ttsEndedAtRef.current = Date.now();
        activeSpokenTextRef.current = null;
        if (HANDS_FREE_BARGE_IN_ENABLED && recRunningRef.current) {
          isSpeakingRef.current = false;
          speakingStartedAtRef.current = 0;
          recStartRetryRef.current = 0;
          bargeInStatusRef.current = enabledRef.current ? 'HANDS_FREE_READY' : 'PAUSED';
          setStatus(computeIdleOrDialogStatus());
          emitVoiceDiagnostics();
          return;
        }
        emitVoiceDiagnostics();
        speakSettleTimerRef.current = setTimeout(() => {
          speakSettleTimerRef.current = null;
          isSpeakingRef.current = false;
          speakingStartedAtRef.current = 0;
          recStartRetryRef.current = 0;
          if (enabledRef.current && !unavailableRef.current) {
            startRecognitionSafely();
          }
          setStatus(computeIdleOrDialogStatus());
          emitVoiceDiagnostics();
        }, 180);
      }
    });

    return () => {
      playbackController.setSpeakingListener(null);
      if (speakSettleTimerRef.current) clearTimeout(speakSettleTimerRef.current);
      if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
      if (recStartGuardTimerRef.current) clearTimeout(recStartGuardTimerRef.current);
      stopRecognitionSafely();
    };
  }, [playbackController, startRecognitionSafely, stopRecognitionSafely, computeIdleOrDialogStatus, emitVoiceDiagnostics]);

  useEffect(() => {
    if (enabledRef.current && !isSpeakingRef.current && !unavailableRef.current && recRunningRef.current) {
      stopRecognitionSafely();
      const t = setTimeout(() => {
        startRecognitionSafely();
      }, 220);
      return () => clearTimeout(t);
    }
  }, [partnerLang, startRecognitionSafely, stopRecognitionSafely]);

  // Invalidate stale dialogs/calls on delivery or context epoch change
  useEffect(() => {
    setPendingDialog(null);
    pendingRef.current = null;
    setSimulatedCall(null);
    callRef.current = null;
    setInterimHeard('');
    setStatus(computeIdleOrDialogStatus());
  }, [contextKey, contextEpoch, computeIdleOrDialogStatus]);

  // Leaving SAFELY_PARKED invalidates open capture workflows and simulated calls
  useEffect(() => {
    if (safetyState !== 'SAFELY_PARKED') {
      setPendingDialog((prev) => {
        if (
          prev &&
          prev.kind !== 'CONFIRM_PARKING' &&
          prev.kind !== 'CONFIRM_COMPLETE_DELIVERY'
        ) {
          return null;
        }
        return prev;
      });
      setSimulatedCall(null);
    }
  }, [safetyState]);

  const speakResponse = useCallback(
    async (text: string, langOverride?: SupportedVoiceLanguage) => {
      lastReplyRef.current = text;
      setLastReply(text);
      recentSpokenRef.current.push({ norm: normalizeEchoToken(text), at: Date.now() });

      // Direct rider responses take precedence over low-priority background navigation chatter
      playbackController.interruptNonEssential('Prioritizing rider conversation');

      const targetOrderId = activeOrder?.id ?? '00000000-0000-0000-0000-000000000000';
      await playbackController.playCueNow(
        {
          cueKey: `assistant:${Date.now()}`,
          orderId: targetOrderId,
          priority: 90,
          category: 'STOP_ORIENTATION',
          source: 'BASELINE_ROUTING',
          provenance: ['BASELINE_ROUTING'],
          language: langOverride ?? partnerLang,
          spokenText: text,
          triggerStartM: 0,
          expiresAtProgressM: 99999,
          ttlMs: 12000,
        },
        { essential: false, conversational: true }
      );
    },
    [activeOrder?.id, partnerLang, playbackController]
  );

  const maybeClarifyDialog = useCallback(
    async (dialogKey: string, shortPrompt: string, sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API') => {
      const now = Date.now();
      const prev = pendingClarifyMetaRef.current;
      // Allow explicit typed/Wispr attempts OR at most 1 gentle spoken reminder every 8s per dialog step
      if (
        sourceType === 'WEB_SPEECH_API' &&
        prev &&
        prev.dialogKey === dialogKey &&
        (prev.count >= 1 || now - prev.lastAskedAt < 8000)
      ) {
        setStatusDetail(shortPrompt);
        return;
      }
      pendingClarifyMetaRef.current = {
        dialogKey,
        lastAskedAt: now,
        count: prev && prev.dialogKey === dialogKey ? prev.count + 1 : 1,
      };
      await speakResponse(shortPrompt);
    },
    [speakResponse]
  );

  const speakResponseRef = useRef(speakResponse);
  speakResponseRef.current = speakResponse;
  const onControlGpsRef = useRef(onControlGps);
  onControlGpsRef.current = onControlGps;
  const onEnterTrafficStopRef = useRef(onEnterTrafficStop);
  onEnterTrafficStopRef.current = onEnterTrafficStop;

  const {
    telemetry: trafficTelemetry,
    diagnosticsStore: trafficDiagnosticsStore,
    setSensitivity: setTrafficSensitivity,
    runLocalAudioFileTest: runTrafficFileTest,
    markPausedByTraffic,
    activateManualTraffic,
    clearTrafficManual,
    consumeTrafficGpsPause,
    clearTrafficGpsPauseFlag,
  } = useEnvironmentalAudio({
    monitoringRequested: ambientMonitorActive && experimentalAutoTraffic,
    autoDetectionEnabled: experimentalAutoTraffic,
    isAssistantSpeaking: status === 'SPEAKING',
    speechRecognitionActive: enabled,
    onEpisodeEnter: (snap) => {
      // Feature flag guard: when auto traffic detection is disabled, environmental audio must never alter state
      if (!experimentalAutoTrafficRef.current) return;
      setInterimHeard('');
      if (snap.activationSource !== 'ACOUSTIC') return;

      const shouldPauseSimulatedGps =
        safetyRef.current !== 'SAFELY_PARKED' &&
        (isGpsPlayingRef.current || safetyRef.current === 'MOVING');

      if (shouldPauseSimulatedGps) {
        markPausedByTraffic();
        void onEnterTrafficStopRef.current();
        setStatusDetail('Traffic detected — navigation paused.');
        if (snap.shouldAnnounceEpisode) {
          void speakResponseRef.current('Traffic detected. Pausing navigation.');
        }
      } else {
        setStatusDetail('Traffic noise detected — holding non-essential voice.');
        if (snap.shouldAnnounceEpisode) {
          void speakResponseRef.current('Traffic detected. Holding non-essential voice.');
        }
      }
    },
    onAutoRecover: () => {
      if (!experimentalAutoTrafficRef.current) return;
      const wasPausedByTraffic = consumeTrafficGpsPause();
      const ord = activeOrderRef.current;
      const canResumeGps =
        wasPausedByTraffic &&
        safetyRef.current === 'STOPPED_IN_TRAFFIC' &&
        !pendingRef.current &&
        Boolean(ord && ['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(ord.status));

      if (canResumeGps) {
        setStatusDetail('Traffic cleared — resuming navigation.');
        void onControlGpsRef.current('RESUME');
        void speakResponseRef.current('Resuming.');
      } else {
        setStatusDetail('Traffic cleared.');
      }
    },
  });

  const trafficStateRef = useRef(trafficTelemetry.state);
  trafficStateRef.current = trafficTelemetry.state;
  trafficStateRefEarly.current = trafficTelemetry.state;

  const clearTrafficMode = useCallback(async () => {
    clearTrafficManual();
    const wasPausedByTraffic = consumeTrafficGpsPause();
    const ord = activeOrderRef.current;
    const canResumeGps =
      wasPausedByTraffic &&
      safetyRef.current === 'STOPPED_IN_TRAFFIC' &&
      !pendingRef.current &&
      Boolean(ord && ['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(ord.status));

    if (canResumeGps) {
      await onControlGpsRef.current('RESUME');
      await speakResponseRef.current('Resuming.');
    } else {
      setStatusDetail('Traffic cleared.');
      await speakResponseRef.current('Traffic cleared.');
    }
  }, [clearTrafficManual, consumeTrafficGpsPause]);

  const callInterpretApi = useCallback(
    async (transcriptText: string): Promise<VoiceInterpretationResult | null> => {
      const ctrl = new AbortController();
      const timeoutId = setTimeout(() => ctrl.abort(), 6500);
      try {
        const res = await fetch('/api/voice/interpret', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transcript: transcriptText,
            mode: 'auto',
            routeHint: activeOrder?.route
              ? {
                activeSegments: activeOrder.route.steps.map((s) => `${s.segmentId} (${s.roadName})`),
                upcomingJunctions: activeOrder.route.steps.map((s) => s.toNodeId),
                resolvedAddressLabel: activeOrder.rawAddressText,
              }
              : undefined,
          }),
          signal: ctrl.signal,
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { ok: boolean; interpretation: VoiceInterpretationResult };
        return data.interpretation;
      } catch {
        return null;
      } finally {
        clearTimeout(timeoutId);
      }
    },
    [activeOrder?.rawAddressText, activeOrder?.route]
  );

  const commitContributionDirect = useCallback(
    async (params: {
      mode: 'LANDMARK' | 'ENTRANCE';
      capture: ActiveCaptureUiState;
      rawTranscript: string;
      sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API';
      label: string;
      successMessage: string;
    }) => {
      const result = await onCommitVoiceContribution({
        capture: params.capture,
        rawTranscript: params.rawTranscript,
        sourceType: params.sourceType,
      });

      if (!result.ok) {
        pendingRef.current = null;
        setPendingDialog(null);
        setStatus(computeIdleOrDialogStatus());
        await speakResponse(result.error ?? 'Could not save observation.');
        return;
      }

      if (result.status === 'NEEDS_CLARIFICATION') {
        const askAgain: PendingAssistantDialog =
          params.mode === 'ENTRANCE'
            ? {
              kind: 'AWAITING_ENTRANCE_DESCRIPTION',
              capture: params.capture,
              contextKey,
              contextEpoch,
            }
            : {
              kind: 'AWAITING_LANDMARK_DIRECTIONS',
              capture: params.capture,
              landmarkName: params.label,
              contextKey,
              contextEpoch,
            };
        pendingRef.current = askAgain;
        setPendingDialog(askAgain);
        setStatus('WAITING_CONFIRMATION');
        await speakResponse(result.clarificationPrompt ?? 'Please clarify the details.');
        return;
      }

      if (result.contributionId) {
        const savedInfo: LastSavedContributionInfo = {
          contributionId: result.contributionId,
          mode: params.mode,
          label: params.label,
          orderId: activeOrder?.id ?? '',
          savedAt: Date.now(),
        };
        lastSavedRef.current = savedInfo;
        setLastSavedContribution(savedInfo);
      }

      pendingRef.current = null;
      setPendingDialog(null);
      setStatus(computeIdleOrDialogStatus());
      await speakResponse(params.successMessage);
    },
    [activeOrder?.id, computeIdleOrDialogStatus, contextEpoch, contextKey, onCommitVoiceContribution, speakResponse]
  );

  const stageLandmarkForConfirmation = useCallback(
    async (
      capture: ActiveCaptureUiState,
      landmarkName: string,
      directionsText: string | undefined,
      sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API',
      rawDirectTranscript?: string
    ) => {
      const cleanName = landmarkName.trim();
      const cleanDirs = directionsText?.trim();
      const composed = rawDirectTranscript?.trim()
        ? rawDirectTranscript.trim()
        : cleanDirs
          ? `Here is ${cleanName}. ${cleanDirs}`
          : `Here is ${cleanName}.`;

      const interpretation = await callInterpretApi(composed);
      if (!interpretation) {
        await speakResponse('Unable to verify landmark wording. Please repeat it or say cancel.');
        return;
      }

      const lmObs = interpretation.observations.find(
        (o): o is Extract<VoiceInterpretationResult['observations'][number], { kind: 'PROXIMAL_LANDMARK' }> =>
          o.kind === 'PROXIMAL_LANDMARK'
      );
      const hasTurn = interpretation.observations.some((o) => o.kind === 'ROUTE_MANEUVER');
      const { hasPersistableContent } = summarizeObservationsForVoice(interpretation.observations);
      if (!hasPersistableContent) {
        await speakResponse(
          'Landmark details were unclear. Describe the landmark and any turn, or say cancel.'
        );
        return;
      }

      // Ask for directions once only when rider gave just a bare landmark name with no turn or note yet
      if (!cleanDirs && !hasTurn && !rawDirectTranscript) {
        const askDir: PendingAssistantDialog = {
          kind: 'AWAITING_LANDMARK_DIRECTIONS',
          capture,
          landmarkName: lmObs?.canonicalEnglishName ?? cleanName,
          contextKey,
          contextEpoch,
        };
        pendingRef.current = askDir;
        setPendingDialog(askDir);
        setStatus('WAITING_CONFIRMATION');
        await speakResponse(
          `Any directions after ${lmObs?.canonicalEnglishName ?? cleanName}? Or say save.`
        );
        return;
      }

      await commitContributionDirect({
        mode: 'LANDMARK',
        capture,
        rawTranscript: composed,
        sourceType,
        label: lmObs?.canonicalEnglishName ?? cleanName,
        successMessage: 'Landmark saved.',
      });
    },
    [callInterpretApi, commitContributionDirect, contextEpoch, contextKey, speakResponse]
  );

  const stageEntranceForConfirmation = useCallback(
    async (
      capture: ActiveCaptureUiState,
      descriptionText: string,
      sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API',
      _allowSideFollowUp = false
    ) => {
      const cleanDesc = descriptionText.trim();
      const interpretation = await callInterpretApi(cleanDesc);
      if (!interpretation) {
        await speakResponse('Unable to process destination details. Describe the house or entrance again.');
        return;
      }

      const entranceObs = interpretation.observations.find(
        (o): o is Extract<VoiceInterpretationResult['observations'][number], { kind: 'BUILDING_ENTRANCE' }> =>
          o.kind === 'BUILDING_ENTRANCE'
      );
      const hasUnit = interpretation.observations.some((o) => o.kind === 'UNIT_ACCESS');
      const hasAmbiguous = interpretation.observations.some((o) => o.kind === 'AMBIGUOUS');
      const { summary, hasPersistableContent } = summarizeObservationsForVoice(
        interpretation.observations
      );
      if (hasAmbiguous || (!entranceObs && !hasUnit) || !hasPersistableContent) {
        await speakResponse(
          'Please describe the house colour, gate, or nearby landmark, or say cancel.'
        );
        return;
      }

      // Direct save without redundant confirmation once destination description is clear & valid
      await commitContributionDirect({
        mode: 'ENTRANCE',
        capture,
        rawTranscript: cleanDesc,
        sourceType,
        label: entranceObs?.accessNote ?? summary,
        successMessage: 'Destination details saved.',
      });
    },
    [callInterpretApi, commitContributionDirect, speakResponse]
  );

  const cancelPendingInteractions = useCallback(
    (announce = false) => {
      const hadDialog = Boolean(pendingRef.current);
      const hadCall = Boolean(callRef.current?.active);
      setPendingDialog(null);
      pendingRef.current = null;
      setSimulatedCall(null);
      callRef.current = null;
      onCancelVoiceCapture();
      setStatus(computeIdleOrDialogStatus());
      if (announce) {
        void speakResponse(
          hadCall ? 'Call ended.' : hadDialog ? 'Cancelled.' : 'Nothing to cancel.'
        );
      }
    },
    [computeIdleOrDialogStatus, onCancelVoiceCapture, speakResponse]
  );

  const toggleAssistantListening = useCallback(() => {
    if (enabledRef.current) {
      enabledRef.current = false;
      setEnabled(false);
      stopRecognitionSafely();
      setInterimHeard('');
      bargeInStatusRef.current = 'PAUSED';
      setStatus(unavailableRef.current ? 'UNAVAILABLE' : 'PAUSED');
      setStatusDetail('Voice assistant paused.');
      emitVoiceDiagnostics();
      return;
    }

    onUnlockAudio();
    unavailableRef.current = false;
    setStatusDetail(null);
    enabledRef.current = true;
    setEnabled(true);
    bargeInStatusRef.current = 'HANDS_FREE_READY';
    startRecognitionSafely();
    emitVoiceDiagnostics();
  }, [emitVoiceDiagnostics, onUnlockAudio, startRecognitionSafely, stopRecognitionSafely]);

  const toggleAmbientMonitor = useCallback(() => {
    setExperimentalAutoTraffic((prev) => {
      const next = !prev;
      experimentalAutoTrafficRef.current = next;
      setAmbientMonitorActive(next);
      if (next) {
        onUnlockAudio();
      }
      emitVoiceDiagnostics();
      return next;
    });
  }, [emitVoiceDiagnostics, onUnlockAudio]);

  const commitConfirmedContribution = useCallback(
    async (dialog: Extract<PendingAssistantDialog, { kind: 'CONFIRM_CONTRIBUTION' }>) => {
      const result = await onCommitVoiceContribution({
        capture: dialog.capture,
        rawTranscript: dialog.rawTranscript,
        sourceType: dialog.sourceType,
      });

      if (!result.ok) {
        pendingRef.current = null;
        setPendingDialog(null);
        setStatus(computeIdleOrDialogStatus());
        await speakResponse(result.error ?? 'Could not save observation.');
        return;
      }

      if (result.status === 'NEEDS_CLARIFICATION') {
        const backTo: PendingAssistantDialog =
          dialog.contributionMode === 'ENTRANCE'
            ? {
              kind: 'AWAITING_ENTRANCE_DESCRIPTION',
              capture: dialog.capture,
              contextKey,
              contextEpoch,
            }
            : {
              kind: 'AWAITING_LANDMARK_DIRECTIONS',
              capture: dialog.capture,
              landmarkName: dialog.landmarkName ?? 'Landmark',
              contextKey,
              contextEpoch,
            };
        pendingRef.current = backTo;
        setPendingDialog(backTo);
        setStatus(computeIdleOrDialogStatus());
        await speakResponse(result.clarificationPrompt ?? 'Please clarify your directions.');
        return;
      }

      if (result.contributionId) {
        const savedInfo: LastSavedContributionInfo = {
          contributionId: result.contributionId,
          mode: dialog.contributionMode,
          label: dialog.landmarkName ?? dialog.rawTranscript,
          orderId: activeOrder?.id ?? '',
          savedAt: Date.now(),
        };
        lastSavedRef.current = savedInfo;
        setLastSavedContribution(savedInfo);
      }

      pendingRef.current = null;
      setPendingDialog(null);
      setStatus(computeIdleOrDialogStatus());
      await speakResponse(
        dialog.contributionMode === 'ENTRANCE' ? 'Destination details saved.' : 'Landmark saved.'
      );
    },
    [activeOrder?.id, computeIdleOrDialogStatus, contextEpoch, contextKey, onCommitVoiceContribution, speakResponse]
  );

  const undoLastContribution = useCallback(
    async (speakFeedback = true) => {
      if (!onUndoLastContribution) {
        if (speakFeedback) await speakResponse('Undo is not available right now.');
        return { ok: false, message: 'Undo handler unavailable.' };
      }
      const targetId = lastSavedRef.current?.contributionId ?? null;
      const prevMode = lastSavedRef.current?.mode;
      const res = await onUndoLastContribution({ contributionId: targetId });
      if (res.ok && res.undone) {
        lastSavedRef.current = null;
        setLastSavedContribution(null);
        setPendingDialog(null);
        pendingRef.current = null;
        const msg =
          prevMode === 'ENTRANCE'
            ? 'Undid last destination details.'
            : prevMode === 'LANDMARK'
              ? 'Undid last landmark.'
              : res.message;
        if (speakFeedback) await speakResponse(msg);
        return { ok: true, undone: true, message: msg };
      }
      if (speakFeedback) await speakResponse(res.message);
      return res;
    },
    [onUndoLastContribution, speakResponse]
  );

  const processTranscript = useCallback(
    async (
      raw: string,
      sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API',
      alternativesOverride?: RecognitionCandidate[]
    ) => {
      const trimmedInput = raw.trim();
      if (!trimmedInput) return;

      // Avoid silently dropping commands forever if a previous turn stalled past 12s without audio
      if (inFlightProcessRef.current) {
        const stuckMs = Date.now() - processStartedAtRef.current;
        if (stuckMs > 12000 && !playbackController.isActivelyPlaying()) {
          inFlightProcessRef.current = false;
          processSeqRef.current += 1;
          emitVoiceDiagnostics({
            recoveryCount: voiceDiagSnapshotRef.current.recoveryCount + 1,
            lastRecoveryReason: 'Cleared stalled processing lock before new utterance',
          });
        } else {
          return;
        }
      }

      const myProcSeq = ++processSeqRef.current;
      const procStartPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      inFlightProcessRef.current = true;
      processStartedAtRef.current = Date.now();
      setLastHeard(trimmedInput);
      setStatus('UNDERSTANDING');

      const snapshotCtxKey = contextKey;
      const snapshotEpoch = contextEpoch;

      try {
        const currentDialog = pendingRef.current;
        const candidateInputs: RecognitionCandidate[] =
          alternativesOverride && alternativesOverride.length > 0
            ? alternativesOverride
            : [{ transcript: trimmedInput, confidence: 0.9 }];

        // Fast synchronous local YES/NO path when a confirmation dialog is active (never hits Gemini/remote NLU)
        const quickConfirmReply =
          currentDialog &&
          ['CONFIRM_PARKING', 'CONFIRM_COMPLETE_DELIVERY', 'CONFIRM_CONTRIBUTION', 'AWAITING_COMMAND_CLARIFICATION', 'AWAITING_LANDMARK_DIRECTIONS'].includes(
            currentDialog.kind
          )
            ? parseConfirmationReply(trimmedInput)
            : null;

        const evalRes =
          quickConfirmReply !== null
            ? {
                chosenTranscript: trimmedInput,
                alternativesConsidered: candidateInputs,
                normalizedTranscript: normalizeEchoToken(trimmedInput),
                intent: (quickConfirmReply === 'YES'
                  ? { type: 'CONFIRM_YES' }
                  : { type: 'CONFIRM_NO' }) as VoiceCommandIntent,
                confidenceBand: 'HIGH' as const,
                similarityScore: 1,
                closestCommandId: quickConfirmReply === 'YES' ? 'CONFIRM_YES' : 'CONFIRM_NO',
                closestCommandLabel: quickConfirmReply === 'YES' ? 'confirm yes' : 'decline no',
                clarificationQuestion: null,
                rejectionReason: null,
              }
            : classifyVoiceCandidates(candidateInputs, {
                pendingDialogKind: currentDialog?.kind ?? null,
                orderStatus: activeOrder?.status ?? null,
                safetyState: safetyRef.current,
                trafficMode: trafficStateRef.current === 'TRAFFIC_NOISE_MODE',
                isGpsPlaying,
              });
        const classifyElapsedMs = Math.max(
          0,
          Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - procStartPerf)
        );

        const trimmed = evalRes.chosenTranscript || trimmedInput;
        if (trimmed !== trimmedInput) {
          setLastHeard(trimmed);
        }

        let intent: VoiceCommandIntent = evalRes.intent;
        let dialog: PendingAssistantDialog = currentDialog;

        emitVoiceDiagnostics({
          rawTranscript: trimmedInput,
          alternatives: evalRes.alternativesConsidered,
          normalizedTranscript: evalRes.normalizedTranscript,
          matchedCommand:
            evalRes.closestCommandId ?? (intent.type !== 'UNRECOGNIZED_COMMAND' ? intent.type : null),
          similarityScore: evalRes.similarityScore,
          confidenceBand: evalRes.confidenceBand,
          rejectionReason: evalRes.rejectionReason,
        });

        // Confidence-based clarification when a noisy transcript resembles a command at medium confidence
        if (evalRes.confidenceBand === 'MEDIUM' && evalRes.clarificationQuestion) {
          const askClarify: PendingAssistantDialog = {
            kind: 'AWAITING_COMMAND_CLARIFICATION',
            suggestedIntent: evalRes.intent,
            humanLabel: evalRes.closestCommandLabel ?? 'that command',
            originalTranscript: trimmed,
            previousDialog: currentDialog,
            contextKey: snapshotCtxKey,
            contextEpoch: snapshotEpoch,
          };
          pendingRef.current = askClarify;
          setPendingDialog(askClarify);
          setStatus('WAITING_CONFIRMATION');
          setStatusDetail(evalRes.clarificationQuestion);
          await speakResponse(evalRes.clarificationQuestion);
          return;
        }

        // Resolve active medium-confidence clarification BEFORE main routing
        if (
          dialog?.kind === 'AWAITING_COMMAND_CLARIFICATION' &&
          dialog.contextKey === snapshotCtxKey &&
          dialog.contextEpoch === snapshotEpoch
        ) {
          if (intent.type === 'REPEAT_INSTRUCTION') {
            await speakResponse(`Did you mean ${dialog.humanLabel}? Say yes or no.`);
            return;
          }
          if (intent.type === 'CONFIRM_NO' || intent.type === 'CANCEL') {
            pendingRef.current = dialog.previousDialog;
            setPendingDialog(dialog.previousDialog);
            setStatusDetail('Cancelled suggestion — ready when you are.');
            await speakResponse('Okay, try again.');
            return;
          }
          if (intent.type === 'CONFIRM_YES') {
            const resolvedPrev = dialog.previousDialog;
            const resolvedIntent = dialog.suggestedIntent;
            pendingRef.current = resolvedPrev;
            setPendingDialog(resolvedPrev);
            dialog = resolvedPrev;
            intent = resolvedIntent;
          } else if (intent.type !== 'UNRECOGNIZED_COMMAND') {
            // Rider gave a clear fresh command directly -> pop clarification and run new command
            pendingRef.current = dialog.previousDialog;
            setPendingDialog(dialog.previousDialog);
            dialog = dialog.previousDialog;
          } else {
            await speakResponse(`Please say yes to ${dialog.humanLabel}, or no to cancel.`);
            return;
          }
        }

        // Global priority controls always allowed
        if (intent.type === 'STOP_LISTENING') {
          enabledRef.current = false;
          setEnabled(false);
          stopRecognitionSafely();
          setPendingDialog(null);
          pendingRef.current = null;
          onCancelVoiceCapture();
          setStatus('PAUSED');
          setStatusDetail('Voice recognition paused by command.');
          await speakResponse('Voice assistant paused.');
          return;
        }

        if (intent.type === 'END_CALL') {
          if (callRef.current?.active) {
            setSimulatedCall(null);
            callRef.current = null;
            await speakResponse('Call ended.');
          } else {
            await speakResponse('No customer call is active.');
          }
          return;
        }

        if (intent.type === 'CANCEL') {
          cancelPendingInteractions(true);
          return;
        }

        if (intent.type === 'TRAFFIC_CLEAR') {
          await clearTrafficMode();
          return;
        }

        if (intent.type === 'TRAFFIC_AHEAD') {
          activateManualTraffic('AHEAD', false);
          setStatusDetail('Traffic ahead reported — quiet voice mode active.');
          await speakResponse('Traffic ahead noted. Switching to quiet voice mode.');
          return;
        }

        if (intent.type === 'TRAFFIC_STOP') {
          const res = await onEnterTrafficStop();
          activateManualTraffic('STUCK', res.ok);
          setStatusDetail('Stuck in traffic — navigation paused.');
          await speakResponse(
            res.ok
              ? 'Navigation paused. Traffic stop recorded.'
              : res.error ?? 'Could not record traffic stop.'
          );
          return;
        }

        // During active traffic noise mode, suspend complex conversational turns and ignore ambient noise mishears
        if (trafficStateRef.current === 'TRAFFIC_NOISE_MODE') {
          const allowedInTrafficNoise =
            intent.type === 'PAUSE_NAVIGATION' ||
            intent.type === 'PARK_VEHICLE' ||
            intent.type === 'CONFIRM_PARKED' ||
            intent.type === 'WHERE_TO_TURN' ||
            intent.type === 'NEXT_LANDMARK' ||
            intent.type === 'HOW_FAR' ||
            intent.type === 'WHICH_SIDE_ENTRANCE' ||
            intent.type === 'AM_I_ON_ROUTE' ||
            intent.type === 'WHAT_NEXT' ||
            intent.type === 'REPEAT_INSTRUCTION' ||
            intent.type === 'NAVIGATE_WEB' ||
            ((intent.type === 'CONFIRM_YES' ||
              intent.type === 'CONFIRM_NO' ||
              intent.type === 'CORRECTION_REQUEST') &&
              Boolean(pendingRef.current));

          if (!allowedInTrafficNoise) {
            if (intent.type === 'UNRECOGNIZED_COMMAND' && sourceType === 'WEB_SPEECH_API') {
              // Drop ambient traffic misrecognitions silently without speaking chatter
              return;
            }
            if (
              sourceType === 'WISPR_FLOW_DICTATION' ||
              intent.type === 'START_LANDMARK_CONTRIBUTION' ||
              intent.type === 'START_ENTRANCE_CONTRIBUTION'
            ) {
              setLastReply('Traffic noise mode active. Pausing non-essential conversation until traffic clears.');
            }
            return;
          }
        }

        // Handle Repeat immediately while preserving active dialog or current GPS navigation context
        if (intent.type === 'REPEAT_INSTRUCTION') {
          if (dialog && dialog.contextKey === snapshotCtxKey && dialog.contextEpoch === snapshotEpoch) {
            let promptToRepeat = lastReplyRef.current ?? 'Please respond to the current prompt or say cancel.';
            if (dialog.kind === 'CONFIRM_PARKING') {
              promptToRepeat = 'Are you safely parked? Say yes or cancel.';
            } else if (dialog.kind === 'CONFIRM_COMPLETE_DELIVERY') {
              promptToRepeat = `Confirm completing delivery ${dialog.externalOrderId}. Say yes to confirm or cancel.`;
            } else if (dialog.kind === 'AWAITING_LANDMARK_NAME') {
              promptToRepeat = 'Describe the landmark.';
            } else if (dialog.kind === 'AWAITING_LANDMARK_DIRECTIONS') {
              promptToRepeat = `Any directions after ${dialog.landmarkName}? Or say save.`;
            } else if (dialog.kind === 'AWAITING_ENTRANCE_DESCRIPTION') {
              promptToRepeat = 'Describe the house.';
            } else if (dialog.kind === 'AWAITING_CORRECTION_TARGET') {
              promptToRepeat = 'Would you like to change the name or directions?';
            } else if (dialog.kind === 'CONFIRM_CONTRIBUTION') {
              promptToRepeat = dialog.summaryPrompt;
            } else if (dialog.kind === 'AWAITING_COMMAND_CLARIFICATION') {
              promptToRepeat = `Did you mean ${dialog.humanLabel}? Say yes or no.`;
            }
            await speakResponse(promptToRepeat);
            return;
          }
          if (!activeOrder || !['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)) {
            await speakResponse('No active navigation instruction to repeat yet.');
            return;
          }
          const currentMsg = describeCurrentNavigationInstruction({
            orderStatus: activeOrder.status,
            navState: lastTick?.navState ?? null,
            safetyState: safetyRef.current,
            lang: partnerLang,
            upcomingTurn: routePosition?.upcomingTurn ?? null,
            roadName: routePosition?.roadName,
            remainingRouteM: routePosition?.remainingRouteM,
            observedEntranceDesc: observedEntrance?.description,
          });
          await speakResponse(currentMsg, partnerLang);
          return;
        }

        // Prevent resuming movement during any unfinished contribution/confirmation dialog
        if (dialog && dialog.contextKey === snapshotCtxKey && dialog.contextEpoch === snapshotEpoch) {
          if (intent.type === 'RESUME_NAVIGATION' || intent.type === 'START_MOVING') {
            await speakResponse(
              'Complete or cancel the current interaction before resuming movement.'
            );
            return;
          }

          // 1. Two-step Parking Confirmation (when only intention to park was stated)
          if (dialog.kind === 'CONFIRM_PARKING') {
            const dupKey = `CONFIRM_PARKING:${snapshotCtxKey}:${snapshotEpoch}`;
            if (intent.type === 'CONFIRM_YES' || intent.type === 'CONFIRM_PARKED') {
              const nowMs = Date.now();
              if (
                lastConfirmedDialogRef.current?.key === dupKey &&
                nowMs - lastConfirmedDialogRef.current.at < 2000
              ) {
                return;
              }
              lastConfirmedDialogRef.current = { key: dupKey, at: nowMs };
              setStatusDetail('Confirming safe parking…');
              const actionStartPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
              const res = await onConfirmParkedState();
              const actionMs = Math.max(
                0,
                Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - actionStartPerf)
              );
              pendingRef.current = null;
              setPendingDialog(null);
              const ackStartPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
              const speakPromise = speakResponse(
                res.ok ? 'Parked.' : res.error ?? 'Could not confirm parking.'
              );
              const totalMs = Math.max(
                0,
                Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - procStartPerf)
              );
              emitVoiceDiagnostics({
                confirmationLatencyMs: totalMs,
                confirmationLatencyBreakdown: `Classify:${classifyElapsedMs}ms · Action:${actionMs}ms · Ack:${Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - ackStartPerf))}ms`,
              });
              await speakPromise;
              return;
            }
            if (intent.type === 'CONFIRM_NO') {
              pendingRef.current = null;
              setPendingDialog(null);
              await speakResponse('Cancelled.');
              return;
            }
            await maybeClarifyDialog(
              'CONFIRM_PARKING',
              'Are you safely parked? Say yes or cancel.',
              sourceType
            );
            return;
          }

          // 2. Delivery Completion Confirmation
          if (dialog.kind === 'CONFIRM_COMPLETE_DELIVERY') {
            const dupKey = `CONFIRM_COMPLETE_DELIVERY:${dialog.orderId}:${snapshotEpoch}`;
            if (intent.type === 'CONFIRM_YES') {
              const nowMs = Date.now();
              if (
                lastConfirmedDialogRef.current?.key === dupKey &&
                nowMs - lastConfirmedDialogRef.current.at < 2000
              ) {
                return;
              }
              lastConfirmedDialogRef.current = { key: dupKey, at: nowMs };
              setStatusDetail('Completing delivery…');
              pendingRef.current = null;
              setPendingDialog(null);
              const actionStartPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
              const res = await onTriggerLifecycle(dialog.orderId, 'DELIVERY_COMPLETED');
              const actionMs = Math.max(
                0,
                Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - actionStartPerf)
              );
              const totalMs = Math.max(
                0,
                Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - procStartPerf)
              );
              emitVoiceDiagnostics({
                confirmationLatencyMs: totalMs,
                confirmationLatencyBreakdown: `Classify:${classifyElapsedMs}ms · Action:${actionMs}ms`,
              });
              await speakResponse(
                res.ok ? 'Saved. Delivery completed.' : res.error ?? 'Could not complete delivery.'
              );
              return;
            }
            if (intent.type === 'CONFIRM_NO') {
              pendingRef.current = null;
              setPendingDialog(null);
              await speakResponse('Cancelled.');
              return;
            }
            await maybeClarifyDialog(
              `CONFIRM_COMPLETE_DELIVERY:${dialog.orderId}`,
              'Complete delivery? Say yes or cancel.',
              sourceType
            );
            return;
          }

          // 3. Landmark Step 1 — Name or complete landmark + directions (saves directly when complete)
          if (dialog.kind === 'AWAITING_LANDMARK_NAME') {
            if (safetyRef.current !== 'SAFELY_PARKED') {
              cancelPendingInteractions(false);
              await speakResponse('Park safely first to save a landmark.');
              return;
            }
            const cleanName = trimmed
              .replace(/^(?:it is|its|it's|here is|this is|call it|name it|named)\s+/i, '')
              .replace(/[.,!?]+$/g, '')
              .trim();
            if (!cleanName || cleanName.length < 2) {
              await speakResponse('Please describe the landmark name or turn clearly.');
              return;
            }

            // Interpret the full utterance as a single natural landmark + directions statement
            const directCandidate = `Here is ${trimmed}`;
            const testInterp = await callInterpretApi(directCandidate);
            const lmObs = testInterp?.observations.find(
              (o): o is Extract<VoiceInterpretationResult['observations'][number], { kind: 'PROXIMAL_LANDMARK' }> =>
                o.kind === 'PROXIMAL_LANDMARK'
            );
            const hasTurnObs = Boolean(
              testInterp?.observations.some((o) => o.kind === 'ROUTE_MANEUVER')
            );

            if (hasTurnObs && lmObs) {
              await commitContributionDirect({
                mode: 'LANDMARK',
                capture: dialog.capture,
                rawTranscript: directCandidate,
                sourceType,
                label: lmObs.canonicalEnglishName,
                successMessage: 'Landmark saved.',
              });
              return;
            }

            const chosenName = lmObs?.canonicalEnglishName ?? cleanName;
            if (dialog.directionsText) {
              await commitContributionDirect({
                mode: 'LANDMARK',
                capture: dialog.capture,
                rawTranscript: `Here is ${chosenName}. ${dialog.directionsText}`,
                sourceType,
                label: chosenName,
                successMessage: 'Landmark saved.',
              });
              return;
            }

            const nextStep: PendingAssistantDialog = {
              kind: 'AWAITING_LANDMARK_DIRECTIONS',
              capture: dialog.capture,
              landmarkName: chosenName,
              contextKey: snapshotCtxKey,
              contextEpoch: snapshotEpoch,
            };
            pendingRef.current = nextStep;
            setPendingDialog(nextStep);
            await speakResponse(
              `Any turn directions after ${chosenName}? Or say save.`
            );
            return;
          }

          // 4. Landmark Step 2 — Directions or Skip/Save directly
          if (dialog.kind === 'AWAITING_LANDMARK_DIRECTIONS') {
            if (safetyRef.current !== 'SAFELY_PARKED') {
              cancelPendingInteractions(false);
              await speakResponse('Park safely first to continue.');
              return;
            }
            if (intent.type === 'CORRECTION_REQUEST') {
              if (intent.field === 'NAME' && intent.newValue) {
                const updated: PendingAssistantDialog = { ...dialog, landmarkName: intent.newValue };
                pendingRef.current = updated;
                setPendingDialog(updated);
                await speakResponse(
                  `Updated name to ${intent.newValue}. Any directions, or say save?`
                );
                return;
              }
              const askName: PendingAssistantDialog = {
                kind: 'AWAITING_LANDMARK_NAME',
                capture: dialog.capture,
                contextKey: snapshotCtxKey,
                contextEpoch: snapshotEpoch,
              };
              pendingRef.current = askName;
              setPendingDialog(askName);
              await speakResponse('Describe the landmark.');
              return;
            }
            const dirText =
              intent.type === 'CONFIRM_NO' ||
              intent.type === 'CONFIRM_YES' ||
              /\b(save|just save|skip|none|no directions)\b/i.test(trimmed)
                ? undefined
                : trimmed;
            await commitContributionDirect({
              mode: 'LANDMARK',
              capture: dialog.capture,
              rawTranscript: dirText
                ? `Here is ${dialog.landmarkName}. ${dirText}`
                : `Here is ${dialog.landmarkName}.`,
              sourceType,
              label: dialog.landmarkName,
              successMessage: 'Landmark saved.',
            });
            return;
          }

          // 5. Entrance / Destination Visual Description
          if (dialog.kind === 'AWAITING_ENTRANCE_DESCRIPTION') {
            if (safetyRef.current !== 'SAFELY_PARKED') {
              cancelPendingInteractions(false);
              await speakResponse('Park safely first to record destination details.');
              return;
            }
            await stageEntranceForConfirmation(dialog.capture, trimmed, sourceType, true);
            return;
          }

          // 5b. Side-of-road follow-up during destination description
          if (dialog.kind === 'AWAITING_ENTRANCE_SIDE') {
            if (safetyRef.current !== 'SAFELY_PARKED') {
              cancelPendingInteractions(false);
              await speakResponse('Park safely first to record destination details.');
              return;
            }
            if (intent.type === 'CORRECTION_REQUEST') {
              const correctedDraft = applyDestinationAttributeCorrection(
                dialog.draftDescription,
                trimmed
              );
              await stageEntranceForConfirmation(dialog.capture, correctedDraft, sourceType, true);
              return;
            }
            const confReply = parseConfirmationReply(trimmed);
            if (
              intent.type === 'CONFIRM_NO' ||
              intent.type === 'CONFIRM_YES' ||
              confReply !== null ||
              /\b(?:skip|not sure|dont know|don't know)\b/i.test(trimmed)
            ) {
              await stageEntranceForConfirmation(
                dialog.capture,
                dialog.draftDescription,
                sourceType,
                false
              );
              return;
            }
            const combined = `${dialog.draftDescription.replace(/[.!?]+$/, '')}. Entrance is on the ${trimmed}`;
            await stageEntranceForConfirmation(dialog.capture, combined, sourceType, false);
            return;
          }

          // 6. Correction Target Choice
          if (dialog.kind === 'AWAITING_CORRECTION_TARGET') {
            if (intent.type === 'CORRECTION_REQUEST' && intent.field === 'NAME' && intent.newValue) {
              await stageLandmarkForConfirmation(
                dialog.capture,
                intent.newValue,
                dialog.directionsText,
                sourceType
              );
              return;
            }
            if (/\bname\b/i.test(trimmed)) {
              const askName: PendingAssistantDialog = {
                kind: 'AWAITING_LANDMARK_NAME',
                capture: dialog.capture,
                directionsText: dialog.directionsText,
                contextKey: snapshotCtxKey,
                contextEpoch: snapshotEpoch,
              };
              pendingRef.current = askName;
              setPendingDialog(askName);
              await speakResponse("What should the landmark's name be?");
              return;
            }
            if (/\b(direction|directions|turn)\b/i.test(trimmed)) {
              const askDir: PendingAssistantDialog = {
                kind: 'AWAITING_LANDMARK_DIRECTIONS',
                capture: dialog.capture,
                landmarkName: dialog.landmarkName ?? 'Landmark',
                contextKey: snapshotCtxKey,
                contextEpoch: snapshotEpoch,
              };
              pendingRef.current = askDir;
              setPendingDialog(askDir);
              await speakResponse(`What directions would you like after ${dialog.landmarkName ?? 'the landmark'}?`);
              return;
            }
            if (dialog.contributionMode === 'ENTRANCE') {
              const askEnt: PendingAssistantDialog = {
                kind: 'AWAITING_ENTRANCE_DESCRIPTION',
                capture: dialog.capture,
                contextKey: snapshotCtxKey,
                contextEpoch: snapshotEpoch,
              };
              pendingRef.current = askEnt;
              setPendingDialog(askEnt);
              await speakResponse('Describe the updated destination details.');
              return;
            }
            // Treat as direct updated description
            await stageLandmarkForConfirmation(
              dialog.capture,
              dialog.landmarkName ?? trimmed,
              dialog.landmarkName ? trimmed : undefined,
              sourceType
            );
            return;
          }

          // 7. Contribution Save Confirmation & Natural Attribute Corrections
          if (dialog.kind === 'CONFIRM_CONTRIBUTION') {
            if (intent.type === 'CONFIRM_YES') {
              await commitConfirmedContribution(dialog);
              return;
            }
            if (intent.type === 'CORRECTION_REQUEST') {
              if (dialog.contributionMode === 'ENTRANCE') {
                if (intent.newValue || intent.attributeHint) {
                  const updatedDraft = applyDestinationAttributeCorrection(
                    dialog.rawTranscript,
                    trimmed
                  );
                  await stageEntranceForConfirmation(dialog.capture, updatedDraft, sourceType, false);
                } else {
                  const askEnt: PendingAssistantDialog = {
                    kind: 'AWAITING_ENTRANCE_DESCRIPTION',
                    capture: dialog.capture,
                    contextKey: snapshotCtxKey,
                    contextEpoch: snapshotEpoch,
                  };
                  pendingRef.current = askEnt;
                  setPendingDialog(askEnt);
                  await speakResponse('Describe the updated destination details.');
                }
                return;
              }
              if (intent.field === 'NAME' && intent.newValue) {
                await stageLandmarkForConfirmation(
                  dialog.capture,
                  intent.newValue,
                  dialog.directionsText,
                  sourceType
                );
                return;
              }
              if (intent.field === 'NAME') {
                const askName: PendingAssistantDialog = {
                  kind: 'AWAITING_LANDMARK_NAME',
                  capture: dialog.capture,
                  directionsText: dialog.directionsText,
                  contextKey: snapshotCtxKey,
                  contextEpoch: snapshotEpoch,
                };
                pendingRef.current = askName;
                setPendingDialog(askName);
                await speakResponse("What should the landmark's name be?");
                return;
              }
              if (intent.field === 'DIRECTIONS' && intent.newValue) {
                await stageLandmarkForConfirmation(
                  dialog.capture,
                  dialog.landmarkName ?? 'Landmark',
                  intent.newValue,
                  sourceType
                );
                return;
              }
              if (intent.field === 'DIRECTIONS') {
                const askDir: PendingAssistantDialog = {
                  kind: 'AWAITING_LANDMARK_DIRECTIONS',
                  capture: dialog.capture,
                  landmarkName: dialog.landmarkName ?? 'Landmark',
                  contextKey: snapshotCtxKey,
                  contextEpoch: snapshotEpoch,
                };
                pendingRef.current = askDir;
                setPendingDialog(askDir);
                await speakResponse(`Say the new directions for ${dialog.landmarkName ?? 'this landmark'}.`);
                return;
              }
              const askTarget: PendingAssistantDialog = {
                kind: 'AWAITING_CORRECTION_TARGET',
                capture: dialog.capture,
                contributionMode: dialog.contributionMode,
                landmarkName: dialog.landmarkName,
                directionsText: dialog.directionsText,
                contextKey: snapshotCtxKey,
                contextEpoch: snapshotEpoch,
              };
              pendingRef.current = askTarget;
              setPendingDialog(askTarget);
              await speakResponse('Would you like to change the name or directions?');
              return;
            }
            if (intent.type === 'CONFIRM_NO') {
              if (dialog.contributionMode === 'ENTRANCE') {
                const askEnt: PendingAssistantDialog = {
                  kind: 'AWAITING_ENTRANCE_DESCRIPTION',
                  capture: dialog.capture,
                  contextKey: snapshotCtxKey,
                  contextEpoch: snapshotEpoch,
                };
                pendingRef.current = askEnt;
                setPendingDialog(askEnt);
                await speakResponse('Okay, describe the house or entrance again, or say cancel.');
              } else {
                const askTarget: PendingAssistantDialog = {
                  kind: 'AWAITING_CORRECTION_TARGET',
                  capture: dialog.capture,
                  contributionMode: 'LANDMARK',
                  landmarkName: dialog.landmarkName,
                  directionsText: dialog.directionsText,
                  contextKey: snapshotCtxKey,
                  contextEpoch: snapshotEpoch,
                };
                pendingRef.current = askTarget;
                setPendingDialog(askTarget);
                await speakResponse('Okay, what should we change — name, directions, or say cancel?');
              }
              return;
            }

            // Re-stage only if the rider clearly spoke new descriptive details; otherwise ask cleanly
            if (
              dialog.contributionMode === 'ENTRANCE' &&
              /\b(?:house|building|gate|door|entrance|left|right|front|back|temple|floor|storey|nameboard|yellow|white|black|brown|blue|red|green)\b/i.test(
                trimmed
              )
            ) {
              await stageEntranceForConfirmation(dialog.capture, trimmed, sourceType, false);
              return;
            }
            await maybeClarifyDialog(
              `CONFIRM_CONTRIBUTION:${dialog.capture.captureId}`,
              'Say yes to save, no to edit, or cancel.',
              sourceType
            );
            return;
          }
        }

        // ── Standalone Navigation, GPS, Safety, Lifecycle & Question Intents ──
        switch (intent.type) {
          case 'NAVIGATE_WEB': {
            onNavigateWebsite?.(intent.target, intent.label, trimmed);
            const confirmMsg =
              intent.target === 'TOP'
                ? 'Back to start.'
                : intent.target === 'MAP'
                  ? 'Showing map.'
                  : intent.target === 'LANDMARKS'
                    ? 'Showing shared landmarks.'
                    : intent.target === 'CONTROLS'
                      ? 'Showing controls.'
                      : 'Voice companion focused.';
            await speakResponse(confirmMsg);
            return;
          }

          case 'START_DELIVERY': {
            if (!activeOrder) {
              await speakResponse('No delivery order selected.');
              return;
            }
            if (activeOrder.status === 'STOP_ACTIVATED') {
              const gps = await onControlGps('START');
              if (!gps.ok) {
                await speakResponse(gps.message);
              } else {
                setLastReply(gps.message);
                setStatusDetail('Route guidance active.');
              }
              return;
            }
            if (!['ASSIGNED', 'ITEM_COLLECTED'].includes(activeOrder.status)) {
              await speakResponse(
                `Cannot start delivery while order is ${activeOrder.status.toLowerCase().replace(/_/g, ' ')}.`
              );
              return;
            }
            const res = await onStartDeliveryAndMove(activeOrder.id);
            if (!res.ok) {
              await speakResponse(res.error ?? 'Could not start delivery.');
            } else {
              // Live route orientation / straight-road guidance speaks immediately from navigation tick
              setLastReply('Starting navigation.');
              setStatusDetail('Route guidance active.');
            }
            return;
          }

          case 'START_MOVING': {
            if (!activeOrder) {
              await speakResponse('No delivery order selected.');
              return;
            }
            if (['ASSIGNED', 'ITEM_COLLECTED'].includes(activeOrder.status)) {
              const res = await onStartDeliveryAndMove(activeOrder.id);
              if (!res.ok) {
                await speakResponse(res.error ?? 'Could not start movement.');
              } else {
                setLastReply('Starting navigation.');
                setStatusDetail('Route guidance active.');
              }
              return;
            }
            const gps = await onControlGps('START');
            if (!gps.ok) {
              await speakResponse(gps.message);
            } else {
              setLastReply(gps.message);
              setStatusDetail('Route guidance active.');
            }
            return;
          }

          case 'PAUSE_NAVIGATION': {
            clearTrafficGpsPauseFlag();
            const gps = await onControlGps('PAUSE');
            await speakResponse(gps.message);
            return;
          }

          case 'RESUME_NAVIGATION': {
            clearTrafficGpsPauseFlag();
            if (activeOrder && ['ASSIGNED', 'ITEM_COLLECTED'].includes(activeOrder.status)) {
              const res = await onStartDeliveryAndMove(activeOrder.id);
              if (!res.ok) {
                await speakResponse(res.error ?? 'Could not start movement.');
              } else {
                setLastReply('Starting navigation.');
                setStatusDetail('Route guidance active.');
              }
              return;
            }
            const gps = await onControlGps('RESUME');
            if (!gps.ok) {
              await speakResponse(gps.message);
            } else {
              setLastReply(gps.message);
              setStatusDetail('Resuming route guidance.');
            }
            return;
          }

          case 'SLOW_DOWN': {
            const gps = await onControlGps('SLOW_DOWN');
            await speakResponse(gps.message);
            return;
          }

          case 'SPEED_UP': {
            const gps = await onControlGps('SPEED_UP');
            await speakResponse(gps.message);
            return;
          }

          case 'PARK_VEHICLE': {
            clearTrafficGpsPauseFlag();
            await onBeginParkingStop();
            const confirmPark: PendingAssistantDialog = {
              kind: 'CONFIRM_PARKING',
              contextKey: snapshotCtxKey,
              contextEpoch: snapshotEpoch,
            };
            pendingRef.current = confirmPark;
            setPendingDialog(confirmPark);
            setStatus('WAITING_CONFIRMATION');
            await speakResponse('Navigation paused. Confirm once safely parked?');
            return;
          }

          case 'CONFIRM_PARKED': {
            clearTrafficGpsPauseFlag();
            pendingRef.current = null;
            setPendingDialog(null);
            setStatusDetail('Recording safe parking…');
            const actionStartPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const res = await onConfirmParkedState();
            const actionMs = Math.max(
              0,
              Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - actionStartPerf)
            );
            const totalMs = Math.max(
              0,
              Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - procStartPerf)
            );
            emitVoiceDiagnostics({
              confirmationLatencyMs: totalMs,
              confirmationLatencyBreakdown: `Classify:${classifyElapsedMs}ms · Action:${actionMs}ms`,
            });
            await speakResponse(
              res.ok ? 'Parked.' : res.error ?? 'Could not confirm safe parking.'
            );
            return;
          }

          case 'ARRIVED_PICKUP': {
            if (!activeOrder) {
              await speakResponse('No delivery order selected.');
              return;
            }
            const res = await onTriggerLifecycle(activeOrder.id, 'PICKUP_ARRIVED');
            await speakResponse(
              res.ok ? 'Marked arrived at pickup.' : res.error ?? 'Cannot mark pickup arrival from current status.'
            );
            return;
          }

          case 'COLLECT_ITEM': {
            if (!activeOrder) {
              await speakResponse('No delivery order selected.');
              return;
            }
            const res = await onTriggerLifecycle(activeOrder.id, 'ITEM_COLLECTED');
            await speakResponse(
              res.ok ? 'Item collection confirmed.' : res.error ?? 'Cannot mark item collected from current status.'
            );
            return;
          }

          case 'UNDO_LAST_CONTRIBUTION': {
            await undoLastContribution(true);
            return;
          }

          case 'START_LANDMARK_CONTRIBUTION': {
            if (safetyRef.current !== 'SAFELY_PARKED') {
              await speakResponse('Park safely first before adding a landmark.');
              return;
            }
            if (!activeOrder || !['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)) {
              await speakResponse('Start an active delivery stop before adding a landmark.');
              return;
            }
            const capRes = await onOpenVoiceCapture();
            if (!capRes.capture) {
              await speakResponse(capRes.error ?? 'Could not start capture session.');
              return;
            }
            if (intent.initialDescription) {
              await stageLandmarkForConfirmation(
                capRes.capture,
                intent.initialName ?? intent.initialDescription,
                undefined,
                sourceType,
                intent.initialDescription
              );
              return;
            }
            if (intent.initialName) {
              const askDir: PendingAssistantDialog = {
                kind: 'AWAITING_LANDMARK_DIRECTIONS',
                capture: capRes.capture,
                landmarkName: intent.initialName,
                contextKey: snapshotCtxKey,
                contextEpoch: snapshotEpoch,
              };
              pendingRef.current = askDir;
              setPendingDialog(askDir);
              await speakResponse(
                `Any turn directions after ${intent.initialName}? Or say save.`
              );
              return;
            }
            const askName: PendingAssistantDialog = {
              kind: 'AWAITING_LANDMARK_NAME',
              capture: capRes.capture,
              contextKey: snapshotCtxKey,
              contextEpoch: snapshotEpoch,
            };
            pendingRef.current = askName;
            setPendingDialog(askName);
            await speakResponse('Describe the landmark.');
            return;
          }

          case 'START_ENTRANCE_CONTRIBUTION': {
            if (safetyRef.current !== 'SAFELY_PARKED') {
              await speakResponse('Park safely first before recording destination details.');
              return;
            }
            if (!activeOrder || !['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)) {
              await speakResponse('Start an active delivery stop before describing the destination.');
              return;
            }
            const capRes = await onOpenVoiceCapture();
            if (!capRes.capture) {
              await speakResponse(capRes.error ?? 'Could not start capture session.');
              return;
            }
            if (intent.initialDescription) {
              await stageEntranceForConfirmation(
                capRes.capture,
                intent.initialDescription,
                sourceType,
                false
              );
              return;
            }
            const askEnt: PendingAssistantDialog = {
              kind: 'AWAITING_ENTRANCE_DESCRIPTION',
              capture: capRes.capture,
              contextKey: snapshotCtxKey,
              contextEpoch: snapshotEpoch,
            };
            pendingRef.current = askEnt;
            setPendingDialog(askEnt);
            await speakResponse('Describe the house.');
            return;
          }

          case 'WHERE_TO_TURN': {
            if (!activeOrder || !['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)) {
              await speakResponse('No active delivery route yet. Say start delivery to begin.');
              return;
            }
            if (lastTick?.navState === 'OFF_ROUTE') {
              await speakResponse('You are off the active route. Return to the highlighted corridor.');
              return;
            }
            if (activeOrder.status === 'DESTINATION_ARRIVED') {
              await speakResponse(
                observedEntrance?.description
                  ? `You have arrived at the destination. ${observedEntrance.description}`
                  : 'You have arrived at the destination.'
              );
              return;
            }
            if (routePosition?.upcomingTurn) {
              const t = routePosition.upcomingTurn;
              const verb =
                t.actionType === 'TURN_RIGHT'
                  ? 'turn right'
                  : t.actionType === 'TURN_LEFT'
                    ? 'turn left'
                    : t.actionType === 'U_TURN'
                      ? 'make a U-turn'
                      : 'continue';
              await speakResponse(`In ${t.distanceToManeuverM} metres, ${verb} onto ${t.toRoadName}.`);
              return;
            }
            await speakResponse(
              `Continue on ${routePosition?.roadName ?? 'current road'} for ${Math.round(routePosition?.remainingRouteM ?? 0)} metres.`
            );
            return;
          }

          case 'NEXT_LANDMARK': {
            if (!activeOrder || !['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)) {
              await speakResponse('Start a delivery to view route landmarks.');
              return;
            }
            const curProgress = routePosition?.progressM ?? 0;
            const ahead = landmarks
              .filter((lm) => lm.landmarkProgressM == null || lm.landmarkProgressM >= curProgress - 15)
              .sort((a, b) => (a.landmarkProgressM ?? 9999) - (b.landmarkProgressM ?? 9999))[0];
            if (!ahead) {
              await speakResponse('No contributed landmarks recorded ahead on this route yet.');
              return;
            }
            const distText =
              ahead.landmarkProgressM != null && ahead.landmarkProgressM > curProgress
                ? ` in ${Math.round(ahead.landmarkProgressM - curProgress)} metres`
                : ' nearby';
            const dirSuffix =
              ahead.associatedDirections && ahead.associatedDirections.length > 0
                ? `. Note: ${ahead.associatedDirections[0]}`
                : '';
            await speakResponse(
              `Next shared landmark is ${ahead.name}${distText} (${ahead.reliabilityLabel})${dirSuffix}.`
            );
            return;
          }

          case 'HOW_FAR': {
            if (!activeOrder?.route) {
              await speakResponse('No active route distance available yet. Start delivery first.');
              return;
            }
            const rem = Math.round(routePosition?.remainingRouteM ?? activeOrder.route.totalLengthM);
            await speakResponse(`${rem} metres remaining to the destination.`);
            return;
          }

          case 'WHICH_SIDE_ENTRANCE': {
            if (!activeOrder) {
              await speakResponse('No delivery stop is active.');
              return;
            }
            if (!observedEntrance?.description) {
              await speakResponse('No contributed entrance guidance recorded for this destination yet.');
              return;
            }
            const disp =
              pinToEntranceDisplacementM !== null
                ? `, located ${pinToEntranceDisplacementM} metres from the map pin`
                : '';
            const unitTxt =
              observedEntrance.unitNotes.length > 0
                ? `. Unit note: ${observedEntrance.unitNotes.join('; ')}`
                : '';
            await speakResponse(
              `${observedEntrance.reliabilityLabel}: ${observedEntrance.description}${disp}${unitTxt}.`
            );
            return;
          }

          case 'AM_I_ON_ROUTE': {
            if (!activeOrder || !['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)) {
              await speakResponse('Delivery has not started yet. Say start delivery to begin.');
              return;
            }
            if (lastTick?.navState === 'OFF_ROUTE') {
              await speakResponse(
                `You are off the active route by ${Math.round(lastTick.distanceToRouteM)} metres. Return to the highlighted corridor.`
              );
              return;
            }
            await speakResponse(
              `Yes, you are on the active route${routePosition?.roadName ? ` along ${routePosition.roadName}` : ''}, ${Math.round(routePosition?.remainingRouteM ?? 0)} metres remaining.`
            );
            return;
          }

          case 'WHAT_NEXT': {
            if (!activeOrder) {
              await speakResponse('Select a scenario or order first.');
              return;
            }
            if (activeOrder.status === 'ASSIGNED' || activeOrder.status === 'ITEM_COLLECTED') {
              await speakResponse('Say start delivery to activate this stop and begin moving.');
              return;
            }
            if (activeOrder.status === 'PICKUP_STARTED') {
              await speakResponse(`Head to ${activeOrder.pickupName} and say I've reached the pickup location.`);
              return;
            }
            if (activeOrder.status === 'PICKUP_ARRIVED') {
              await speakResponse("Say I've collected the order once picked up.");
              return;
            }
            if (activeOrder.status === 'DESTINATION_ARRIVED') {
              await speakResponse(
                observedEntrance?.description
                  ? `Follow entrance note: ${observedEntrance.description}. Say complete delivery when handed over.`
                  : 'Say complete delivery once handed over to the customer.'
              );
              return;
            }
            if (safetyRef.current === 'SAFELY_PARKED') {
              await speakResponse('You are safely parked. Say continue delivery to resume movement, or add a landmark or entrance note.');
              return;
            }
            if (routePosition?.upcomingTurn) {
              const t = routePosition.upcomingTurn;
              await speakResponse(
                `Next step in ${t.distanceToManeuverM} metres: ${t.actionType.replace('TURN_', 'turn ').toLowerCase()} onto ${t.toRoadName}.`
              );
              return;
            }
            await speakResponse(
              `Continue on the route. ${Math.round(routePosition?.remainingRouteM ?? 0)} metres remaining.`
            );
            return;
          }

          case 'CHANGE_LANGUAGE': {
            await onChangePartnerLanguage(intent.targetLanguage);
            await speakResponse(
              `Guidance language changed to ${intent.languageLabel}.`,
              intent.targetLanguage
            );
            return;
          }

          case 'CALL_CUSTOMER': {
            if (safetyRef.current !== 'SAFELY_PARKED') {
              await speakResponse('Park safely first before calling the customer.');
              return;
            }
            if (!activeOrder) {
              await speakResponse('No active order to call for.');
              return;
            }
            const nextCall: SimulatedCustomerCallState = {
              active: true,
              orderId: activeOrder.id,
              externalOrderId: activeOrder.externalOrderId,
              address: activeOrder.rawAddressText,
              startedAt: new Date().toLocaleTimeString(),
            };
            callRef.current = nextCall;
            setSimulatedCall(nextCall);
            await speakResponse(`Connecting simulated relay call to customer for order ${activeOrder.externalOrderId}.`);
            return;
          }

          case 'ARRIVED_DESTINATION': {
            if (!activeOrder) {
              await speakResponse('No active delivery selected.');
              return;
            }
            if (activeOrder.status === 'DESTINATION_ARRIVED') {
              await speakResponse('Destination arrival is already confirmed.');
              return;
            }
            if (activeOrder.status !== 'STOP_ACTIVATED') {
              await speakResponse('Start delivery navigation first before marking destination arrival.');
              return;
            }
            const res = await onTriggerLifecycle(activeOrder.id, 'DESTINATION_ARRIVED');
            await speakResponse(
              res.ok
                ? observedEntrance?.description
                  ? `Destination arrival recorded. ${observedEntrance.description}`
                  : 'Destination arrival recorded.'
                : res.error ?? 'Could not record arrival.'
            );
            return;
          }

          case 'COMPLETE_DELIVERY': {
            if (!activeOrder) {
              await speakResponse('No active delivery selected.');
              return;
            }
            if (activeOrder.status !== 'DESTINATION_ARRIVED') {
              await speakResponse('Confirm destination arrival first before completing delivery.');
              return;
            }
            const nextConfirm: PendingAssistantDialog = {
              kind: 'CONFIRM_COMPLETE_DELIVERY',
              orderId: activeOrder.id,
              externalOrderId: activeOrder.externalOrderId,
              contextKey: snapshotCtxKey,
              contextEpoch: snapshotEpoch,
            };
            pendingRef.current = nextConfirm;
            setPendingDialog(nextConfirm);
            setStatus('WAITING_CONFIRMATION');
            await speakResponse(
              `Confirm completing delivery ${activeOrder.externalOrderId}. Say yes to confirm or cancel.`
            );
            return;
          }

          default: {
            // Silently ignore unrequested background/mic utterances so the assistant never enters
            // a spoken self-echo loop ("Command not recognized" -> hears self -> repeats).
            const now = Date.now();
            if (sourceType === 'WEB_SPEECH_API') {
              if (now - lastUnrecognizedNoticeAtRef.current >= 4000) {
                lastUnrecognizedNoticeAtRef.current = now;
                setStatusDetail('Heard background speech — no command matched.');
              }
              return;
            }

            if (now - lastUnrecognizedNoticeAtRef.current >= 2500) {
              lastUnrecognizedNoticeAtRef.current = now;
              const hint =
                "Didn't recognize that command. Try: start delivery, pause, mark landmark, or describe destination.";
              setStatusDetail(hint);
              if (!pendingRef.current) {
                setLastReply(hint);
              }
            }
          }
        }
      } finally {
        if (processSeqRef.current === myProcSeq) {
          inFlightProcessRef.current = false;
          processStartedAtRef.current = 0;
          if (
            enabledRef.current &&
            !isSpeakingRef.current &&
            !unavailableRef.current &&
            !recRunningRef.current &&
            !recStartingRef.current &&
            !restartTimerRef.current
          ) {
            startRecognitionSafely();
          }
          setStatus(computeIdleOrDialogStatus());
          emitVoiceDiagnostics();
        }
      }
    },
    [
      activeOrder,
      activateManualTraffic,
      callInterpretApi,
      cancelPendingInteractions,
      clearTrafficGpsPauseFlag,
      clearTrafficMode,
      commitConfirmedContribution,
      commitContributionDirect,
      computeIdleOrDialogStatus,
      undoLastContribution,
      contextEpoch,
      contextKey,
      emitVoiceDiagnostics,
      isGpsPlaying,
      landmarks,
      lastTick?.distanceToRouteM,
      lastTick?.navState,
      observedEntrance,
      onBeginParkingStop,
      onCancelVoiceCapture,
      onChangePartnerLanguage,
      onConfirmParkedState,
      onControlGps,
      onEnterTrafficStop,
      onNavigateWebsite,
      onOpenVoiceCapture,
      onStartDeliveryAndMove,
      onTriggerLifecycle,
      pinToEntranceDisplacementM,
      playbackController,
      routePosition,
      speakResponse,
      stageEntranceForConfirmation,
      stageLandmarkForConfirmation,
      startRecognitionSafely,
      stopRecognitionSafely,
    ]
  );

  processTranscriptRef.current = processTranscript;

  const applyWatchdogOrManualRecovery = useCallback(
    (params: {
      recoverProcessingLock: boolean;
      recoverPlayback: boolean;
      recoverQueue: boolean;
      resumeRecognition: boolean;
      reason: string;
      forceRestartMic?: boolean;
    }) => {
      if (params.recoverProcessingLock) {
        processSeqRef.current += 1;
        inFlightProcessRef.current = false;
        processStartedAtRef.current = 0;
      }
      if (params.recoverPlayback) {
        if (speakSettleTimerRef.current) {
          clearTimeout(speakSettleTimerRef.current);
          speakSettleTimerRef.current = null;
        }
        playbackController.cancelAll(params.reason);
        isSpeakingRef.current = false;
        speakingStartedAtRef.current = 0;
        ttsEndedAtRef.current = Date.now();
      }
      if (params.recoverQueue) {
        playbackController.queue.forceRecoverStuckQueue(params.reason);
      }
      if (pendingRef.current?.kind === 'AWAITING_COMMAND_CLARIFICATION' && (params.forceRestartMic || params.recoverProcessingLock)) {
        const restored = pendingRef.current.previousDialog;
        pendingRef.current = restored;
        setPendingDialog(restored);
      }
      if (params.forceRestartMic) {
        stopRecognitionSafely();
        unavailableRef.current = false;
        recStartRetryRef.current = 0;
        enabledRef.current = true;
        setEnabled(true);
        onUnlockAudio();
        restartTimerRef.current = setTimeout(() => {
          restartTimerRef.current = null;
          startRecognitionSafely();
        }, 160);
      } else if (params.resumeRecognition && enabledRef.current && !isSpeakingRef.current && !unavailableRef.current) {
        recStartRetryRef.current = 0;
        startRecognitionSafely();
      }

      setStatus(computeIdleOrDialogStatus());
      emitVoiceDiagnostics({
        recoveryCount: voiceDiagSnapshotRef.current.recoveryCount + 1,
        lastRecoveryReason: params.reason,
      });
    },
    [computeIdleOrDialogStatus, emitVoiceDiagnostics, onUnlockAudio, playbackController, startRecognitionSafely, stopRecognitionSafely]
  );

  const recoverVoiceSession = useCallback(() => {
    setStatusDetail('Voice session restarted cleanly without affecting delivery or saved knowledge.');
    applyWatchdogOrManualRecovery({
      recoverProcessingLock: true,
      recoverPlayback: true,
      recoverQueue: true,
      resumeRecognition: true,
      reason: 'Manual voice session recovery',
      forceRestartMic: true,
    });
  }, [applyWatchdogOrManualRecovery]);

  // Lightweight adaptive watchdog: stays steady while mic or turn/speech is active without recreating on status transitions
  const watchdogNeeded = enabled || status === 'UNDERSTANDING' || status === 'SPEAKING';
  useEffect(() => {
    if (!watchdogNeeded) {
      return;
    }

    const timer = setInterval(() => {
      const now = Date.now();
      const action = evaluateVoiceHealthAnomaly({
        micEnabled: enabledRef.current,
        unavailable: unavailableRef.current,
        processingInFlight: inFlightProcessRef.current,
        processingElapsedMs: processStartedAtRef.current ? now - processStartedAtRef.current : 0,
        isSpeakingState: isSpeakingRef.current,
        speakingElapsedMs: speakingStartedAtRef.current ? now - speakingStartedAtRef.current : 0,
        speakSettlePending: Boolean(speakSettleTimerRef.current),
        playbackActivelyPlaying: playbackController.isActivelyPlaying(),
        playbackElapsedMs: playbackController.getActivePlaybackElapsedMs(now),
        speechSynthesisBusy: playbackController.isSpeechSynthesisBusy(),
        queuePlaying: playbackController.queue.isPlaying(),
        queueElapsedMs: playbackController.queue.getPlayingElapsedMs(now),
        recognitionStatus: recStatusRef.current,
        restartScheduled: Boolean(restartTimerRef.current),
      });

      if (action.reason) {
        setStatusDetail(`Auto-recovered: ${action.reason}`);
        applyWatchdogOrManualRecovery({
          recoverProcessingLock: action.recoverProcessingLock,
          recoverPlayback: action.recoverPlayback,
          recoverQueue: action.recoverQueue,
          resumeRecognition: action.resumeRecognition,
          reason: action.reason,
        });
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [applyWatchdogOrManualRecovery, playbackController, watchdogNeeded]);

  const stopSpeaking = useCallback(() => {
    const interrupted = interruptAssistantSpeech('Tapped to interrupt assistant');
    setStatusDetail('Speech interrupted — listening.');
    if (enabledRef.current && !unavailableRef.current && !recRunningRef.current && !recStartingRef.current) {
      restartTimerRef.current = setTimeout(() => {
        restartTimerRef.current = null;
        startRecognitionSafely();
      }, 80);
    }
    setStatus(computeIdleOrDialogStatus());
    emitVoiceDiagnostics();
    return interrupted;
  }, [computeIdleOrDialogStatus, emitVoiceDiagnostics, interruptAssistantSpeech, startRecognitionSafely]);

  const submitManualOrWisprText = useCallback(
    async (text: string, sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API' = 'WISPR_FLOW_DICTATION') => {
      onUnlockAudio();
      await processTranscript(text, sourceType);
    },
    [onUnlockAudio, processTranscript]
  );

  const respondToConfirmation = useCallback(
    async (action: 'CONFIRM' | 'REJECT' | 'CANCEL') => {
      onUnlockAudio();
      if (action === 'CANCEL') {
        cancelPendingInteractions(true);
        return;
      }
      await processTranscript(action === 'CONFIRM' ? 'yes' : 'no', 'WISPR_FLOW_DICTATION');
    },
    [cancelPendingInteractions, onUnlockAudio, processTranscript]
  );

  const startCallDirect = useCallback(async () => {
    onUnlockAudio();
    await processTranscript('call the customer', 'WISPR_FLOW_DICTATION');
  }, [onUnlockAudio, processTranscript]);

  const endSimulatedCall = useCallback(async () => {
    onUnlockAudio();
    if (callRef.current?.active) {
      setSimulatedCall(null);
      callRef.current = null;
      await speakResponse('Call ended.');
    }
  }, [onUnlockAudio, speakResponse]);

  return {
    enabled,
    ambientMonitorActive,
    status,
    statusLabel: formatAssistantStatusLabel(status),
    statusDetail,
    lastHeard,
    interimHeard,
    lastReply,
    pendingDialog,
    simulatedCall,
    trafficTelemetry,
    trafficDiagnosticsStore,
    voiceDiagnosticsStore: voiceDiagnosticsStoreRef.current,
    setTrafficSensitivity,
    runTrafficFileTest,
    clearTrafficMode,
    clearTrafficGpsPauseFlag,
    toggleAmbientMonitor,
    toggleAssistantListening,
    stopSpeaking,
    recoverVoiceSession,
    lastSavedContribution,
    undoLastContribution,
    submitManualOrWisprText,
    respondToConfirmation,
    startCallDirect,
    endSimulatedCall,
    cancelPendingInteractions,
  };
}
