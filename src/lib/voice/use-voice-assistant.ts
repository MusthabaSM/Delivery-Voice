'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  classifyVoiceCommand,
  summarizeObservationsForVoice,
} from '@/lib/voice/command-intent';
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
    };

export interface SimulatedCustomerCallState {
  active: boolean;
  orderId: string;
  externalOrderId: string;
  address: string;
  startedAt: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface BrowserSpeechRecInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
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

function normalizeEchoToken(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
    status?: string;
    confirmationText?: string;
    clarificationPrompt?: string | null;
    error?: string;
  }>;
  onCancelVoiceCapture: () => void;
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
    onCancelVoiceCapture,
  } = params;

  const contextKey = `${partnerId}:${activeOrder?.id ?? 'none'}`;

  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState<VoiceAssistantStatus>('PAUSED');
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [lastHeard, setLastHeard] = useState<string | null>(null);
  const [interimHeard, setInterimHeard] = useState<string>('');
  const [lastReply, setLastReply] = useState<string | null>(null);
  const [pendingDialog, setPendingDialog] = useState<PendingAssistantDialog>(null);
  const [simulatedCall, setSimulatedCall] = useState<SimulatedCustomerCallState | null>(null);

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const safetyRef = useRef(safetyState);
  safetyRef.current = safetyState;
  const pendingRef = useRef(pendingDialog);
  pendingRef.current = pendingDialog;
  const callRef = useRef(simulatedCall);
  callRef.current = simulatedCall;
  const contextRef = useRef({ key: contextKey, epoch: contextEpoch });
  contextRef.current = { key: contextKey, epoch: contextEpoch };
  const partnerLangRef = useRef(partnerLang);
  partnerLangRef.current = partnerLang;

  const recRef = useRef<BrowserSpeechRecInstance | null>(null);
  const recRunningRef = useRef(false);
  const intentionalStopRef = useRef(false);
  const unavailableRef = useRef(false);
  const isSpeakingRef = useRef(false);
  const speakSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightProcessRef = useRef(false);

  const recentSpokenRef = useRef<Array<{ norm: string; at: number }>>([]);
  const lastCommandRef = useRef<{ norm: string; key: string; epoch: number; at: number } | null>(null);

  const processTranscriptRef = useRef<
    (raw: string, sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API') => Promise<void>
  >(async () => {});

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
    const d = pendingRef.current;
    if (
      d &&
      (d.kind === 'CONFIRM_CONTRIBUTION' ||
        d.kind === 'CONFIRM_COMPLETE_DELIVERY' ||
        d.kind === 'CONFIRM_PARKING')
    ) {
      return 'WAITING_CONFIRMATION';
    }
    return enabledRef.current ? 'LISTENING' : 'PAUSED';
  }, []);

  const stopRecognitionSafely = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const rec = recRef.current;
    recRunningRef.current = false;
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
  }, []);

  const startRecognitionSafely = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (!enabledRef.current || unavailableRef.current || isSpeakingRef.current || recRunningRef.current) {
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
      enabledRef.current = false;
      setEnabled(false);
      setStatus('UNAVAILABLE');
      setStatusDetail('Speech recognition unavailable in this browser. Use Wispr Flow or text commands.');
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = recognitionLocaleFor(partnerLangRef.current);
      rec.interimResults = true;
      rec.continuous = true;
      intentionalStopRef.current = false;

      rec.onresult = (ev) => {
        if (isSpeakingRef.current) return;

        let finalChunk = '';
        let interimChunk = '';
        const startIdx = ev.resultIndex ?? 0;

        for (let i = startIdx; i < ev.results.length; i += 1) {
          const res = ev.results[i];
          const text = res?.[0]?.transcript ?? '';
          if (!text) continue;
          if (res.isFinal) {
            finalChunk += `${text} `;
          } else {
            interimChunk += `${text} `;
          }
        }

        if (interimChunk.trim()) {
          setInterimHeard(interimChunk.trim());
        }

        const cleanedFinal = finalChunk.trim();
        if (!cleanedFinal) return;
        setInterimHeard('');

        const norm = normalizeEchoToken(cleanedFinal);
        const now = Date.now();
        recentSpokenRef.current = recentSpokenRef.current.filter((r) => now - r.at < 3500);
        const isSelfEcho = recentSpokenRef.current.some(
          (r) =>
            r.norm.length >= 4 &&
            (norm === r.norm ||
              (norm.length >= 10 && r.norm.includes(norm)) ||
              (r.norm.length >= 10 && norm.includes(r.norm)))
        );
        if (isSelfEcho) return;

        const prev = lastCommandRef.current;
        const { key, epoch } = contextRef.current;
        if (
          prev &&
          prev.norm === norm &&
          prev.key === key &&
          prev.epoch === epoch &&
          now - prev.at < 1800
        ) {
          return;
        }
        lastCommandRef.current = { norm, key, epoch, at: now };

        void processTranscriptRef.current(cleanedFinal, 'WEB_SPEECH_API');
      };

      rec.onerror = (ev) => {
        recRunningRef.current = false;
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          unavailableRef.current = true;
          enabledRef.current = false;
          setEnabled(false);
          setStatus('UNAVAILABLE');
          setStatusDetail('Microphone access denied. Allow mic permissions or use Wispr Flow / text input.');
          return;
        }
        if (ev.error === 'audio-capture') {
          unavailableRef.current = true;
          enabledRef.current = false;
          setEnabled(false);
          setStatus('UNAVAILABLE');
          setStatusDetail('No microphone detected. Use Wispr Flow or text commands.');
          return;
        }
        if (ev.error === 'no-speech' || ev.error === 'aborted') {
          return;
        }
        setStatusDetail(`Mic notice: ${ev.error}`);
      };

      rec.onend = () => {
        recRunningRef.current = false;
        recRef.current = null;
        setInterimHeard('');
        if (
          enabledRef.current &&
          !intentionalStopRef.current &&
          !isSpeakingRef.current &&
          !unavailableRef.current
        ) {
          restartTimerRef.current = setTimeout(() => {
            startRecognitionSafely();
          }, 260);
        } else {
          setStatus(computeIdleOrDialogStatus());
        }
      };

      recRef.current = rec;
      rec.start();
      recRunningRef.current = true;
      setStatus(computeIdleOrDialogStatus());
    } catch {
      unavailableRef.current = true;
      enabledRef.current = false;
      setEnabled(false);
      setStatus('UNAVAILABLE');
      setStatusDetail('Unable to start browser speech recognition.');
    }
  }, [computeIdleOrDialogStatus]);

  useEffect(() => {
    playbackController.setSpeakingListener((speaking, spokenText) => {
      if (speakSettleTimerRef.current) {
        clearTimeout(speakSettleTimerRef.current);
        speakSettleTimerRef.current = null;
      }

      if (speaking) {
        isSpeakingRef.current = true;
        if (spokenText) {
          recentSpokenRef.current.push({ norm: normalizeEchoToken(spokenText), at: Date.now() });
        }
        stopRecognitionSafely();
        setStatus('SPEAKING');
      } else {
        speakSettleTimerRef.current = setTimeout(() => {
          isSpeakingRef.current = false;
          if (enabledRef.current && !unavailableRef.current) {
            startRecognitionSafely();
          }
          setStatus(computeIdleOrDialogStatus());
        }, 320);
      }
    });

    return () => {
      playbackController.setSpeakingListener(null);
      if (speakSettleTimerRef.current) clearTimeout(speakSettleTimerRef.current);
      if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
      stopRecognitionSafely();
    };
  }, [playbackController, startRecognitionSafely, stopRecognitionSafely, computeIdleOrDialogStatus]);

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
      setLastReply(text);
      recentSpokenRef.current.push({ norm: normalizeEchoToken(text), at: Date.now() });

      const targetOrderId = activeOrder?.id ?? '00000000-0000-0000-0000-000000000000';
      await playbackController.playCueNow({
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
      });
    },
    [activeOrder?.id, partnerLang, playbackController]
  );

  const callInterpretApi = useCallback(
    async (transcriptText: string): Promise<VoiceInterpretationResult | null> => {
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
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { ok: boolean; interpretation: VoiceInterpretationResult };
      return data.interpretation;
    },
    [activeOrder?.rawAddressText, activeOrder?.route]
  );

  const stageLandmarkForConfirmation = useCallback(
    async (
      capture: ActiveCaptureUiState,
      landmarkName: string,
      directionsText: string | undefined,
      sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API'
    ) => {
      const cleanName = landmarkName.trim();
      const cleanDirs = directionsText?.trim();
      const composed = cleanDirs
        ? `Here is ${cleanName}. ${cleanDirs}`
        : `Here is ${cleanName}.`;

      const interpretation = await callInterpretApi(composed);
      if (!interpretation) {
        await speakResponse('Unable to verify landmark wording. Please repeat it or say cancel.');
        return;
      }

      const { summary, hasPersistableContent } = summarizeObservationsForVoice(
        interpretation.observations
      );
      if (!hasPersistableContent) {
        await speakResponse(
          `I could not recognize ${cleanName} cleanly. Please state the landmark name again.`
        );
        return;
      }

      const accuracyNote = capture.poorGpsAccuracyWarning
        ? ` Note: GPS accuracy is coarse (±${Math.round(capture.captureAccuracyM)}m).`
        : '';
      const hasTurn = interpretation.observations.some((o) => o.kind === 'ROUTE_MANEUVER');
      const promptText = hasTurn
        ? `${summary}${accuracyNote}`
        : `Save ${cleanName} at your current location without turn directions?${accuracyNote}`;

      const nextDialog: PendingAssistantDialog = {
        kind: 'CONFIRM_CONTRIBUTION',
        contributionMode: 'LANDMARK',
        capture,
        landmarkName: cleanName,
        directionsText: cleanDirs,
        rawTranscript: composed,
        sourceType,
        summaryPrompt: promptText,
        interpretation,
        contextKey,
        contextEpoch,
      };
      pendingRef.current = nextDialog;
      setPendingDialog(nextDialog);
      setStatus('WAITING_CONFIRMATION');
      await speakResponse(promptText);
    },
    [callInterpretApi, contextEpoch, contextKey, speakResponse]
  );

  const stageEntranceForConfirmation = useCallback(
    async (
      capture: ActiveCaptureUiState,
      descriptionText: string,
      sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API'
    ) => {
      const cleanDesc = descriptionText.trim();
      const interpretation = await callInterpretApi(cleanDesc);
      if (!interpretation) {
        await speakResponse('Unable to process entrance details. Please describe the entrance again.');
        return;
      }

      const hasEntrance = interpretation.observations.some(
        (o) => o.kind === 'BUILDING_ENTRANCE' || o.kind === 'UNIT_ACCESS'
      );
      const { summary, hasPersistableContent } = summarizeObservationsForVoice(
        interpretation.observations
      );
      if (!hasEntrance || !hasPersistableContent) {
        await speakResponse(
          'Please mention entrance, gate, door, or unit details for this destination, or say cancel.'
        );
        return;
      }

      const nextDialog: PendingAssistantDialog = {
        kind: 'CONFIRM_CONTRIBUTION',
        contributionMode: 'ENTRANCE',
        capture,
        directionsText: cleanDesc,
        rawTranscript: cleanDesc,
        sourceType,
        summaryPrompt: summary,
        interpretation,
        contextKey,
        contextEpoch,
      };
      pendingRef.current = nextDialog;
      setPendingDialog(nextDialog);
      setStatus('WAITING_CONFIRMATION');
      await speakResponse(summary);
    },
    [callInterpretApi, contextEpoch, contextKey, speakResponse]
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
          hadCall
            ? 'Call ended.'
            : hadDialog
              ? 'Interaction cancelled.'
              : 'Nothing active to cancel.'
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
      setStatus('PAUSED');
      setStatusDetail('Voice assistant paused.');
      return;
    }

    onUnlockAudio();
    unavailableRef.current = false;
    setStatusDetail(null);
    enabledRef.current = true;
    setEnabled(true);
    startRecognitionSafely();
  }, [onUnlockAudio, startRecognitionSafely, stopRecognitionSafely]);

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

      pendingRef.current = null;
      setPendingDialog(null);
      setStatus(computeIdleOrDialogStatus());
      await speakResponse(
        dialog.contributionMode === 'ENTRANCE'
          ? 'Entrance guidance saved.'
          : 'Landmark saved and marked on the map.'
      );
    },
    [computeIdleOrDialogStatus, contextEpoch, contextKey, onCommitVoiceContribution, speakResponse]
  );

  const processTranscript = useCallback(
    async (raw: string, sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API') => {
      const trimmed = raw.trim();
      if (!trimmed || inFlightProcessRef.current) return;

      inFlightProcessRef.current = true;
      setLastHeard(trimmed);
      setStatus('UNDERSTANDING');

      const snapshotCtxKey = contextKey;
      const snapshotEpoch = contextEpoch;

      try {
        const intent = classifyVoiceCommand(trimmed);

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

        // Prevent resuming movement during any unfinished contribution/confirmation dialog
        const dialog = pendingRef.current;
        if (dialog && dialog.contextKey === snapshotCtxKey && dialog.contextEpoch === snapshotEpoch) {
          if (intent.type === 'RESUME_NAVIGATION' || intent.type === 'START_MOVING') {
            await speakResponse(
              'Complete or cancel the current interaction before resuming movement.'
            );
            return;
          }

          // 1. Two-step Parking Confirmation
          if (dialog.kind === 'CONFIRM_PARKING') {
            if (intent.type === 'CONFIRM_YES' || intent.type === 'CONFIRM_PARKED') {
              if (isGpsPlaying) {
                await speakResponse('GPS movement is still active. Stop moving before confirming.');
                return;
              }
              const res = await onConfirmParkedState();
              pendingRef.current = null;
              setPendingDialog(null);
              await speakResponse(
                res.ok ? 'Safe parking confirmed.' : res.error ?? 'Could not confirm parking.'
              );
              return;
            }
            if (intent.type === 'CONFIRM_NO') {
              pendingRef.current = null;
              setPendingDialog(null);
              await speakResponse('Parking not confirmed. Contributions remain disabled.');
              return;
            }
            await speakResponse('Movement stopped. Say yes if safely parked, or cancel.');
            return;
          }

          // 2. Delivery Completion Confirmation
          if (dialog.kind === 'CONFIRM_COMPLETE_DELIVERY') {
            if (intent.type === 'CONFIRM_YES') {
              pendingRef.current = null;
              setPendingDialog(null);
              const res = await onTriggerLifecycle(dialog.orderId, 'DELIVERY_COMPLETED');
              await speakResponse(
                res.ok ? 'Delivery completed.' : res.error ?? 'Could not complete delivery.'
              );
              return;
            }
            if (intent.type === 'CONFIRM_NO') {
              pendingRef.current = null;
              setPendingDialog(null);
              await speakResponse('Delivery completion cancelled.');
              return;
            }
            await speakResponse('Say yes to confirm delivery completion, or cancel.');
            return;
          }

          // 3. Landmark Step 1 — Name (or full landmark + directions in one breath)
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
              await speakResponse('Please state a clearer name for the landmark.');
              return;
            }

            // Check if rider also included directions right inside Step 1
            const testInterp = await callInterpretApi(`Here is ${cleanName}.`);
            const lmObs = testInterp?.observations.find(
              (o): o is Extract<VoiceInterpretationResult['observations'][number], { kind: 'PROXIMAL_LANDMARK' }> =>
                o.kind === 'PROXIMAL_LANDMARK'
            );
            const hasTurnObs = testInterp?.observations.some((o) => o.kind === 'ROUTE_MANEUVER');

            if (hasTurnObs && lmObs) {
              await stageLandmarkForConfirmation(
                dialog.capture,
                lmObs.canonicalEnglishName,
                trimmed,
                sourceType
              );
              return;
            }

            const chosenName = lmObs?.canonicalEnglishName ?? cleanName;
            if (dialog.directionsText) {
              await stageLandmarkForConfirmation(
                dialog.capture,
                chosenName,
                dialog.directionsText,
                sourceType
              );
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
              `I've identified ${chosenName} at your current location. Would you like to add any directions?`
            );
            return;
          }

          // 4. Landmark Step 2 — Directions or Skip to Save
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
                  `Updated name to ${intent.newValue}. Would you like to add any directions?`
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
              await speakResponse('What should the landmark name be?');
              return;
            }
            if (intent.type === 'CONFIRM_NO' || intent.type === 'CONFIRM_YES') {
              await stageLandmarkForConfirmation(
                dialog.capture,
                dialog.landmarkName,
                undefined,
                sourceType
              );
              return;
            }
            await stageLandmarkForConfirmation(
              dialog.capture,
              dialog.landmarkName,
              trimmed,
              sourceType
            );
            return;
          }

          // 5. Entrance Guidance Description
          if (dialog.kind === 'AWAITING_ENTRANCE_DESCRIPTION') {
            if (safetyRef.current !== 'SAFELY_PARKED') {
              cancelPendingInteractions(false);
              await speakResponse('Park safely first to record entrance guidance.');
              return;
            }
            await stageEntranceForConfirmation(dialog.capture, trimmed, sourceType);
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
              await speakResponse('Describe the updated entrance details.');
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

          // 7. Contribution Save Confirmation & Corrections
          if (dialog.kind === 'CONFIRM_CONTRIBUTION') {
            if (intent.type === 'CONFIRM_YES') {
              await commitConfirmedContribution(dialog);
              return;
            }
            if (intent.type === 'CORRECTION_REQUEST') {
              if (dialog.contributionMode === 'ENTRANCE') {
                if (intent.newValue) {
                  await stageEntranceForConfirmation(dialog.capture, intent.newValue, sourceType);
                } else {
                  const askEnt: PendingAssistantDialog = {
                    kind: 'AWAITING_ENTRANCE_DESCRIPTION',
                    capture: dialog.capture,
                    contextKey: snapshotCtxKey,
                    contextEpoch: snapshotEpoch,
                  };
                  pendingRef.current = askEnt;
                  setPendingDialog(askEnt);
                  await speakResponse('Describe the updated entrance details.');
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
                await speakResponse('Okay, describe the entrance again, or say cancel.');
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
            // Direct spoken replacement while confirming
            if (dialog.contributionMode === 'ENTRANCE') {
              await stageEntranceForConfirmation(dialog.capture, trimmed, sourceType);
            } else {
              await stageLandmarkForConfirmation(
                dialog.capture,
                dialog.landmarkName ?? trimmed,
                dialog.landmarkName ? trimmed : undefined,
                sourceType
              );
            }
            return;
          }
        }

        // ── Standalone Navigation, GPS, Safety, Lifecycle & Question Intents ──
        switch (intent.type) {
          case 'START_DELIVERY': {
            if (!activeOrder) {
              await speakResponse('No delivery order is currently selected.');
              return;
            }
            if (activeOrder.status === 'STOP_ACTIVATED') {
              const gps = await onControlGps('START');
              await speakResponse(gps.message);
              return;
            }
            if (!['ASSIGNED', 'ITEM_COLLECTED'].includes(activeOrder.status)) {
              await speakResponse(
                `Cannot start delivery while order is ${activeOrder.status.toLowerCase().replace(/_/g, ' ')}.`
              );
              return;
            }
            const res = await onStartDeliveryAndMove(activeOrder.id);
            await speakResponse(
              res.ok ? 'Delivery started. Starting navigation.' : res.error ?? 'Could not start delivery.'
            );
            return;
          }

          case 'START_MOVING': {
            if (!activeOrder) {
              await speakResponse('No delivery order is selected.');
              return;
            }
            if (['ASSIGNED', 'ITEM_COLLECTED'].includes(activeOrder.status)) {
              const res = await onStartDeliveryAndMove(activeOrder.id);
              await speakResponse(
                res.ok ? 'Delivery started. Starting movement.' : res.error ?? 'Could not start movement.'
              );
              return;
            }
            const gps = await onControlGps('START');
            await speakResponse(gps.message);
            return;
          }

          case 'PAUSE_NAVIGATION': {
            const gps = await onControlGps('PAUSE');
            await speakResponse(gps.message);
            return;
          }

          case 'RESUME_NAVIGATION': {
            const gps = await onControlGps('RESUME');
            await speakResponse(gps.message);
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
            await onBeginParkingStop();
            const confirmPark: PendingAssistantDialog = {
              kind: 'CONFIRM_PARKING',
              contextKey: snapshotCtxKey,
              contextEpoch: snapshotEpoch,
            };
            pendingRef.current = confirmPark;
            setPendingDialog(confirmPark);
            setStatus('WAITING_CONFIRMATION');
            await speakResponse('Movement stopped. Are you safely parked?');
            return;
          }

          case 'CONFIRM_PARKED': {
            if (isGpsPlaying) {
              await speakResponse(
                'GPS shows the vehicle is still moving. Say park the vehicle or stop moving first.'
              );
              return;
            }
            const res = await onConfirmParkedState();
            await speakResponse(
              res.ok ? 'Safe parking confirmed.' : res.error ?? 'Could not confirm safe parking.'
            );
            return;
          }

          case 'TRAFFIC_STOP': {
            const res = await onEnterTrafficStop();
            await speakResponse(
              res.ok
                ? 'Navigation paused. Traffic stop recorded.'
                : res.error ?? 'Could not record traffic stop.'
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
                `I've identified ${intent.initialName} at your current location. Would you like to add any directions?`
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
            await speakResponse("What is the landmark's name?");
            return;
          }

          case 'START_ENTRANCE_CONTRIBUTION': {
            if (safetyRef.current !== 'SAFELY_PARKED') {
              await speakResponse('Park safely first before recording entrance guidance.');
              return;
            }
            if (!activeOrder || !['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(activeOrder.status)) {
              await speakResponse('Start an active delivery stop before adding entrance guidance.');
              return;
            }
            const capRes = await onOpenVoiceCapture();
            if (!capRes.capture) {
              await speakResponse(capRes.error ?? 'Could not start capture session.');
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
            await speakResponse('Describe the entrance.');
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

          case 'REPEAT_INSTRUCTION': {
            if (latestSpoken?.spokenText) {
              await speakResponse(latestSpoken.spokenText, latestSpoken.language);
              return;
            }
            if (routePosition?.upcomingTurn) {
              const t = routePosition.upcomingTurn;
              const verb =
                t.actionType === 'TURN_RIGHT'
                  ? 'Turn right'
                  : t.actionType === 'TURN_LEFT'
                    ? 'Turn left'
                    : t.actionType === 'U_TURN'
                      ? 'Make a U-turn'
                      : 'Continue';
              await speakResponse(`${verb} onto ${t.toRoadName} in ${t.distanceToManeuverM} metres.`);
              return;
            }
            await speakResponse('No recent navigation instruction to repeat yet.');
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
            await speakResponse(
              'Command not recognized. Try start delivery, park the vehicle, add a landmark, or where should I turn.'
            );
          }
        }
      } finally {
        inFlightProcessRef.current = false;
        setStatus(computeIdleOrDialogStatus());
      }
    },
    [
      activeOrder,
      callInterpretApi,
      cancelPendingInteractions,
      commitConfirmedContribution,
      computeIdleOrDialogStatus,
      contextEpoch,
      contextKey,
      isGpsPlaying,
      landmarks,
      lastTick?.distanceToRouteM,
      lastTick?.navState,
      latestSpoken,
      observedEntrance,
      onBeginParkingStop,
      onCancelVoiceCapture,
      onChangePartnerLanguage,
      onConfirmParkedState,
      onControlGps,
      onEnterTrafficStop,
      onOpenVoiceCapture,
      onStartDeliveryAndMove,
      onTriggerLifecycle,
      pinToEntranceDisplacementM,
      routePosition,
      speakResponse,
      stageEntranceForConfirmation,
      stageLandmarkForConfirmation,
      stopRecognitionSafely,
    ]
  );

  processTranscriptRef.current = processTranscript;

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
    status,
    statusLabel: formatAssistantStatusLabel(status),
    statusDetail,
    lastHeard,
    interimHeard,
    lastReply,
    pendingDialog,
    simulatedCall,
    toggleAssistantListening,
    submitManualOrWisprText,
    respondToConfirmation,
    startCallDirect,
    endSimulatedCall,
    cancelPendingInteractions,
  };
}
