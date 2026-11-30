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
  private activeTtsAbort: AbortController | null = null;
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
            void ctx.resume().catch(() => {});
          }
          void ctx.close().catch(() => {});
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

  cancelAll(reason = 'Navigation context changed'): void {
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

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }

    if (this.activePlayResolve) {
      const resolveFn = this.activePlayResolve;
      this.activePlayResolve = null;
      resolveFn({ ok: false, outcome: 'CANCELLED', reason });
    }

    this.queue.reset();
    this.speakingListener?.(false);
  }

  getGeneration(): number {
    return this.generation;
  }

  async playCueNow(
    cue: OrchestratedCue,
    opts?: {
      onResolved?: (meta: {
        ttsProvider: string;
        fallbackUsed: boolean;
        fallbackReason: string | null;
        outcome: QueueItemLifecycle;
        reason?: string;
      }) => void;
    }
  ): Promise<{ ok: boolean; outcome: QueueItemLifecycle; reason?: string }> {
    const myGen = this.generation;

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

    this.speakingListener?.(true, cue.spokenText);
    try {
      return await this.executePlayback(cue, myGen, opts);
    } finally {
      this.speakingListener?.(false);
    }
  }

  private async executePlayback(
    cue: OrchestratedCue,
    myGen: number,
    opts?: {
      onResolved?: (meta: {
        ttsProvider: string;
        fallbackUsed: boolean;
        fallbackReason: string | null;
        outcome: QueueItemLifecycle;
        reason?: string;
      }) => void;
    }
  ): Promise<{ ok: boolean; outcome: QueueItemLifecycle; reason?: string }> {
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
            const guardTimer = setTimeout(() => {
              this.activePlayResolve = null;
              resolve({ ok: true, outcome: 'SPOKEN' });
            }, 9000);
            utt.onend = () => {
              clearTimeout(guardTimer);
              this.activePlayResolve = null;
              if (this.generation !== myGen) {
                resolve({ ok: false, outcome: 'CANCELLED', reason: 'Cancelled during speech' });
              } else {
                resolve({ ok: true, outcome: 'SPOKEN' });
              }
            };
            utt.onerror = (ev) => {
              clearTimeout(guardTimer);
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

      if (this.generation !== myGen) {
        return { ok: false, outcome: 'CANCELLED', reason: 'cancelled_before_play' };
      }

      const url = URL.createObjectURL(blob);
      this.activeAudioUrl = url;

      const audioOutcome = await new Promise<{ ok: boolean; outcome: QueueItemLifecycle; reason?: string }>(
        (resolve) => {
          this.activePlayResolve = resolve;
          const audio = new Audio(url);
          this.activeAudio = audio;
          const timer = setTimeout(() => {
            this.activePlayResolve = null;
            resolve({ ok: true, outcome: 'SPOKEN' });
          }, 9500);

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
      if ((err as { name?: string })?.name === 'AbortError' || this.generation !== myGen) {
        opts?.onResolved?.({
          ttsProvider: 'cancelled',
          fallbackUsed: false,
          fallbackReason: null,
          outcome: 'CANCELLED',
          reason: 'cancelled_abort',
        });
        return { ok: false, outcome: 'CANCELLED', reason: 'cancelled_abort' };
      }
      const reason = err instanceof Error ? err.message : 'TTS fetch failed';
      opts?.onResolved?.({
        ttsProvider: 'text-only',
        fallbackUsed: true,
        fallbackReason: reason,
        outcome: 'FAILED',
        reason,
      });
      return { ok: false, outcome: 'FAILED', reason };
    } finally {
      if (this.activeTtsAbort === abortCtrl) {
        this.activeTtsAbort = null;
      }
    }
  }
}
