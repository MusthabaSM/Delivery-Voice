import { describe, expect, it, vi } from 'vitest';
import type { ComputedRoute } from '@/lib/geo/routing/provider';
import { interpolatePositionAtProgress } from '@/lib/sim/gps-simulator';
import { VoiceAudioQueue } from '@/lib/voice/audio-queue';
import {
  describeCurrentNavigationInstruction,
  renderMultilingualGuidance,
} from '@/lib/voice/guidance-renderer';
import {
  computeProactiveLeadParams,
  type OrchestratedCue,
} from '@/lib/voice/orchestrator/decision-engine';

const SAMPLE_ROUTE: ComputedRoute = {
  providerName: 'TestRouter',
  isDemoProvider: true,
  originNodeId: 'N1',
  destinationSegmentId: 'S2',
  destinationNodeId: 'N2',
  originSnapDistanceM: 0,
  destinationSnapDistanceM: 0,
  totalLengthM: 250,
  steps: [
    {
      segmentId: 'S1',
      roadName: '12th Main Road',
      fromNodeId: 'N1',
      toNodeId: 'N2',
      traversalDirection: 'forward',
      bearingDeg: 90,
      lengthM: 120,
      startProgressM: 0,
      endProgressM: 120,
      coordinates: [
        [77.641, 12.972],
        [77.6421, 12.972],
      ],
    },
    {
      segmentId: 'S2',
      roadName: '9th Main Road',
      fromNodeId: 'N2',
      toNodeId: 'N3',
      traversalDirection: 'forward',
      bearingDeg: 180,
      lengthM: 130,
      startProgressM: 120,
      endProgressM: 250,
      coordinates: [
        [77.6421, 12.972],
        [77.6421, 12.9708],
      ],
    },
  ],
  polyline: [
    [77.641, 12.972],
    [77.6421, 12.972],
    [77.6421, 12.9708],
  ],
};

function makeCue(overrides: Partial<OrchestratedCue>): OrchestratedCue {
  return {
    cueKey: overrides.cueKey ?? 'turn-1',
    orderId: overrides.orderId ?? 'ord-1',
    priority: overrides.priority ?? 90,
    category: overrides.category ?? 'IMMINENT_TURN',
    source: overrides.source ?? 'BASELINE_ROUTING',
    provenance: ['BASELINE_ROUTING'],
    language: 'en',
    spokenText: overrides.spokenText ?? 'In 60m, turn right onto 9th Main Road.',
    triggerStartM: overrides.triggerStartM ?? 50,
    expiresAtProgressM: overrides.expiresAtProgressM ?? 119,
    ttlMs: overrides.ttlMs ?? 15000,
    ...overrides,
  };
}

describe('Phase 11 Proactive Timing, Straight-Road Guidance, Queue Seek Invalidation & Sync', () => {
  it('computes speed-aware lead distances across 0.5x, 1x, 2x, and 4x without delayed playback triggers', () => {
    const slow = computeProactiveLeadParams({ speedKmh: 18, simSpeedMultiplier: 0.5 });
    const normal = computeProactiveLeadParams({ speedKmh: 36, simSpeedMultiplier: 1 });
    const fast2x = computeProactiveLeadParams({ speedKmh: 72, simSpeedMultiplier: 2 });
    const fast4x = computeProactiveLeadParams({ speedKmh: 144, simSpeedMultiplier: 4 });

    expect(slow.advanceLeadM).toBeGreaterThanOrEqual(55);
    expect(normal.advanceLeadM).toBeGreaterThanOrEqual(55);
    expect(fast2x.advanceLeadM).toBeGreaterThan(normal.advanceLeadM);
    expect(fast4x.advanceLeadM).toBeGreaterThan(fast2x.advanceLeadM);
    expect(fast4x.advanceLeadM).toBeGreaterThanOrEqual(150);
  });

  it('drops upcoming turn immediately once rider crosses maneuverProgressM and switches HUD + Repeat text', () => {
    const beforeTurn = interpolatePositionAtProgress(SAMPLE_ROUTE, 95);
    expect(beforeTurn.upcomingTurn).not.toBeNull();
    expect(beforeTurn.upcomingTurn?.actionType).toBe('TURN_RIGHT');
    expect(beforeTurn.upcomingTurn?.distanceToManeuverM).toBe(25);

    const beforeDesc = describeCurrentNavigationInstruction({
      orderStatus: 'STOP_ACTIVATED',
      lang: 'en',
      upcomingTurn: beforeTurn.upcomingTurn,
      roadName: beforeTurn.roadName,
      remainingRouteM: beforeTurn.remainingRouteM,
    });
    expect(beforeDesc).toContain('In 25m');
    expect(beforeDesc).toContain('9th Main Road');

    // Once rider crosses 120m junction onto S2 (e.g. 122m), previous turn MUST disappear immediately
    const pastTurn = interpolatePositionAtProgress(SAMPLE_ROUTE, 122);
    expect(pastTurn.upcomingTurn).toBeNull();
    expect(pastTurn.roadName).toBe('9th Main Road');

    const pastDesc = describeCurrentNavigationInstruction({
      orderStatus: 'STOP_ACTIVATED',
      lang: 'en',
      upcomingTurn: pastTurn.upcomingTurn,
      roadName: pastTurn.roadName,
      remainingRouteM: pastTurn.remainingRouteM,
    });
    expect(pastDesc).toBe('Continue straight along 9th Main Road for 128 metres.');
  });

  it('renders localized straight-road confirmation including landmark and road variants', () => {
    for (const lang of ['en', 'ta', 'hi', 'tanglish', 'hinglish'] as const) {
      const roadLine = renderMultilingualGuidance({
        kind: 'CONTINUE_STRAIGHT',
        lang,
        roadName: '9th Main Road',
        distanceM: 150,
      });
      expect(roadLine.length).toBeGreaterThan(10);
      expect(roadLine).toContain('9th Main Road');

      const landmarkLine = renderMultilingualGuidance({
        kind: 'CONTINUE_STRAIGHT',
        lang,
        roadName: '9th Main Road',
        landmarkName: 'Ganesh Medical',
      });
      expect(landmarkLine).toContain('Ganesh Medical');
    }
  });

  it('revalidates VoiceAudioQueue against live progress to drop passed cues & supports unlimited seek replay', async () => {
    const queue = new VoiceAudioQueue();
    let liveProgress = 100;
    queue.setLiveProgressGetter(() => liveProgress);
    queue.setContext('ord-1', liveProgress);

    const lowChatter = makeCue({
      cueKey: 'straight:start',
      priority: 45,
      category: 'CONTINUE_STRAIGHT',
      expiresAtProgressM: 180,
      spokenText: 'Continue straight.',
    });
    const imminentTurn = makeCue({
      cueKey: 'fused:turn1',
      priority: 90,
      category: 'IMMINENT_TURN',
      expiresAtProgressM: 119,
      spokenText: 'In 20m, turn right.',
    });

    queue.enqueue([lowChatter, imminentTurn], Date.now(), { preemptLowerPriority: true });

    const spoken: string[] = [];
    const expired: string[] = [];

    // Higher priority turn preempted lower priority straight chatter from accumulating in queue!
    expect(queue.getPending().map((p) => p.cue.cueKey)).toEqual(['fused:turn1']);

    // Simulate GPS moving past 119m right before queued turn begins playing
    liveProgress = 122;

    await queue.drain({
      getLiveProgressM: () => liveProgress,
      onLifecycle: (item) => {
        if (item.lifecycle === 'EXPIRED') expired.push(item.cue.cueKey);
      },
      play: async (cue) => {
        spoken.push(cue.cueKey);
        return { ok: true };
      },
    });

    expect(spoken).toEqual([]);
    expect(expired).toContain('fused:turn1');

    // Now rider seeks backward to 80m -> queue history ahead of 80m must become repeatable!
    liveProgress = 80;
    queue.invalidateForSeek('ord-1', 80);
    const reAccepted = queue.enqueue([imminentTurn]);
    expect(reAccepted.map((c) => c.cue.cueKey)).toEqual(['fused:turn1']);

    const playFn = vi.fn(async () => ({ ok: true }));
    await queue.drain({ getLiveProgressM: () => liveProgress, play: playFn });
    expect(playFn).toHaveBeenCalledTimes(1);
  });
});
