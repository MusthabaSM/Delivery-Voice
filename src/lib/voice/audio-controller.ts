import { VoiceAudioQueue, type QueueItemLifecycle } from '@/lib/voice/audio-queue';
import type { OrchestratedCue } from '@/lib/voice/orchestrator/decision-engine';
import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';

export type HonestAudioOutcome = QueueItemLifecycle;

export interface SpokenLogEntry {
  id: string;
  cueKey: string;
  orderId: string;
  category: string;
  source: string;
  language: SupportedVoiceLanguage;
  spokenText: string;
  ttsProvider: string;
  fallbackUsed: boolean;
  fallbackReason: string | null;
  outcome: HonestAudioOutcome;
  reason?: string;
  progressM: number;
  at: string;
}

function findMatchingBrowserVoice(lang: SupportedVoiceLanguage): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (lang === 'ta') {
    return voices.find((v) => v.lang.toLowerCase().startsWith('ta')) ?? null;
  }
  if (lang === 'hi') {
    return voices.find((v) => v.lang.toLowerCase().startsWith('hi')) ?? null;
  }
  // Never silently substitute English for Tamil/Hindi script; Tanglish/Hinglish use en-IN / en*
  return (
    voices.find((v) => v.lang.toLowerCase() === 'en-in') ??
    voices.find((v) => v.lang.toLowerCase().startsWith('en')) ??
    null
  );
}

/**
 * Single authoritative voice playback controller owning one serialized VoiceAudioQueue,
 * active HTMLAudioElement / SpeechSynthesis handle, fetch abort controller, and
 * honest autoplay / error / cancellation reporting.
 */
export class VoicePlaybackController {
  readonly queue = new VoiceAudioQueue();
  private audioUnlocked = false;
  private generation = 0;
  private activeAudio: HTMLAudioElement | null = null;
  private activeAudioUrl: string | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private activeTtsAbort: AbortController | null = null;
  private activeCueEssential = false;
  private conversationalActive = false;
  private activeSpokenText: string | null = null;
  private lastCancellationReason: string | null = null;
  private idleWaiters = new Set<() => void>();
  private playbackStartedAtMs = 0;
  private lastPlaybackError: string | null = null;
  private activePlayResolve: ((res: { ok: boolean; outcome: QueueItemLifecycle; reason?: string }) => void) | null = null;
  private speakingListener: ((speaking: boolean, spokenText?: string) => void) | null = null;

  /** Registers a listener invoked whenever active TTS output starts or stops. */
  setSpeakingListener(listener: ((speaking: boolean, spokenText?: string) => void) | null): void {
    this.speakingListener = listener;
  }

  isAudioUnlocked(): boolean {
    return this.audioUnlocked;
  }

  /** Must be invoked inside a direct user click handler to satisfy browser autoplay rules. */
  unlockAudio(): void {
    this.audioUnlocked = true;
    if (typeof window !== 'undefined') {
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          if (ctx.state === 'suspended') {
            void ctx.resume().catch(() => { });
          }
          void ctx.close().catch(() => { });
        }
      } catch {
        // Ignore non-critical audio context unlock probe failures
      }
      if ('speechSynthesis' in window) {
        try {
          window.speechSynthesis.getVoices();
        } catch {
          // Ignore
        }
      }
    }
  }

  private stopActiveHandles(reason: string): void {
    this.generation += 1;
    this.activeTtsAbort?.abort();
    this.activeTtsAbort = null;

    if (this.activeAudio) {
      try {
        this.activeAudio.pause();
        this.activeAudio.onended = null;
        this.activeAudio.onerror = null;
        this.activeAudio.removeAttribute('src');
        this.activeAudio.load();
      } catch {
        // Ignore
      }
      this.activeAudio = null;
    }
    if (this.activeAudioUrl) {
      try {
        URL.revokeObjectURL(this.activeAudioUrl);
      } catch {
        // Ignore
      }
      this.activeAudioUrl = null;
    }

    this.activeUtterance = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }

    this.activeCueEssential = false;
    this.conversationalActive = false;
    this.activeSpokenText = null;
    this.lastCancellationReason = reason;
    this.playbackStartedAtMs = 0;
    if (this.activePlayResolve) {
      const resolveFn = this.activePlayResolve;
      this.activePlayResolve = null;
      resolveFn({ ok: false, outcome: 'CANCELLED', reason });
    }
    this.notifyIdleWaiters();
  }

  getActiveSpokenText(): string | null {
    return this.activeSpokenText;
  }

  getLastCancellationReason(): string | null {
    return this.lastCancellationReason;
  }

  private notifyIdleWaiters(): void {
    if (this.isActivelyPlaying()) return;
    for (const notify of this.idleWaiters) {
      notify();
    }
    this.idleWaiters.clear();
  }

  isConversationalActive(): boolean {
    return this.conversationalActive;
  }

  waitUntilIdle(maxWaitMs = 4500): Promise<void> {
    if (!this.isActivelyPlaying()) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.idleWaiters.delete(onDone);
        resolve();
      }, maxWaitMs);
      const onDone = () => {
        clearTimeout(timer);
        resolve();
      };
      this.idleWaiters.add(onDone);
    });
  }

  isActivelyPlaying(): boolean {
    return Boolean(
      this.activePlayResolve || this.activeTtsAbort || this.activeAudio || this.activeUtterance
    );
  }

  getActivePlaybackElapsedMs(nowMs = Date.now()): number {
    if (!this.isActivelyPlaying() || this.playbackStartedAtMs === 0) return 0;
    return Math.max(0, nowMs - this.playbackStartedAtMs);
  }

  getLastPlaybackError(): string | null {
    return this.lastPlaybackError;
  }

  isSpeechSynthesisBusy(): boolean {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
    try {
      return Boolean(window.speechSynthesis.speaking || window.speechSynthesis.pending);
    } catch {
      return false;
    }
  }

  isEssentialPlaybackActive(): boolean {
    return this.activeCueEssential;
  }

  /**
   * Immediately stops non-essential assistant chatter (e.g. summaries, error hints, confirmations)
   * while protecting essential safety / imminent turn cues.
   */
  interruptNonEssential(reason = 'Interrupted by rider'): boolean {
    const hasActive = Boolean(
      this.activePlayResolve || this.activeTtsAbort || this.activeAudio || this.activeUtterance
    );
    if (!hasActive || this.activeCueEssential || this.conversationalActive) {
      return false;
    }
    this.stopActiveHandles(reason);
    this.speakingListener?.(false);
    return true;
  }

  cancelAll(reason = 'Navigation context changed'): void {
    this.stopActiveHandles(reason);
    this.queue.reset();
    this.speakingListener?.(false);
  }

  /**
   * Immediately interrupts active speech and expires pending queued chatter upon genuine rider barge-in
   * (or explicit Tap-to-Interrupt), preserving queue history so cancelled narration never replays.
   */
  cancelAllForBargeIn(reason = 'Rider interrupted speech'): boolean {
    const hadPending = this.queue.getPending().length > 0;
    const hadActive = Boolean(
      this.activePlayResolve ||
      this.activeTtsAbort ||
      this.activeAudio ||
      this.activeUtterance ||
      this.queue.isPlaying()
    );
    this.stopActiveHandles(reason);
    this.queue.forceRecoverStuckQueue(reason);
    this.speakingListener?.(false);
    return hadActive || hadPending;
  }

  getGeneration(): number {
    return this.generation;
  }

  async playCueNow(
    cue: OrchestratedCue,
    opts?: {
      essential?: boolean;
      conversational?: boolean;
      isStillValid?: () => boolean;
      onResolved?: (meta: {
        ttsProvider: string;
        fallbackUsed: boolean;
        fallbackReason: string | null;
        outcome: QueueItemLifecycle;
        reason?: string;
      }) => void;
    }
  ): Promise<{ ok: boolean; outcome: QueueItemLifecycle; reason?: string }> {
    if (opts?.isStillValid && !opts.isStillValid()) {
      opts.onResolved?.({
        ttsProvider: 'expired',
        fallbackUsed: false,
        fallbackReason: null,
        outcome: 'EXPIRED',
        reason: 'Superseded or passed before speech started',
      });
      return { ok: false, outcome: 'EXPIRED', reason: 'expired_before_start' };
    }

    if (typeof window === 'undefined') {
      opts?.onResolved?.({
        ttsProvider: 'text-only',
        fallbackUsed: false,
        fallbackReason: 'Non-browser environment',
        outcome: 'TEXT_ONLY',
        reason: 'text_only',
      });
      return { ok: false, outcome: 'TEXT_ONLY', reason: 'text_only' };
    }

    if (!this.audioUnlocked) {
      opts?.onResolved?.({
        ttsProvider: 'text-only',
        fallbackUsed: false,
        fallbackReason: 'Click Enable Voice Guidance to unlock browser audio',
        outcome: 'BLOCKED_AUTOPLAY',
        reason: 'blocked_by_autoplay_unlock_required',
      });
      return { ok: false, outcome: 'BLOCKED_AUTOPLAY', reason: 'blocked_by_autoplay' };
    }

    // Prevent concurrent playCueNow() calls from overwriting activePlayResolve or SpeechSynthesis handles
    if (this.isActivelyPlaying()) {
      this.stopActiveHandles('Superseded by newer speech request');
    }
    const myGen = this.generation;

    const isEssentialCue =
      opts?.essential ??
      ['IMMINENT_TURN', 'CONFLICT_CAUTION', 'OFF_ROUTE_REASSESS', 'DESTINATION_ARRIVED', 'FINAL_APPROACH_ENTRANCE'].includes(
        cue.category
      );
    this.activeCueEssential = isEssentialCue;
    this.conversationalActive = Boolean(opts?.conversational);
    this.activeSpokenText = cue.spokenText;
    this.playbackStartedAtMs = Date.now();
    this.speakingListener?.(true, cue.spokenText);
    try {
      const res = await this.executePlayback(cue, myGen, opts);
      if (!res.ok && res.outcome === 'FAILED' && res.reason) {
        this.lastPlaybackError = res.reason;
      } else if (res.ok) {
        this.lastPlaybackError = null;
      }
      return res;
    } finally {
      // If interrupted/cancelled (generation incremented), cancel/interrupt already emitted speakingListener(false)
      if (this.generation === myGen) {
        this.activeCueEssential = false;
        this.conversationalActive = false;
        this.activeSpokenText = null;
        this.playbackStartedAtMs = 0;
        this.speakingListener?.(false);
        this.notifyIdleWaiters();
      }
    }
  }

  private async executePlayback(
    cue: OrchestratedCue,
    myGen: number,
    opts?: {
      isStillValid?: () => boolean;
      onResolved?: (meta: {
        ttsProvider: string;
        fallbackUsed: boolean;
        fallbackReason: string | null;
        outcome: QueueItemLifecycle;
        reason?: string;
      }) => void;
    }
  ): Promise<{ ok: boolean; outcome: QueueItemLifecycle; reason?: string }> {
    if (opts?.isStillValid && !opts.isStillValid()) {
      opts.onResolved?.({
        ttsProvider: 'expired',
        fallbackUsed: false,
        fallbackReason: null,
        outcome: 'EXPIRED',
        reason: 'Expired before TTS start',
      });
      return { ok: false, outcome: 'EXPIRED', reason: 'expired_before_tts' };
    }

    // 1. Browser SpeechSynthesis when matching voice is verified present
    const matchingVoice = findMatchingBrowserVoice(cue.language);
    if (matchingVoice && 'speechSynthesis' in window) {
      const browserRes = await new Promise<{ ok: boolean; outcome: QueueItemLifecycle; reason?: string }>(
        (resolve) => {
          this.activePlayResolve = resolve;
          try {
            const utt = new SpeechSynthesisUtterance(cue.spokenText);
            utt.voice = matchingVoice;
            utt.lang = matchingVoice.lang;
            // Hold a strong reference so Chromium does not GC the utterance before onend fires
            this.activeUtterance = utt;
            // Smart stall probe: only recover early if SpeechSynthesis silently stopped speaking
            // without emitting onend; never cut off legitimate active speech mid-sentence.
            let speechStartedAt = 0;
            let quietProbesAfterStart = 0;
            let startProbeTimer: ReturnType<typeof setTimeout> | null = null;
            let postStartMonitor: ReturnType<typeof setInterval> | null = null;
            let guardTimer: ReturnType<typeof setTimeout> | null = null;

            const clearSpeechTimers = () => {
              if (startProbeTimer) clearTimeout(startProbeTimer);
              if (postStartMonitor) clearInterval(postStartMonitor);
              if (guardTimer) clearTimeout(guardTimer);
              startProbeTimer = null;
              postStartMonitor = null;
              guardTimer = null;
            };

            guardTimer = setTimeout(() => {
              clearSpeechTimers();
              this.activeUtterance = null;
              this.activePlayResolve = null;
              try {
                window.speechSynthesis.cancel();
              } catch {
                // Ignore
              }
              resolve({ ok: true, outcome: 'SPOKEN' });
            }, 24000);

            startProbeTimer = setTimeout(() => {
              if (this.activeUtterance === utt && speechStartedAt === 0 && !this.isSpeechSynthesisBusy()) {
                clearSpeechTimers();
                this.activeUtterance = null;
                this.activePlayResolve = null;
                try {
                  window.speechSynthesis.cancel();
                } catch {
                  // Ignore
                }
                resolve({
                  ok: false,
                  outcome: 'FAILED',
                  reason: 'Browser SpeechSynthesis ended without callback',
                });
              }
            }, 4500);

            (utt as SpeechSynthesisUtterance & { onstart?: (() => void) | null }).onstart = () => {
              speechStartedAt = Date.now();
              quietProbesAfterStart = 0;
              if (startProbeTimer) {
                clearTimeout(startProbeTimer);
                startProbeTimer = null;
              }
              postStartMonitor = setInterval(() => {
                if (this.activeUtterance !== utt) {
                  clearSpeechTimers();
                  return;
                }
                if (!this.isSpeechSynthesisBusy()) {
                  quietProbesAfterStart += 1;
                  if (quietProbesAfterStart >= 2) {
                    clearSpeechTimers();
                    this.activeUtterance = null;
                    this.activePlayResolve = null;
                    resolve({
                      ok: true,
                      outcome: 'SPOKEN',
                      reason: 'SpeechSynthesis quiet after start without onend',
                    });
                  }
                } else {
                  quietProbesAfterStart = 0;
                }
              }, 1500);
            };

            utt.onend = () => {
              clearSpeechTimers();
              this.activeUtterance = null;
              this.activePlayResolve = null;
              if (this.generation !== myGen) {
                resolve({ ok: false, outcome: 'CANCELLED', reason: 'Cancelled during speech' });
              } else {
                resolve({ ok: true, outcome: 'SPOKEN' });
              }
            };
            utt.onerror = (ev) => {
              clearSpeechTimers();
              this.activeUtterance = null;
              this.activePlayResolve = null;
              const isInterrupted = ev.error === 'interrupted' || ev.error === 'canceled';
              if (this.generation !== myGen || isInterrupted) {
                resolve({ ok: false, outcome: 'CANCELLED', reason: `Browser speech ${ev.error}` });
              } else {
                resolve({ ok: false, outcome: 'FAILED', reason: `Browser TTS error: ${ev.error}` });
              }
            };
            window.speechSynthesis.speak(utt);
          } catch (err) {
            this.activePlayResolve = null;
            resolve({
              ok: false,
              outcome: 'FAILED',
              reason: err instanceof Error ? err.message : 'Browser speech error',
            });
          }
        }
      );

      if (browserRes.outcome === 'CANCELLED' || myGen !== this.generation) {
        opts?.onResolved?.({
          ttsProvider: `browser-tts (${matchingVoice.name})`,
          fallbackUsed: false,
          fallbackReason: null,
          outcome: 'CANCELLED',
          reason: browserRes.reason,
        });
        return { ok: false, outcome: 'CANCELLED', reason: browserRes.reason };
      }

      if (browserRes.ok) {
        opts?.onResolved?.({
          ttsProvider: `browser-tts (${matchingVoice.name})`,
          fallbackUsed: false,
          fallbackReason: null,
          outcome: 'SPOKEN',
        });
        return browserRes;
      }
      // On non-cancelled browser TTS failure, continue cleanly to server /api/voice/tts fallback
    }

    // 2. Server-routed TTS (Sarvam AI if configured -> eSpeak NG WAV fallback)
    const abortCtrl = new AbortController();
    this.activeTtsAbort = abortCtrl;
    let timedOut = false;
    const fetchTimeout = setTimeout(() => {
      timedOut = true;
      abortCtrl.abort();
    }, 8000);
    try {
      const res = await fetch('/api/voice/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lang: cue.language,
          text: cue.spokenText.slice(0, 300),
          requestedProvider: 'auto',
        }),
        signal: abortCtrl.signal,
      });

      if (this.generation !== myGen) {
        opts?.onResolved?.({
          ttsProvider: 'cancelled',
          fallbackUsed: false,
          fallbackReason: null,
          outcome: 'CANCELLED',
          reason: 'Context changed during TTS fetch',
        });
        return { ok: false, outcome: 'CANCELLED', reason: 'cancelled_context_change' };
      }

      if (opts?.isStillValid && !opts.isStillValid()) {
        opts.onResolved?.({
          ttsProvider: 'expired',
          fallbackUsed: false,
          fallbackReason: null,
          outcome: 'EXPIRED',
          reason: 'Expired during TTS synthesis latency',
        });
        return { ok: false, outcome: 'EXPIRED', reason: 'expired_during_tts_fetch' };
      }

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        const reason = `playback_failed: ${errBody.error ?? res.status}`;
        opts?.onResolved?.({
          ttsProvider: 'text-only',
          fallbackUsed: true,
          fallbackReason: reason,
          outcome: 'FAILED',
          reason,
        });
        return { ok: false, outcome: 'FAILED', reason };
      }

      const provider = res.headers.get('X-TTS-Provider') ?? 'espeak-ng';
      const fallbackUsed = res.headers.get('X-TTS-Fallback-Used') === 'true';
      const fallbackReason = res.headers.get('X-TTS-Fallback-Reason') || null;
      const blob = await res.blob();
      clearTimeout(fetchTimeout);

      if (this.generation !== myGen) {
        return { ok: false, outcome: 'CANCELLED', reason: 'cancelled_before_play' };
      }
      if (opts?.isStillValid && !opts.isStillValid()) {
        opts.onResolved?.({
          ttsProvider: 'expired',
          fallbackUsed: false,
          fallbackReason: null,
          outcome: 'EXPIRED',
          reason: 'Expired before audio buffer playback',
        });
        return { ok: false, outcome: 'EXPIRED', reason: 'expired_before_audio_play' };
      }

      const url = URL.createObjectURL(blob);
      this.activeAudioUrl = url;

      const audioOutcome = await new Promise<{ ok: boolean; outcome: QueueItemLifecycle; reason?: string }>(
        (resolve) => {
          this.activePlayResolve = resolve;
          const audio = new Audio(url);
          this.activeAudio = audio;
          const timer = setTimeout(() => {
            cleanup();
            resolve({ ok: false, outcome: 'FAILED', reason: 'Audio playback safety timeout' });
          }, 22000);

          const cleanup = () => {
            clearTimeout(timer);
            this.activePlayResolve = null;
            if (this.activeAudio === audio) {
              try {
                audio.pause();
                audio.onended = null;
                audio.onerror = null;
                audio.removeAttribute('src');
                audio.load();
              } catch {
                // Ignore
              }
              this.activeAudio = null;
            }
            if (this.activeAudioUrl === url) {
              URL.revokeObjectURL(url);
              this.activeAudioUrl = null;
            }
          };

          audio.onended = () => {
            cleanup();
            if (this.generation !== myGen) {
              resolve({ ok: false, outcome: 'CANCELLED', reason: 'cancelled_mid_audio' });
            } else {
              resolve({ ok: true, outcome: 'SPOKEN' });
            }
          };
          audio.onerror = () => {
            cleanup();
            resolve({ ok: false, outcome: 'FAILED', reason: 'playback_failed_html_audio' });
          };
          void audio.play().catch((playErr: unknown) => {
            cleanup();
            const name = (playErr as { name?: string })?.name ?? '';
            if (name === 'NotAllowedError') {
              this.audioUnlocked = false;
              resolve({
                ok: false,
                outcome: 'BLOCKED_AUTOPLAY',
                reason: 'blocked_by_autoplay',
              });
            } else {
              resolve({
                ok: false,
                outcome: 'FAILED',
                reason: playErr instanceof Error ? `playback_failed: ${playErr.message}` : 'playback_failed',
              });
            }
          });
        }
      );

      opts?.onResolved?.({
        ttsProvider: provider,
        fallbackUsed,
        fallbackReason,
        outcome: audioOutcome.outcome,
        reason: audioOutcome.reason,
      });
      return audioOutcome;
    } catch (err) {
      if (!timedOut && ((err as { name?: string })?.name === 'AbortError' || this.generation !== myGen)) {
        opts?.onResolved?.({
          ttsProvider: 'cancelled',
          fallbackUsed: false,
          fallbackReason: null,
          outcome: 'CANCELLED',
          reason: 'cancelled_abort',
        });
        return { ok: false, outcome: 'CANCELLED', reason: 'cancelled_abort' };
      }
      const reason = timedOut
        ? 'TTS synthesis request timed out'
        : err instanceof Error
          ? err.message
          : 'TTS fetch failed';
      opts?.onResolved?.({
        ttsProvider: 'text-only',
        fallbackUsed: true,
        fallbackReason: reason,
        outcome: 'FAILED',
        reason,
      });
      return { ok: false, outcome: 'FAILED', reason };
    } finally {
      clearTimeout(fetchTimeout);
      if (this.activeTtsAbort === abortCtrl) {
        this.activeTtsAbort = null;
      }
    }
  }
}
