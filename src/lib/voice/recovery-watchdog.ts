export type RecognitionActualStatus = 'IDLE' | 'STARTING' | 'ACTIVE' | 'BACKOFF' | 'UNAVAILABLE';
export type PlaybackActualStatus = 'IDLE' | 'PLAYING' | 'SETTLING' | 'STALLED';

export type BargeInRuntimeStatus =
  | 'PAUSED'
  | 'HANDS_FREE_READY'
  | 'TAP_FALLBACK'
  | 'INTERRUPTED_BY_RIDER';

export interface VoiceDiagnosticsSnapshot {
  rawTranscript: string | null;
  alternatives: Array<{ transcript: string; confidence?: number }>;
  normalizedTranscript: string | null;
  matchedCommand: string | null;
  similarityScore: number | null;
  confidenceBand: 'HIGH' | 'MEDIUM' | 'LOW' | null;
  rejectionReason: string | null;
  conversationalState: string;
  pendingDialog: string | null;
  confirmationLatencyMs: number | null;
  confirmationLatencyBreakdown: string | null;
  recognitionStatus: RecognitionActualStatus;
  playbackStatus: PlaybackActualStatus;
  bargeInStatus: BargeInRuntimeStatus;
  lastInterruptionReason: string | null;
  lastPlaybackCancellationReason: string | null;
  pendingQueueSize: number;
  lastRecognitionError: string | null;
  lastPlaybackError: string | null;
  recoveryCount: number;
  lastRecoveryReason: string | null;
  autoTrafficFeatureStatus: 'DISABLED_DEFAULT' | 'EXPERIMENTAL_ACTIVE';
}

export interface VoiceDiagnosticsStore {
  getSnapshot: () => VoiceDiagnosticsSnapshot;
  subscribe: (listener: () => void) => () => void;
}

export interface VoiceHealthCheckInput {
  micEnabled: boolean;
  unavailable: boolean;
  processingInFlight: boolean;
  processingElapsedMs: number;
  isSpeakingState: boolean;
  speakingElapsedMs: number;
  speakSettlePending: boolean;
  playbackActivelyPlaying: boolean;
  playbackElapsedMs: number;
  speechSynthesisBusy: boolean;
  queuePlaying: boolean;
  queueElapsedMs: number;
  recognitionStatus: RecognitionActualStatus;
  restartScheduled: boolean;
}

export interface VoiceHealthRecoveryAction {
  recoverProcessingLock: boolean;
  recoverPlayback: boolean;
  recoverQueue: boolean;
  resumeRecognition: boolean;
  reason: string | null;
}

/**
 * Pure watchdog evaluator that distinguishes legitimate ongoing speech from
 * genuinely stalled locks, hung TTS callbacks, blocked queues, and silent mic drops.
 */
export function evaluateVoiceHealthAnomaly(input: VoiceHealthCheckInput): VoiceHealthRecoveryAction {
  const recoverProcessingLock =
    input.processingInFlight && input.processingElapsedMs > 12000 && !input.playbackActivelyPlaying;

  const recoverPlayback =
    (input.isSpeakingState &&
      !input.playbackActivelyPlaying &&
      !input.speakSettlePending &&
      input.speakingElapsedMs > 2500) ||
    (input.playbackActivelyPlaying && input.playbackElapsedMs > 26000 && !input.speechSynthesisBusy);

  const recoverQueue =
    input.queuePlaying && !input.playbackActivelyPlaying && input.queueElapsedMs > 6000;

  const willBeSpeakingAfterRecovery = input.isSpeakingState && !recoverPlayback;
  const willBeProcessingAfterRecovery = input.processingInFlight && !recoverProcessingLock;

  const resumeRecognition =
    input.micEnabled &&
    !input.unavailable &&
    !willBeSpeakingAfterRecovery &&
    !willBeProcessingAfterRecovery &&
    input.recognitionStatus === 'IDLE' &&
    !input.restartScheduled;

  const reasons: string[] = [];
  if (recoverProcessingLock) reasons.push('Processing lock timeout recovered');
  if (recoverPlayback) reasons.push('Stalled speech state recovered');
  if (recoverQueue) reasons.push('Blocked audio queue recovered');
  if (resumeRecognition) reasons.push('Inactive recognition resumed');

  return {
    recoverProcessingLock,
    recoverPlayback,
    recoverQueue,
    resumeRecognition,
    reason: reasons.length > 0 ? reasons.join(' · ') : null,
  };
}
