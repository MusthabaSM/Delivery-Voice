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
  getLiveProgressM?: () => number;
  shouldSpeakCue?: (cue: OrchestratedCue) => boolean;
}

/**
 * Strictly serialized, priority-ordered audio cue queue with TTL & spatial expiration.
 * Distinguishes ELIGIBLE -> QUEUED -> PLAYING -> SPOKEN/FAILED/EXPIRED/SUPPRESSED.
 */
export class VoiceAudioQueue {
  private queue: QueuedAudioItem[] = [];
  private history = new Map<string, QueuedAudioItem>();
  private activeItem: QueuedAudioItem | null = null;
  private playing = false;
  private playingSinceMs: number | null = null;
  private drainGeneration = 0;
  private activeOrderId: string | null = null;
  private currentProgressM = 0;
  private liveProgressGetter: (() => number) | null = null;

  setLiveProgressGetter(getter: (() => number) | null): void {
    this.liveProgressGetter = getter;
  }

  private getEffectiveProgressM(): number {
    if (this.liveProgressGetter) {
      const live = this.liveProgressGetter();
      if (Number.isFinite(live)) return live;
    }
    return this.currentProgressM;
  }

  /**
   * Clears local deduplication history and pending items on an explicit manual seek
   * so any cue still active or ahead of the new GPS progress can play cleanly again.
   */
  invalidateForSeek(orderId: string, progressM: number, resetCueKeys?: string[]): void {
    this.activeOrderId = orderId;
    this.currentProgressM = progressM;
    this.expireAllPending('Superseded by manual GPS seek');

    if (resetCueKeys && resetCueKeys.length > 0) {
      for (const k of resetCueKeys) {
        this.history.delete(k);
      }
      return;
    }

    for (const [key, item] of Array.from(this.history.entries())) {
      const cue = item.cue;
      if (
        cue.orderId !== orderId ||
        progressM <= cue.expiresAtProgressM ||
        key.startsWith('straight:') ||
        key.startsWith('repeat:') ||
        key.startsWith('immediate:')
      ) {
        this.history.delete(key);
      }
    }
  }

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

  enqueue(
    cues: OrchestratedCue[],
    nowMs = Date.now(),
    opts?: { preemptLowerPriority?: boolean }
  ): QueuedAudioItem[] {
    const accepted: QueuedAudioItem[] = [];
    const effectiveProgress = this.getEffectiveProgressM();
    for (const cue of cues) {
      if (this.activeOrderId && cue.orderId !== this.activeOrderId) {
        continue;
      }
      if (effectiveProgress > cue.expiresAtProgressM) {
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
        this.activeItem?.cue.cueKey === cue.cueKey ||
        this.queue.some((q) => q.cue.cueKey === cue.cueKey)
      ) {
        continue;
      }

      // Prevent stale low-priority cues from accumulating behind imminent navigation warnings
      // at high simulation speeds or while another utterance is actively draining.
      if (cue.priority >= 80 && (this.playing || opts?.preemptLowerPriority)) {
        const remaining: QueuedAudioItem[] = [];
        for (const existing of this.queue) {
          if (existing.cue.priority < 80) {
            existing.lifecycle = 'EXPIRED';
            existing.reason = 'Superseded by higher-priority navigation cue';
            this.history.set(existing.cue.cueKey, existing);
          } else {
            remaining.push(existing);
          }
        }
        this.queue = remaining;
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
    const effectiveProgress = this.getEffectiveProgressM();
    for (const item of this.queue) {
      if (
        nowMs > item.expiresAtMs ||
        effectiveProgress > item.cue.expiresAtProgressM ||
        (this.activeOrderId !== null && item.cue.orderId !== this.activeOrderId)
      ) {
        item.lifecycle = 'EXPIRED';
        item.reason =
          effectiveProgress > item.cue.expiresAtProgressM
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
    if (handlers.getLiveProgressM) {
      this.liveProgressGetter = handlers.getLiveProgressM;
    }
    if (this.playing) return [];
    const myDrainGen = this.drainGeneration;
    this.playing = true;
    this.playingSinceMs = nowFn();
    const processed: QueuedAudioItem[] = [];

    try {
      while (this.queue.length > 0 && this.drainGeneration === myDrainGen) {
        const expired = this.pruneExpiredPending(nowFn());
        for (const e of expired) {
          processed.push(e);
          await handlers.onLifecycle?.(e);
        }

        if (this.drainGeneration !== myDrainGen) break;
        const next = this.queue.shift();
        if (!next) break;

        // Live spatial & session revalidation right before committing playback
        const latestProgress = handlers.getLiveProgressM ? handlers.getLiveProgressM() : this.getEffectiveProgressM();
        if (
          latestProgress > next.cue.expiresAtProgressM ||
          (handlers.shouldSpeakCue && !handlers.shouldSpeakCue(next.cue))
        ) {
          next.lifecycle = 'EXPIRED';
          next.reason = 'Expired against latest GPS progress right before playback';
          this.history.set(next.cue.cueKey, next);
          processed.push(next);
          await handlers.onLifecycle?.(next);
          continue;
        }

        this.activeItem = next;
        next.lifecycle = 'PLAYING';
        await handlers.onLifecycle?.(next);

        if (this.drainGeneration !== myDrainGen) {
          this.activeItem = null;
          break;
        }
        try {
          const outcome = await handlers.play(next.cue);
          next.lifecycle = outcome.outcome ?? (outcome.ok ? 'SPOKEN' : 'FAILED');
          next.reason = outcome.reason;
        } catch (err) {
          next.lifecycle = 'FAILED';
          next.reason = err instanceof Error ? err.message : 'Playback error';
        } finally {
          if (this.activeItem === next) {
            this.activeItem = null;
          }
        }

        this.history.set(next.cue.cueKey, next);
        processed.push(next);
        if (this.drainGeneration === myDrainGen) {
          await handlers.onLifecycle?.(next);
        }
      }
    } finally {
      if (this.drainGeneration === myDrainGen) {
        this.activeItem = null;
        this.playing = false;
        this.playingSinceMs = null;
      }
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

  getPlayingElapsedMs(nowMs = Date.now()): number {
    if (!this.playing || this.playingSinceMs === null) return 0;
    return Math.max(0, nowMs - this.playingSinceMs);
  }

  /**
   * Unblocks a hung audio queue without erasing route/order context.
   * Marks pending items EXPIRED and increments drainGeneration so any zombie drain exits cleanly.
   */
  forceRecoverStuckQueue(reason = 'Watchdog recovered stalled audio queue'): number {
    const expiredCount = this.queue.length;
    this.drainGeneration += 1;
    this.activeItem = null;
    this.playing = false;
    this.playingSinceMs = null;
    this.expireAllPending(reason);
    return expiredCount;
  }

  reset(): void {
    this.drainGeneration += 1;
    this.queue = [];
    this.history.clear();
    this.activeItem = null;
    this.playing = false;
    this.playingSinceMs = null;
    this.activeOrderId = null;
    this.currentProgressM = 0;
  }
}
