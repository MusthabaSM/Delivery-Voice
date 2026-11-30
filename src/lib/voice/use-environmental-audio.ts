'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computePcmStats,
  downsampleMonoTo16kHz,
  extractCategoriesFromClassifierResults,
  extractTrafficCandidatesBelowThreshold,
  formatUnknownErrorMessage,
  TARGET_SAMPLE_RATE,
  writeDownsampledIntoRing,
  YAMNET_WINDOW_SAMPLES,
  type ClassifierChunkLike,
} from '@/lib/voice/audio-processing';
import {
  AUTO_ACOUSTIC_TRAFFIC_ENABLED_BY_DEFAULT,
  DEFAULT_TRAFFIC_DETECTION_CONFIG,
  EnvironmentalTrafficEngine,
  evaluateAudioCategories,
  formatSoundFamilyLabel,
  TRAFFIC_SENSITIVITY_PRESETS,
  type TrafficActivationSource,
  type TrafficEngineSnapshot,
  type TrafficEnvironmentState,
  type TrafficSensitivityLevel,
  type TrafficSoundFamily,
} from '@/lib/voice/traffic-noise-engine';

export type ClassifierRuntimeStatus = 'IDLE' | 'LOADING' | 'ACTIVE' | 'UNAVAILABLE';
export type FileTestRuntimeStatus = 'IDLE' | 'RUNNING' | 'DONE' | 'ERROR';

export interface EnvironmentalPredictionPreview {
  label: string;
  score: number;
}

export interface EnvironmentalTrackInfo {
  echoCancellation: boolean | undefined;
  noiseSuppression: boolean | undefined;
  autoGainControl: boolean | undefined;
  sampleRate: number | undefined;
}

export interface LocalAudioFileTestSummary {
  fileName: string;
  durationSec: number;
  sampleRate: number;
  windowsAnalyzed: number;
  peakRms: number;
  topPredictions: EnvironmentalPredictionPreview[];
  belowThresholdTraffic: EnvironmentalPredictionPreview[];
  detectedFamilies: string[];
  finalState: TrafficEnvironmentState;
  error: string | null;
}

export interface EnvironmentalTrafficTelemetry {
  autoDetectionEnabled: boolean;
  state: TrafficEnvironmentState;
  activationSource: TrafficActivationSource;
  sensitivity: TrafficSensitivityLevel;
  classifierStatus: ClassifierRuntimeStatus;
  classifierNote: string | null;
  activeFamilies: TrafficSoundFamily[];
  familyLabels: string[];
  activeSecondsInWindow: number;
  windowSeconds: number;
  requiredSustainedSeconds: number;
  minConfidencePct: number;
  latestConfidence: number;
  recoverySecondsRemaining: number;
  episodeId: number;
  pausedByTraffic: boolean;
  micLevelPct: number;
  rmsAmplitude: number;
  peakAmplitude: number;
  pcmCallbackCount: number;
  samplesCaptured: number;
  audioCtxState: AudioContextState | 'uninitialized';
  actualSampleRate: number | null;
  trackMuted: boolean | null;
  trackReadyState: string | null;
  speechRecognitionActive: boolean;
  inferenceCount: number;
  topPredictions: EnvironmentalPredictionPreview[];
  belowThresholdTraffic: EnvironmentalPredictionPreview[];
  trackInfo: EnvironmentalTrackInfo | null;
  fileTestStatus: FileTestRuntimeStatus;
  fileTestSummary: LocalAudioFileTestSummary | null;
}

const INFERENCE_INTERVAL_MS = 1000;

interface MediaPipeAudioClassifierLike {
  classify(audioData: Float32Array, sampleRate?: number): ClassifierChunkLike[];
  close?: () => void;
}

function areFamilyListsEqual(a: TrafficSoundFamily[], b: TrafficSoundFamily[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export interface LivePipelineDiagnostics {
  micLevelPct: number;
  rmsAmplitude: number;
  peakAmplitude: number;
  pcmCallbackCount: number;
  samplesCaptured: number;
  audioCtxState: AudioContextState | 'uninitialized';
  actualSampleRate: number | null;
  trackMuted: boolean | null;
  trackReadyState: string | null;
  inferenceCount: number;
  topPredictions: EnvironmentalPredictionPreview[];
  belowThresholdTraffic: EnvironmentalPredictionPreview[];
  trackInfo: EnvironmentalTrackInfo | null;
}

export interface EnvironmentalDiagnosticsStore {
  getSnapshot: () => LivePipelineDiagnostics;
  subscribe: (listener: () => void) => () => void;
}

const EMPTY_DIAG_STATE: LivePipelineDiagnostics = {
  micLevelPct: 0,
  rmsAmplitude: 0,
  peakAmplitude: 0,
  pcmCallbackCount: 0,
  samplesCaptured: 0,
  audioCtxState: 'uninitialized',
  actualSampleRate: null,
  trackMuted: null,
  trackReadyState: null,
  inferenceCount: 0,
  topPredictions: [],
  belowThresholdTraffic: [],
  trackInfo: null,
};

export interface UseEnvironmentalAudioOptions {
  monitoringRequested: boolean;
  autoDetectionEnabled?: boolean;
  isAssistantSpeaking: boolean;
  speechRecognitionActive?: boolean;
  onEpisodeEnter?: (snapshot: TrafficEngineSnapshot) => void;
  onAutoRecover?: () => void;
}

export function useEnvironmentalAudio(options: UseEnvironmentalAudioOptions) {
  const {
    monitoringRequested,
    autoDetectionEnabled = AUTO_ACOUSTIC_TRAFFIC_ENABLED_BY_DEFAULT,
    isAssistantSpeaking,
    speechRecognitionActive = false,
    onEpisodeEnter,
    onAutoRecover,
  } = options;
  const autoDetectionEnabledRef = useRef(autoDetectionEnabled);
  autoDetectionEnabledRef.current = autoDetectionEnabled;

  const engineRef = useRef<EnvironmentalTrafficEngine>(
    new EnvironmentalTrafficEngine(DEFAULT_TRAFFIC_DETECTION_CONFIG)
  );
  const classifierRef = useRef<MediaPipeAudioClassifierLike | null>(null);
  const classifierInitPromiseRef = useRef<Promise<MediaPipeAudioClassifierLike> | null>(null);
  const classifierLoadErrorRef = useRef<string | null>(null);

  const isSpeakingRef = useRef(isAssistantSpeaking);
  const wasSpeakingRef = useRef(isAssistantSpeaking);
  const suppressUntilMsRef = useRef(0);
  const pausedByTrafficRef = useRef(false);
  const speechRecognitionActiveRef = useRef(speechRecognitionActive);
  speechRecognitionActiveRef.current = speechRecognitionActive;

  const onEpisodeEnterRef = useRef(onEpisodeEnter);
  onEpisodeEnterRef.current = onEpisodeEnter;
  const onAutoRecoverRef = useRef(onAutoRecover);
  onAutoRecoverRef.current = onAutoRecover;

  const [sensitivity, setSensitivityState] = useState<TrafficSensitivityLevel>('BALANCED');
  const [classifierStatus, setClassifierStatus] = useState<ClassifierRuntimeStatus>('IDLE');
  const [classifierNote, setClassifierNote] = useState<string | null>(null);
  const [pausedByTraffic, setPausedByTraffic] = useState(false);
  const [fileTestStatus, setFileTestStatus] = useState<FileTestRuntimeStatus>('IDLE');
  const [fileTestSummary, setFileTestSummary] = useState<LocalAudioFileTestSummary | null>(null);

  // External store keeps high-frequency 1 Hz diagnostic telemetry isolated from top-level React trees
  const diagRef = useRef<LivePipelineDiagnostics>(EMPTY_DIAG_STATE);
  const diagListenersRef = useRef<Set<() => void>>(new Set());
  const emitDiagnostics = useCallback(
    (
      next:
        | LivePipelineDiagnostics
        | ((prev: LivePipelineDiagnostics) => LivePipelineDiagnostics)
    ) => {
      diagRef.current = typeof next === 'function' ? next(diagRef.current) : next;
      diagListenersRef.current.forEach((listener) => listener());
    },
    []
  );
  const diagnosticsStore = useMemo<EnvironmentalDiagnosticsStore>(
    () => ({
      getSnapshot: () => diagRef.current,
      subscribe: (listener) => {
        diagListenersRef.current.add(listener);
        return () => {
          diagListenersRef.current.delete(listener);
        };
      },
    }),
    []
  );

  const [snapshot, setSnapshot] = useState<TrafficEngineSnapshot>(() => ({
    state: 'NORMAL',
    activationSource: 'NONE',
    activeFamilies: [],
    activeSecondsInWindow: 0,
    windowSeconds: Math.round(DEFAULT_TRAFFIC_DETECTION_CONFIG.rollingWindowMs / 1000),
    requiredSustainedSeconds: DEFAULT_TRAFFIC_DETECTION_CONFIG.minSustainedSeconds,
    latestConfidence: 0,
    episodeId: 0,
    shouldAnnounceEpisode: false,
    recoveryRemainingMs: 0,
  }));

  const prevStateRef = useRef<TrafficEnvironmentState>('NORMAL');
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const commitSnapshot = useCallback((next: TrafficEngineSnapshot) => {
    const prevState = prevStateRef.current;
    prevStateRef.current = next.state;

    const prev = snapshotRef.current;
    const nextRecSec = Math.ceil(next.recoveryRemainingMs / 1000);
    const prevRecSec = Math.ceil(prev.recoveryRemainingMs / 1000);

    const changed =
      prev.state !== next.state ||
      prev.activationSource !== next.activationSource ||
      prevRecSec !== nextRecSec ||
      prev.episodeId !== next.episodeId ||
      prev.activeSecondsInWindow !== next.activeSecondsInWindow ||
      prev.windowSeconds !== next.windowSeconds ||
      prev.requiredSustainedSeconds !== next.requiredSustainedSeconds ||
      Math.abs(prev.latestConfidence - next.latestConfidence) >= 0.03 ||
      !areFamilyListsEqual(prev.activeFamilies, next.activeFamilies);

    if (changed) {
      setSnapshot(next);
    }

    if (prevState !== 'TRAFFIC_NOISE_MODE' && next.state === 'TRAFFIC_NOISE_MODE') {
      if (next.activationSource !== 'ACOUSTIC' || autoDetectionEnabledRef.current) {
        onEpisodeEnterRef.current?.(next);
        if (next.shouldAnnounceEpisode) {
          engineRef.current.markEpisodeAnnounced(Date.now());
        }
      }
    } else if (prevState !== 'NORMAL' && next.state === 'NORMAL') {
      const wasInTrafficEpisode =
        prevState === 'TRAFFIC_NOISE_MODE' || prevState === 'RECOVERING';
      if (wasInTrafficEpisode && autoDetectionEnabledRef.current) {
        onAutoRecoverRef.current?.();
      }
    }
  }, []);

  /**
   * Shared MediaPipe YAMNet initializer used by both live microphone capture and local audio file testing.
   * Deliberately omits maxResults / scoreThreshold so all 521 AudioSet classes reach diagnostics & evaluation.
   */
  const getOrCreateClassifier = useCallback(async (): Promise<MediaPipeAudioClassifierLike> => {
    if (classifierRef.current) {
      return classifierRef.current;
    }
    if (classifierInitPromiseRef.current) {
      return classifierInitPromiseRef.current;
    }

    const initPromise = (async () => {
      try {
        classifierLoadErrorRef.current = null;
        if (typeof WebAssembly === 'undefined') {
          throw new Error('WebAssembly is not supported in this browser.');
        }

        const { FilesetResolver, AudioClassifier } = await import('@mediapipe/tasks-audio');
        const wasmFileset = await FilesetResolver.forAudioTasks('/vendor/mediapipe');
        const classifier = await AudioClassifier.createFromOptions(wasmFileset, {
          baseOptions: {
            modelAssetPath: '/models/yamnet.tflite',
          },
        });
        classifierRef.current = classifier;
        return classifier;
      } catch (err) {
        const msg = formatUnknownErrorMessage(err, 'Failed to initialize MediaPipe YAMNet.');
        classifierLoadErrorRef.current = msg;
        throw new Error(msg);
      } finally {
        classifierInitPromiseRef.current = null;
      }
    })();

    classifierInitPromiseRef.current = initPromise;
    return initPromise;
  }, []);

  // Track assistant TTS active & trailing settle window so self-speech cannot pollute ring buffer
  useEffect(() => {
    isSpeakingRef.current = isAssistantSpeaking;
    if (isAssistantSpeaking) {
      wasSpeakingRef.current = true;
      suppressUntilMsRef.current = Number.POSITIVE_INFINITY;
    } else if (wasSpeakingRef.current) {
      wasSpeakingRef.current = false;
      suppressUntilMsRef.current = Date.now() + 750;
    } else {
      suppressUntilMsRef.current = 0;
    }
  }, [isAssistantSpeaking]);

  // Acquire & cleanly release microphone AudioContext + load local MediaPipe YAMNet model
  // Only initializes when BOTH feature flag (or experimental opt-in) AND monitoringRequested are true.
  const acousticPipelineShouldRun = autoDetectionEnabled && monitoringRequested;
  useEffect(() => {
    if (!acousticPipelineShouldRun || typeof window === 'undefined') {
      setClassifierStatus((prev) => (prev === 'UNAVAILABLE' ? prev : 'IDLE'));
      if (diagRef.current.pcmCallbackCount !== 0 || diagRef.current.inferenceCount !== 0) {
        emitDiagnostics(EMPTY_DIAG_STATE);
      }
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setClassifierStatus('UNAVAILABLE');
      setClassifierNote('Browser microphone capture API unavailable — use manual or voice commands.');
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let sourceNode: MediaStreamAudioSourceNode | null = null;
    let processorNode: ScriptProcessorNode | null = null;
    let silentGain: GainNode | null = null;
    let inferTimer: ReturnType<typeof setInterval> | null = null;

    const ringBuffer = new Float32Array(YAMNET_WINDOW_SAMPLES);
    const orderedBuffer = new Float32Array(YAMNET_WINDOW_SAMPLES);
    const writePosRef = { current: 0 };
    const latestRmsRef = { current: 0 };
    const latestPeakRef = { current: 0 };
    let pcmCallbacks = 0;
    let totalSamplesCaptured = 0;
    let total16kSamplesWritten = 0;
    let inferenceCounter = 0;

    const startLocalAudioPipeline = async () => {
      try {
        classifierLoadErrorRef.current = null;
        setClassifierStatus('LOADING');
        setClassifierNote(null);

        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          setClassifierStatus('UNAVAILABLE');
          setClassifierNote('Web Audio API unavailable in this browser.');
          return;
        }

        // Instantiate and resume AudioContext as early as possible before awaits so gesture activation stays fresh
        audioCtx = new AudioCtx();
        if (audioCtx.state === 'suspended') {
          void audioCtx.resume().catch(() => {});
        }

        // Disable echoCancellation / noiseSuppression / autoGainControl so speaker-played
        // and external ambient horns/engines reach YAMNet unfiltered.
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          video: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          if (audioCtx.state !== 'closed') void audioCtx.close().catch(() => {});
          return;
        }

        const primaryTrack = stream.getAudioTracks()[0] ?? null;
        const trackSettings = primaryTrack?.getSettings?.();
        const resolvedTrackInfo: EnvironmentalTrackInfo = {
          echoCancellation: trackSettings?.echoCancellation,
          noiseSuppression: trackSettings?.noiseSuppression,
          autoGainControl: trackSettings?.autoGainControl,
          sampleRate: trackSettings?.sampleRate,
        };

        await getOrCreateClassifier();
        if (cancelled) return;

        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {});
        }
        if (cancelled) return;

        const actualSampleRate = audioCtx.sampleRate || 48000;
        resolvedTrackInfo.sampleRate = resolvedTrackInfo.sampleRate ?? actualSampleRate;

        const syncTrackDiag = () => {
          if (cancelled) return;
          emitDiagnostics((prev) => ({
            ...prev,
            audioCtxState: audioCtx?.state ?? 'uninitialized',
            trackMuted: primaryTrack ? Boolean(primaryTrack.muted) : null,
            trackReadyState: primaryTrack?.readyState ?? null,
          }));
        };

        audioCtx.onstatechange = syncTrackDiag;
        if (primaryTrack) {
          primaryTrack.onmute = syncTrackDiag;
          primaryTrack.onunmute = syncTrackDiag;
          primaryTrack.onended = () => {
            if (cancelled) return;
            syncTrackDiag();
            setClassifierNote('Microphone track ended unexpectedly — toggle Ambient Monitor to restart.');
          };
        }

        sourceNode = audioCtx.createMediaStreamSource(stream);
        processorNode = audioCtx.createScriptProcessor(4096, 1, 1);
        silentGain = audioCtx.createGain();
        silentGain.gain.value = 0;

        processorNode.onaudioprocess = (ev) => {
          const now = Date.now();
          pcmCallbacks += 1;
          if (isSpeakingRef.current || now < suppressUntilMsRef.current) {
            latestRmsRef.current = 0;
            latestPeakRef.current = 0;
            return;
          }
          const ch0 = ev.inputBuffer.getChannelData(0);
          const stats = computePcmStats(ch0);
          latestRmsRef.current = stats.rms;
          latestPeakRef.current = stats.peak;
          const written16k = writeDownsampledIntoRing(ch0, actualSampleRate, ringBuffer, writePosRef);
          totalSamplesCaptured += ch0.length;
          total16kSamplesWritten += written16k;
        };

        sourceNode.connect(processorNode);
        processorNode.connect(silentGain);
        silentGain.connect(audioCtx.destination);

        const startedAtMs = Date.now();
        setClassifierStatus('ACTIVE');
        setClassifierNote(null);
        emitDiagnostics({
          ...EMPTY_DIAG_STATE,
          audioCtxState: audioCtx.state,
          actualSampleRate,
          trackMuted: primaryTrack ? Boolean(primaryTrack.muted) : null,
          trackReadyState: primaryTrack?.readyState ?? null,
          trackInfo: resolvedTrackInfo,
        });

        inferTimer = setInterval(() => {
          if (cancelled) return;
          const now = Date.now();
          const rms = latestRmsRef.current;
          const peak = latestPeakRef.current;
          const levelPct = Math.min(100, Math.round(Math.sqrt(rms) * 220));
          const ctxState = audioCtx?.state ?? 'closed';
          const trackMutedNow = primaryTrack ? Boolean(primaryTrack.muted) : null;
          const trackReadyNow = primaryTrack?.readyState ?? null;

          if (ctxState === 'suspended') {
            void audioCtx?.resume().catch(() => {});
          }

          if (isSpeakingRef.current || now < suppressUntilMsRef.current) {
            emitDiagnostics((prev) => ({
              ...prev,
              micLevelPct: 0,
              rmsAmplitude: 0,
              peakAmplitude: 0,
              pcmCallbackCount: pcmCallbacks,
              samplesCaptured: total16kSamplesWritten,
              audioCtxState: ctxState,
              trackMuted: trackMutedNow,
              trackReadyState: trackReadyNow,
            }));
            return;
          }

          // Wait until ~0.9s (14,400 samples @ 16kHz) are filled so the first YAMNet frame is mostly real audio
          const bufferReady = total16kSamplesWritten >= Math.floor(YAMNET_WINDOW_SAMPLES * 0.9);

          if (!bufferReady) {
            emitDiagnostics((prev) => ({
              ...prev,
              micLevelPct: levelPct,
              rmsAmplitude: rms,
              peakAmplitude: peak,
              pcmCallbackCount: pcmCallbacks,
              samplesCaptured: total16kSamplesWritten,
              audioCtxState: ctxState,
              trackMuted: trackMutedNow,
              trackReadyState: trackReadyNow,
            }));

            if (now - startedAtMs >= 2200 && pcmCallbacks === 0) {
              setClassifierNote(
                ctxState === 'suspended'
                  ? 'AudioContext is suspended — browser blocked audio capture outside a click gesture. Toggle Ambient Monitor to resume.'
                  : trackMutedNow
                    ? 'Microphone track is muted by OS/browser or preempted by another capture stream.'
                    : 'Web Audio opened, but 0 PCM callbacks have fired after 2s — check browser microphone access or test via Local Audio File below.'
              );
            }
            return;
          }

          const cls = classifierRef.current;
          if (!cls) return;

          // Linearize circular 15,600-sample (0.975s) 16 kHz buffer in chronological order
          const pos = writePosRef.current;
          const tailLen = YAMNET_WINDOW_SAMPLES - pos;
          orderedBuffer.set(ringBuffer.subarray(pos), 0);
          orderedBuffer.set(ringBuffer.subarray(0, pos), tailLen);

          try {
            const results = cls.classify(orderedBuffer, TARGET_SAMPLE_RATE);
            const categories = extractCategoriesFromClassifierResults(results);

            inferenceCounter += 1;

            const currentMinConf = engineRef.current.getConfig().minConfidence;
            const topPredictions = categories
              .slice(0, 6)
              .map((c) => ({ label: c.categoryName, score: c.score }));
            const belowThresholdTraffic = extractTrafficCandidatesBelowThreshold(
              categories,
              currentMinConf
            );

            emitDiagnostics({
              micLevelPct: levelPct,
              rmsAmplitude: rms,
              peakAmplitude: peak,
              pcmCallbackCount: pcmCallbacks,
              samplesCaptured: total16kSamplesWritten,
              audioCtxState: ctxState,
              actualSampleRate,
              trackMuted: trackMutedNow,
              trackReadyState: trackReadyNow,
              inferenceCount: inferenceCounter,
              topPredictions,
              belowThresholdTraffic,
              trackInfo: resolvedTrackInfo,
            });

            if (trackMutedNow) {
              setClassifierNote(
                'Microphone track is muted (track.muted=true). Unmute input or test Local Audio File below.'
              );
            } else if (inferenceCounter >= 2 && peak === 0) {
              setClassifierNote(
                speechRecognitionActiveRef.current
                  ? 'PCM stream is all zeros while SpeechRecognition is active — browser speech recognition may be holding exclusive mic capture. Try stopping Voice Mic and using Start Ambient Monitor alone, or test a Local Audio File below.'
                  : 'PCM stream is open but receiving 0.0 amplitude — check OS input device/volume or browser mic permissions.'
              );
            } else if (categories.length === 0) {
              setClassifierNote('YAMNet classify() returned 0 prediction categories.');
            } else {
              setClassifierNote(null);
            }

            const evaluation = evaluateAudioCategories(categories, currentMinConf);
            const nextSnap = engineRef.current.ingestEvaluation(evaluation, now);
            commitSnapshot(nextSnap);
          } catch (inferErr) {
            const errMsg = formatUnknownErrorMessage(inferErr, 'Inference call failed.');
            setClassifierNote(`YAMNet inference error: ${errMsg}`);
            const nextSnap = engineRef.current.tickQuiet(now);
            commitSnapshot(nextSnap);
          }
        }, INFERENCE_INTERVAL_MS);
      } catch (err) {
        if (cancelled) return;
        const msg = formatUnknownErrorMessage(err, 'Unable to start audio classification.');
        classifierLoadErrorRef.current = msg;
        setClassifierStatus('UNAVAILABLE');
        setClassifierNote(
          /permission|denied|notallowed/i.test(msg)
            ? 'Microphone permission denied — allow mic access, test a Local Audio File, or use manual traffic commands.'
            : `Audio classifier initialization error: ${msg}`
        );
      }
    };

    void startLocalAudioPipeline();

    return () => {
      cancelled = true;
      if (inferTimer) clearInterval(inferTimer);
      try {
        processorNode?.disconnect();
        sourceNode?.disconnect();
        silentGain?.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      stream?.getTracks().forEach((track) => track.stop());
      if (audioCtx && audioCtx.state !== 'closed') {
        void audioCtx.close().catch(() => {});
      }
    };
  }, [acousticPipelineShouldRun, commitSnapshot, emitDiagnostics, getOrCreateClassifier]);

  /**
   * Temporary browser-local audio file test: decodes a user-selected audio recording in memory
   * without uploading, resamples to 16 kHz, and steps 0.975s slices through the exact same
   * MediaPipe YAMNet classifier and EnvironmentalTrafficEngine.
   */
  const runLocalAudioFileTest = useCallback(
    async (file: File) => {
      if (typeof window === 'undefined') return;
      setFileTestStatus('RUNNING');
      setClassifierNote(null);

      let decodeCtx: AudioContext | null = null;
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          throw new Error('Web Audio API unavailable to decode audio file.');
        }

        const arrayBuf = await file.arrayBuffer();
        decodeCtx = new AudioCtx();
        const audioBuffer = await decodeCtx.decodeAudioData(arrayBuf.slice(0));

        // Mix down all channels to mono Float32Array
        const len = audioBuffer.length;
        const chCount = Math.max(1, audioBuffer.numberOfChannels);
        const mono = new Float32Array(len);
        for (let c = 0; c < chCount; c++) {
          const data = audioBuffer.getChannelData(c);
          for (let i = 0; i < len; i++) {
            mono[i] += data[i] / chCount;
          }
        }

        const pcm16k = downsampleMonoTo16kHz(mono, audioBuffer.sampleRate);
        if (pcm16k.length === 0) {
          throw new Error('Decoded audio file contains 0 PCM samples.');
        }

        const classifier = await getOrCreateClassifier();
        const minConf = engineRef.current.getConfig().minConfidence;

        // Build 1.0s hops of 15,600 samples across the decoded recording
        const windows: Float32Array[] = [];
        if (pcm16k.length <= YAMNET_WINDOW_SAMPLES) {
          const padded = new Float32Array(YAMNET_WINDOW_SAMPLES);
          padded.set(pcm16k, 0);
          windows.push(padded);
        } else {
          for (let start = 0; start + 4000 <= pcm16k.length; start += TARGET_SAMPLE_RATE) {
            const slice = new Float32Array(YAMNET_WINDOW_SAMPLES);
            const copyLen = Math.min(YAMNET_WINDOW_SAMPLES, pcm16k.length - start);
            slice.set(pcm16k.subarray(start, start + copyLen), 0);
            windows.push(slice);
          }
        }

        const peakScores = new Map<string, number>();
        const familySet = new Set<TrafficSoundFamily>();
        let peakRms = 0;

        // Align simulated 1s timestamps so the final slice lands on Date.now()
        const endTs = Date.now();
        const startTs = endTs - Math.max(0, windows.length - 1) * 1000;
        engineRef.current.clearManual(startTs - 1000);
        let finalSnap = engineRef.current.tickQuiet(startTs - 1000);

        for (let idx = 0; idx < windows.length; idx++) {
          const slice = windows[idx];
          const stats = computePcmStats(slice);
          if (stats.rms > peakRms) peakRms = stats.rms;

          const results = classifier.classify(slice, TARGET_SAMPLE_RATE);
          const categories = extractCategoriesFromClassifierResults(results);

          for (const cat of categories) {
            const prev = peakScores.get(cat.categoryName) ?? 0;
            if (cat.score > prev) peakScores.set(cat.categoryName, cat.score);
          }

          const evaluation = evaluateAudioCategories(categories, minConf);
          for (const fam of evaluation.families) {
            familySet.add(fam);
          }

          finalSnap = engineRef.current.ingestEvaluation(evaluation, startTs + idx * 1000);
          commitSnapshot(finalSnap);
        }

        const mergedPeakCategories = Array.from(peakScores.entries())
          .map(([categoryName, score]) => ({ categoryName, score }))
          .sort((a, b) => b.score - a.score);

        setFileTestStatus('DONE');
        setFileTestSummary({
          fileName: file.name,
          durationSec: Number(audioBuffer.duration.toFixed(2)),
          sampleRate: audioBuffer.sampleRate,
          windowsAnalyzed: windows.length,
          peakRms: Number(peakRms.toFixed(4)),
          topPredictions: mergedPeakCategories
            .slice(0, 6)
            .map((c) => ({ label: c.categoryName, score: c.score })),
          belowThresholdTraffic: extractTrafficCandidatesBelowThreshold(
            mergedPeakCategories,
            minConf
          ),
          detectedFamilies: Array.from(familySet).map(formatSoundFamilyLabel),
          finalState: finalSnap.state,
          error: null,
        });
      } catch (err) {
        const msg = formatUnknownErrorMessage(err, 'Unable to classify local audio file.');
        setFileTestStatus('ERROR');
        setClassifierNote(`Local file test error: ${msg}`);
        setFileTestSummary({
          fileName: file.name,
          durationSec: 0,
          sampleRate: 0,
          windowsAnalyzed: 0,
          peakRms: 0,
          topPredictions: [],
          belowThresholdTraffic: [],
          detectedFamilies: [],
          finalState: snapshotRef.current.state,
          error: msg,
        });
      } finally {
        if (decodeCtx && decodeCtx.state !== 'closed') {
          void decodeCtx.close().catch(() => {});
        }
      }
    },
    [commitSnapshot, getOrCreateClassifier]
  );

  const markPausedByTraffic = useCallback(() => {
    pausedByTrafficRef.current = true;
    setPausedByTraffic(true);
  }, []);

  const activateManualTraffic = useCallback(
    (mode: 'STUCK' | 'AHEAD', didPauseGps: boolean) => {
      if (didPauseGps) {
        pausedByTrafficRef.current = true;
        setPausedByTraffic(true);
      }
      const next = engineRef.current.activateManual(mode, Date.now());
      commitSnapshot(next);
      return next;
    },
    [commitSnapshot]
  );

  const clearTrafficManual = useCallback(() => {
    const next = engineRef.current.clearManual(Date.now());
    commitSnapshot(next);
    return next;
  }, [commitSnapshot]);

  const consumeTrafficGpsPause = useCallback((): boolean => {
    const wasPaused = pausedByTrafficRef.current;
    pausedByTrafficRef.current = false;
    setPausedByTraffic(false);
    return wasPaused;
  }, []);

  const clearTrafficGpsPauseFlag = useCallback(() => {
    pausedByTrafficRef.current = false;
    setPausedByTraffic(false);
  }, []);

  const setSensitivity = useCallback((level: TrafficSensitivityLevel) => {
    setSensitivityState(level);
    engineRef.current.setSensitivity(level);
    const preset = TRAFFIC_SENSITIVITY_PRESETS[level];
    setSnapshot((prev) => ({
      ...prev,
      windowSeconds: Math.round(preset.rollingWindowMs / 1000),
      requiredSustainedSeconds: preset.minSustainedSeconds,
    }));
  }, []);

  const telemetry = useMemo<EnvironmentalTrafficTelemetry>(
    () => ({
      autoDetectionEnabled,
      state: snapshot.state,
      activationSource: snapshot.activationSource,
      sensitivity,
      classifierStatus,
      classifierNote,
      activeFamilies: snapshot.activeFamilies,
      familyLabels: snapshot.activeFamilies.map(formatSoundFamilyLabel),
      activeSecondsInWindow: snapshot.activeSecondsInWindow,
      windowSeconds: snapshot.windowSeconds,
      requiredSustainedSeconds: snapshot.requiredSustainedSeconds,
      minConfidencePct: Math.round(TRAFFIC_SENSITIVITY_PRESETS[sensitivity].minConfidence * 100),
      latestConfidence: snapshot.latestConfidence,
      recoverySecondsRemaining: Math.ceil(snapshot.recoveryRemainingMs / 1000),
      episodeId: snapshot.episodeId,
      pausedByTraffic,
      micLevelPct: EMPTY_DIAG_STATE.micLevelPct,
      rmsAmplitude: EMPTY_DIAG_STATE.rmsAmplitude,
      peakAmplitude: EMPTY_DIAG_STATE.peakAmplitude,
      pcmCallbackCount: EMPTY_DIAG_STATE.pcmCallbackCount,
      samplesCaptured: EMPTY_DIAG_STATE.samplesCaptured,
      audioCtxState: EMPTY_DIAG_STATE.audioCtxState,
      actualSampleRate: EMPTY_DIAG_STATE.actualSampleRate,
      trackMuted: EMPTY_DIAG_STATE.trackMuted,
      trackReadyState: EMPTY_DIAG_STATE.trackReadyState,
      speechRecognitionActive,
      inferenceCount: EMPTY_DIAG_STATE.inferenceCount,
      topPredictions: EMPTY_DIAG_STATE.topPredictions,
      belowThresholdTraffic: EMPTY_DIAG_STATE.belowThresholdTraffic,
      trackInfo: EMPTY_DIAG_STATE.trackInfo,
      fileTestStatus,
      fileTestSummary,
    }),
    [
      autoDetectionEnabled,
      snapshot,
      sensitivity,
      classifierStatus,
      classifierNote,
      pausedByTraffic,
      speechRecognitionActive,
      fileTestStatus,
      fileTestSummary,
    ]
  );

  return {
    telemetry,
    diagnosticsStore,
    setSensitivity,
    runLocalAudioFileTest,
    markPausedByTraffic,
    activateManualTraffic,
    clearTrafficManual,
    consumeTrafficGpsPause,
    clearTrafficGpsPauseFlag,
  };
}
