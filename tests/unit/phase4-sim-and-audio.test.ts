import { describe, expect, it, vi } from 'vitest';
import {
  buildActiveRouteGeoJson,
  buildDisplacementGeoJson,
  buildNetworkNodesGeoJson,
  buildNetworkRoadsGeoJson,
  computeViewportBounds,
  LOCAL_OFFLINE_STYLE,
} from '@/components/map/geojson-helpers';
import type { ComputedRoute } from '@/lib/geo/routing/provider';
import {
  advanceSimulatedProgressM,
  applySimulatedGpsModifiers,
  computeLargeJumpProgressM,
  interpolatePositionAtProgress,
} from '@/lib/sim/gps-simulator';
import { VoicePlaybackController } from '@/lib/voice/audio-controller';

const SAMPLE_ROUTE: ComputedRoute = {
  providerName: 'DemoRoadNetworkRoutingProvider',
  isDemoProvider: true,
  originNodeId: 'NODE_100FT_9TH',
  destinationSegmentId: 'SEG_10TH_MAIN',
  destinationNodeId: 'NODE_4TH_10TH',
  originSnapDistanceM: 0,
  destinationSnapDistanceM: 4,
  totalLengthM: 320,
  steps: [
    {
      segmentId: 'SEG_9TH_MAIN_E',
      roadName: '9th Main Road',
      fromNodeId: 'NODE_2ND_9TH',
      toNodeId: 'NODE_4TH_9TH',
      traversalDirection: 'forward',
      bearingDeg: 88.5,
      lengthM: 100,
      startProgressM: 0,
      endProgressM: 100,
      coordinates: [
        [77.642349, 12.972047],
        [77.642774, 12.972058],
        [77.643222, 12.97207],
      ],
    },
    {
      segmentId: 'SEG_4TH_CROSS_S',
      roadName: '4th Cross Road',
      fromNodeId: 'NODE_4TH_9TH',
      toNodeId: 'NODE_4TH_10TH',
      traversalDirection: 'forward',
      bearingDeg: 178.2,
      lengthM: 60,
      startProgressM: 100,
      endProgressM: 160,
      coordinates: [
        [77.643222, 12.97207],
        [77.643236, 12.971646],
      ],
    },
    {
      segmentId: 'SEG_10TH_MAIN',
      roadName: '10th Main Road',
      fromNodeId: 'NODE_10TH_EAST',
      toNodeId: 'NODE_4TH_10TH',
      traversalDirection: 'reversed',
      bearingDeg: 270,
      lengthM: 160,
      startProgressM: 160,
      endProgressM: 320,
      coordinates: [
        [77.643236, 12.971646],
        [77.644089, 12.971666],
      ],
    },
  ],
  polyline: [
    [77.642349, 12.972047],
    [77.642774, 12.972058],
    [77.643222, 12.97207],
    [77.643236, 12.971646],
    [77.644089, 12.971666],
  ],
};

describe('Phase 4 Route-Geometry GPS Simulator & Single Audio Playback Controller', () => {
  it('Check 5: interpolates coordinates & heading accurately along multi-point and reversed segments', () => {
    const startPos = interpolatePositionAtProgress(SAMPLE_ROUTE, 0);
    expect(startPos.segmentId).toBe('SEG_9TH_MAIN_E');
    expect(startPos.lat).toBeCloseTo(12.972047, 5);
    expect(startPos.lng).toBeCloseTo(77.642349, 5);
    expect(startPos.bearingDeg).toBeGreaterThan(80);
    expect(startPos.bearingDeg).toBeLessThan(100);
    expect(startPos.upcomingTurn?.actionType).toBe('TURN_RIGHT');
    expect(startPos.upcomingTurn?.distanceToManeuverM).toBe(100);

    // Mid-way on SEG_4TH_CROSS_S heading South (~178 deg)
    const southTurnPos = interpolatePositionAtProgress(SAMPLE_ROUTE, 130);
    expect(southTurnPos.segmentId).toBe('SEG_4TH_CROSS_S');
    expect(southTurnPos.bearingDeg).toBeGreaterThan(165);
    expect(southTurnPos.bearingDeg).toBeLessThan(195);
    expect(southTurnPos.remainingRouteM).toBe(190);

    // Final reversed segment completion clamp
    const endPos = interpolatePositionAtProgress(SAMPLE_ROUTE, 999);
    expect(endPos.progressM).toBe(320);
    expect(endPos.completed).toBe(true);
    expect(endPos.segmentId).toBe('SEG_10TH_MAIN');
  });

  it('Check 5 & 14: advances speed cleanly, applies bounded jitter vs ~70m off-route deviation & large jump', () => {
    const step2x = advanceSimulatedProgressM(50, 320, 1, 2, 10);
    expect(step2x.nextProgressM).toBe(70);
    expect(step2x.reachedDestination).toBe(false);

    const finish = advanceSimulatedProgressM(315, 320, 1, 2, 10);
    expect(finish.nextProgressM).toBe(320);
    expect(finish.reachedDestination).toBe(true);

    const pos = interpolatePositionAtProgress(SAMPLE_ROUTE, 50);
    const jitter = applySimulatedGpsModifiers(pos, {
      jitterEnabled: true,
      accuracyM: 14,
      jitterSeed: 3,
      offRouteEnabled: false,
    });
    expect(jitter.displacementM).toBeGreaterThan(2);
    expect(jitter.displacementM).toBeLessThanOrEqual(12.5);

    const offRoute = applySimulatedGpsModifiers(pos, {
      jitterEnabled: false,
      accuracyM: 6,
      offRouteEnabled: true,
    });
    expect(offRoute.displacementM).toBeCloseTo(70, 0);

    expect(computeLargeJumpProgressM(SAMPLE_ROUTE, 40, 110)).toBe(150);
    expect(computeLargeJumpProgressM(SAMPLE_ROUTE, 280, 110)).toBe(320);
  });

  it('Check 13: VoicePlaybackController rejects un-unlocked autoplay honestly & cancels pending speech on context switch', async () => {
    const ctrl = new VoicePlaybackController();
    const cue = {
      cueKey: 'test:turn:1',
      orderId: 'order-1',
      priority: 90 as const,
      category: 'IMMINENT_TURN' as const,
      source: 'FUSED' as const,
      provenance: ['BASELINE_ROUTING' as const, 'RIDER_MEMORY' as const],
      language: 'en' as const,
      spokenText: 'In 40m turn right after Ganesh Medical.',
      triggerStartM: 100,
      expiresAtProgressM: 220,
      ttlMs: 15000,
    };

    // Un-unlocked audio or non-browser env never claims SPOKEN!
    const preUnlock = await ctrl.playCueNow(cue);
    expect(preUnlock.ok).toBe(false);
    expect(['TEXT_ONLY', 'BLOCKED_AUTOPLAY']).toContain(preUnlock.outcome);

    // Mock browser window + blocked/unlocked synthesis cancellation test
    const genBefore = ctrl.getGeneration();
    ctrl.unlockAudio();
    expect(ctrl.isAudioUnlocked()).toBe(true);

    // Enqueue and then trigger immediate context cancellation
    ctrl.queue.setContext('order-1', 120);
    ctrl.queue.enqueue([cue]);
    expect(ctrl.queue.getPending()).toHaveLength(1);

    ctrl.cancelAll('Rider switched order');
    expect(ctrl.getGeneration()).toBe(genBefore + 1);
    expect(ctrl.queue.getPending()).toHaveLength(0);

    // Draining after cancelAll performs zero overlap/playback
    const playSpy = vi.fn(async () => ({ ok: true }));
    const drained = await ctrl.queue.drain({ play: playSpy });
    expect(playSpy).not.toHaveBeenCalled();
    expect(drained).toHaveLength(0);
  });

  it('Check map GeoJSON helpers: preserves [lng, lat] ordering, zero-external offline style, and fits corridor + route bounds', () => {
    expect(LOCAL_OFFLINE_STYLE.sources).toEqual({});
    expect((LOCAL_OFFLINE_STYLE as unknown as Record<string, unknown>).glyphs).toBeUndefined();
    expect((LOCAL_OFFLINE_STYLE as unknown as Record<string, unknown>).sprite).toBeUndefined();

    const roads = buildNetworkRoadsGeoJson({
      nodes: [{ id: 'N1', label: 'Node 1', lat: 12.972, lng: 77.641 }],
      segments: [
        {
          id: 'S1',
          roadName: '9th Main Rd',
          highwayType: 'residential',
          isOneWay: false,
          forwardBearingDeg: 88,
          lengthM: 120,
          coordinates: [
            [77.641239, 12.972019],
            [77.642349, 12.972047],
          ],
        },
      ],
    });
    expect(roads.features).toHaveLength(1);
    expect(roads.features[0].geometry.type).toBe('LineString');
    // RFC 7946 [lng, lat] check
    expect((roads.features[0].geometry as GeoJSON.LineString).coordinates[0][0]).toBeGreaterThan(77);
    expect((roads.features[0].geometry as GeoJSON.LineString).coordinates[0][1]).toBeLessThan(15);

    const nodes = buildNetworkNodesGeoJson({
      nodes: [{ id: 'N1', label: 'Node 1', lat: 12.972, lng: 77.641 }],
      segments: [],
    });
    expect(nodes.features).toHaveLength(1);

    const routeGj = buildActiveRouteGeoJson(SAMPLE_ROUTE);
    expect(routeGj.features).toHaveLength(1);
    expect((routeGj.features[0].geometry as GeoJSON.LineString).coordinates.length).toBeGreaterThan(2);

    const diffGj = buildDisplacementGeoJson(
      { lat: 12.97141, lng: 77.64415 },
      { lat: 12.971664, lng: 77.64402 }
    );
    expect(diffGj.features).toHaveLength(1);

    const bounds = computeViewportBounds({
      network: null,
      route: SAMPLE_ROUTE,
      pickup: { lat: 12.972019, lng: 77.641239 },
      customerPin: { lat: 12.971664, lng: 77.64402 },
      observedEntrance: null,
      landmarks: [],
    });
    expect(bounds).not.toBeNull();
    expect(bounds![0][0]).toBeLessThanOrEqual(77.641239);
    expect(bounds![1][0]).toBeGreaterThanOrEqual(77.64402);
  });
});
