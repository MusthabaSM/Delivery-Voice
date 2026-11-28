import type { OrchestratedCue } from '@/lib/voice/orchestrator/decision-engine';

export type QueueItemLifecycle =
  | 'ELIGIBLE'
  | 'QUEUED'
  | 'PLAYING'
  | 'SPOKEN'
  | 'FAILED'
  | 'CANCELLED'
  | 'TEXT_ONLY'
  | 'BLOCKED_AUTOPLAY'
  | 'SUPPRESSED'
  | 'EXPIRED';

export interface QueuedAudioItem {
  cue: OrchestratedCue;
  enqueuedAtMs: number;
  expiresAtMs: number;
  lifecycle: QueueItemLifecycle;
  reason?: string;
}

export interface AudioQueuePlaybackHandlers {
  play: (cue: OrchestratedCue) => Promise<{ ok: boolean; reason?: string; outcome?: QueueItemLifecycle }>;
  onLifecycle?: (item: QueuedAudioItem) => void | Promise<void>;
}

/**
 * Strictly serialized, priority-ordered audio cue queue with TTL & spatial expiration.
 * Distinguishes ELIGIBLE -> QUEUED -> PLAYING -> SPOKEN/FAILED/EXPIRED/SUPPRESSED.
 */
export class VoiceAudioQueue {
  private queue: QueuedAudioItem[] = [];
  private history = new Map<string, QueuedAudioItem>();
  private playing = false;
  private activeOrderId: string | null = null;
  private currentProgressM = 0;

  setContext(orderId: string | null, progressM: number): void {
    const orderChanged = this.activeOrderId !== null && this.activeOrderId !== orderId;
    this.activeOrderId = orderId;
    this.currentProgressM = progressM;

    if (orderChanged) {
      this.expireAllPending('Active stop changed before playback');
    } else {
      this.pruneExpiredPending();
    }
  }

  enqueue(cues: OrchestratedCue[], nowMs = Date.now()): QueuedAudioItem[] {
    const accepted: QueuedAudioItem[] = [];
    for (const cue of cues) {
      if (this.activeOrderId && cue.orderId !== this.activeOrderId) {
        continue;
      }
      if (this.currentProgressM > cue.expiresAtProgressM) {
        const expired: QueuedAudioItem = {
          cue,
          enqueuedAtMs: nowMs,
          expiresAtMs: nowMs + cue.ttlMs,
          lifecycle: 'EXPIRED',
          reason: 'Already passed spatial expiration before enqueue',
        };
        this.history.set(cue.cueKey, expired);
        continue;
      }
      if (
        this.history.has(cue.cueKey) ||
        this.queue.some((q) => q.cue.cueKey === cue.cueKey)
      ) {
        continue;
      }
      const item: QueuedAudioItem = {
        cue,
        enqueuedAtMs: nowMs,
        expiresAtMs: nowMs + cue.ttlMs,
        lifecycle: 'QUEUED',
      };
      this.queue.push(item);
      accepted.push(item);
    }

    // Priority descending; tie-break by earliest expiration window
    this.queue.sort(
      (a, b) =>
        b.cue.priority - a.cue.priority ||
        a.cue.expiresAtProgressM - b.cue.expiresAtProgressM
    );

    return accepted;
  }

  private expireAllPending(reason: string): void {
    while (this.queue.length > 0) {
      const item = this.queue.shift()!;
      item.lifecycle = 'EXPIRED';
      item.reason = reason;
      this.history.set(item.cue.cueKey, item);
    }
  }

  private pruneExpiredPending(nowMs = Date.now()): QueuedAudioItem[] {
    const expired: QueuedAudioItem[] = [];
    const remaining: QueuedAudioItem[] = [];
    for (const item of this.queue) {
      if (
        nowMs > item.expiresAtMs ||
        this.currentProgressM > item.cue.expiresAtProgressM ||
        (this.activeOrderId !== null && item.cue.orderId !== this.activeOrderId)
      ) {
        item.lifecycle = 'EXPIRED';
        item.reason =
          this.currentProgressM > item.cue.expiresAtProgressM
            ? 'Passed spatial expiration window while queued'
            : 'TTL or order context expired';
        this.history.set(item.cue.cueKey, item);
        expired.push(item);
      } else {
        remaining.push(item);
      }
    }
    this.queue = remaining;
    return expired;
  }

  async drain(handlers: AudioQueuePlaybackHandlers, nowFn: () => number = Date.now): Promise<QueuedAudioItem[]> {
    if (this.playing) return [];
    this.playing = true;
    const processed: QueuedAudioItem[] = [];

    try {
      while (this.queue.length > 0) {
        const expired = this.pruneExpiredPending(nowFn());
        for (const e of expired) {
          processed.push(e);
          await handlers.onLifecycle?.(e);
        }

        const next = this.queue.shift();
        if (!next) break;

        next.lifecycle = 'PLAYING';
        await handlers.onLifecycle?.(next);

        try {
          const outcome = await handlers.play(next.cue);
          next.lifecycle = outcome.outcome ?? (outcome.ok ? 'SPOKEN' : 'FAILED');
          next.reason = outcome.reason;
        } catch (err) {
          next.lifecycle = 'FAILED';
          next.reason = err instanceof Error ? err.message : 'Playback error';
        }

        this.history.set(next.cue.cueKey, next);
        processed.push(next);
        await handlers.onLifecycle?.(next);
      }
    } finally {
      this.playing = false;
    }

    return processed;
  }

  getPending(): QueuedAudioItem[] {
    return [...this.queue];
  }

  getHistory(): QueuedAudioItem[] {
    return Array.from(this.history.values());
  }

  isPlaying(): boolean {
    return this.playing;
  }

  reset(): void {
    this.queue = [];
    this.history.clear();
    this.playing = false;
    this.activeOrderId = null;
    this.currentProgressM = 0;
  }
}
