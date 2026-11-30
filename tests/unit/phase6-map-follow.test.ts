import { describe, expect, it } from 'vitest';
import type { ComputedRoute } from '../../src/lib/geo/routing/provider';
import {
  computeFollowCameraPadding,
  computeFramingStage,
  computeTargetFollowBearingDeg,
  evaluateFollowCameraUpdate,
} from '../../src/components/map/camera-follow';

describe('Operational Map Rider-Follow Camera Logic', () => {
  it('computes navigation framing stages accurately', () => {
    expect(computeFramingStage(undefined)).toBe('CORRIDOR');
    expect(
      computeFramingStage({ isNavigating: false, isArrived: false, remainingRouteM: 250, progressM: 0 })
    ).toBe('CORRIDOR');
    expect(
      computeFramingStage({ isNavigating: true, isArrived: false, remainingRouteM: 250, progressM: 80 })
    ).toBe('EN_ROUTE');
    expect(
      computeFramingStage({ isNavigating: true, isArrived: false, remainingRouteM: 120, progressM: 210 })
    ).toBe('APPROACH_NEAR');
    expect(
      computeFramingStage({ isNavigating: true, isArrived: false, remainingRouteM: 40, progressM: 290 })
    ).toBe('DESTINATION');
    expect(
      computeFramingStage({ isNavigating: true, isArrived: true, remainingRouteM: 90, progressM: 240 })
    ).toBe('DESTINATION');
  });

  it('positions rider in the lower-middle viewport during active en-route/approach tracking', () => {
    const padEnRoute = computeFollowCameraPadding('EN_ROUTE', 360);
    // Screen Y = (H + top - bottom) / 2 = (360 + 122 - 20) / 2 = 231px (~64% down)
    const riderY = (360 + padEnRoute.top - padEnRoute.bottom) / 2;
    expect(riderY / 360).toBeGreaterThan(0.6);
    expect(riderY / 360).toBeLessThan(0.7);

    const padDest = computeFollowCameraPadding('DESTINATION', 360);
    expect(padDest).toEqual({ top: 32, bottom: 36, left: 28, right: 32 });
  });

  it('updates smoothly on 7.5m GPS ticks without waiting 35-55m and stays idle when stopped', () => {
    const startLat = 12.972019;
    const startLng = 77.641239;
    const prevAnchor = {
      lat: startLat,
      lng: startLng,
      bearingDeg: 90,
      stage: 'EN_ROUTE' as const,
      updatedAtMs: 1000,
    };

    // Stationary tick -> zero camera moves
    expect(
      evaluateFollowCameraUpdate({
        prevAnchor,
        riderPosition: { lat: startLat, lng: startLng },
        targetBearingDeg: 90.5,
        stage: 'EN_ROUTE',
        isPlaying: false,
        nowMs: 1750,
      }).shouldUpdate
    ).toBe(false);

    // 7.5m forward (~0.000069 deg lng @ 12.97 deg lat) at 750ms later -> triggers smooth follow update
    const moved7m = evaluateFollowCameraUpdate({
      prevAnchor,
      riderPosition: { lat: startLat, lng: startLng + 0.000069 },
      targetBearingDeg: 90,
      stage: 'EN_ROUTE',
      isPlaying: true,
      nowMs: 1750,
    });
    expect(moved7m.shouldUpdate).toBe(true);
    expect(moved7m.durationMs).toBe(680);
    expect(moved7m.linear).toBe(true);

    // Rapid scrub while paused -> updates immediately
    const scrubbed = evaluateFollowCameraUpdate({
      prevAnchor,
      riderPosition: { lat: startLat, lng: startLng + 0.00005 },
      targetBearingDeg: 90,
      stage: 'EN_ROUTE',
      isPlaying: false,
      nowMs: 1100,
    });
    expect(scrubbed.shouldUpdate).toBe(true);
    expect(scrubbed.durationMs).toBe(280);
  });

  it('blends route turn anticipation gently while following true bearing off-route', () => {
    const fakeRoute: ComputedRoute = {
      providerName: 'demo-local-graph',
      isDemoProvider: true,
      originNodeId: 'n1',
      destinationSegmentId: 's2',
      destinationNodeId: 'n3',
      originSnapDistanceM: 0,
      destinationSnapDistanceM: 0,
      steps: [
        {
          segmentId: 's1',
          roadName: '100 Ft Rd',
          fromNodeId: 'n1',
          toNodeId: 'n2',
          traversalDirection: 'forward',
          bearingDeg: 0,
          lengthM: 30,
          startProgressM: 0,
          endProgressM: 30,
          coordinates: [],
        },
        {
          segmentId: 's2',
          roadName: '12th Main',
          fromNodeId: 'n2',
          toNodeId: 'n3',
          traversalDirection: 'forward',
          bearingDeg: 90,
          lengthM: 50,
          startProgressM: 30,
          endProgressM: 80,
          coordinates: [],
        },
      ],
      totalLengthM: 80,
      polyline: [],
    };

    const blended = computeTargetFollowBearingDeg({
      riderPosition: { lat: 12.972, lng: 77.641, bearingDeg: 0, offRoute: false },
      route: fakeRoute,
      progressM: 20,
      stage: 'EN_ROUTE',
    });
    // 20 + 25m lookahead enters s2 (90 deg), blending 30% -> 27 deg
    expect(blended).toBeCloseTo(27, 1);

    const offRoute = computeTargetFollowBearingDeg({
      riderPosition: { lat: 12.972, lng: 77.641, bearingDeg: 145, offRoute: true },
      route: fakeRoute,
      progressM: 20,
      stage: 'EN_ROUTE',
    });
    expect(offRoute).toBe(145);
  });
});
