import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  applyLifecycleEvent,
  LifecycleTransitionError,
  listDeliveriesAndSessions,
  updatePartnerSessionState,
} from '@/lib/delivery/lifecycle';
import { resetAndReseedDemoDatabase } from '@/lib/demo/baseline-seed';
import { retrieveContextMemories } from '@/lib/geo/retrieval/context-retrieval';
import { validateMemoryObservation } from '@/lib/memory/validation';
import { interpolatePositionAtProgress } from '@/lib/sim/gps-simulator';
import { startServerVoiceCapture } from '@/lib/voice/capture-session';
import { runVoiceContributionPipeline } from '@/lib/voice/contribution-pipeline';
import { VERIFIED_PHASE1_TRANSCRIPTS } from '@/lib/voice/fixtures/verified-transcripts';
import {
  acknowledgeCuePlaybackLifecycle,
  evaluateNavigationTick,
} from '@/lib/voice/orchestrator/decision-engine';

const { Pool } = pg;
const TEST_DB_URL = process.env.TEST_DATABASE_URL || '';

const ORDER_1 = '33333333-3333-4333-8333-333333330001'; // Partner A -> House A

describe('Phase 11 Proactive Turn Timing, Unlimited Seeking & Straight-Road Integration', () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    if (!TEST_DB_URL || !TEST_DB_URL.includes('_test')) {
      throw new Error('TEST_DATABASE_URL must target isolated *_test database.');
    }
    pool = new Pool({ connectionString: TEST_DB_URL, max: 4 });
    const client = await pool.connect();
    try {
      const migDir = path.resolve(process.cwd(), 'migrations');
      const files = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          filename TEXT PRIMARY KEY,
          checksum TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
      `);
      for (const file of files) {
        const already = await client.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [file]);
        if (already.rowCount === 0) {
          await client.query(fs.readFileSync(path.join(migDir, file), 'utf8'));
          await client.query(
            `INSERT INTO schema_migrations (filename, checksum) VALUES ($1, 'test-suite')`,
            [file]
          );
        }
      }
      await resetAndReseedDemoDatabase(client);
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await withTx((client) => resetAndReseedDemoDatabase(client));
  });

  async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const res = await fn(client);
      await client.query('COMMIT');
      return res;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  it('announces turn instructions proactively before maneuver across 1x and 4x speeds, never after crossing', async () => {
    const activated = await withTx((client) =>
      applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' })
    );
    const route = activated.route!;
    const turnPosBefore = interpolatePositionAtProgress(route, 40);
    const firstTurnM = turnPosBefore.upcomingTurn!.maneuverProgressM;

    // 1. At 4x speed (~40 m/s), 115m before turn must ALREADY trigger turn cue proactively!
    const earlyPos = interpolatePositionAtProgress(route, Math.max(5, firstTurnM - 115));
    const tick4x = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: earlyPos.lat,
        lng: earlyPos.lng,
        speedKmh: 144,
        accuracyM: 6,
        parkedConfirmed: false,
        simSpeedMultiplier: 4,
      })
    );
    const turn4x = tick4x.eligibleCues.find(
      (c) => c.category === 'BASELINE_ROUTE_CUE' || c.category === 'IMMINENT_TURN'
    );
    expect(turn4x).toBeDefined();
    expect(turn4x!.expiresAtProgressM).toBeLessThan(firstTurnM);
    expect(turn4x!.spokenText).toContain('115m');

    // 2. Seeking directly past the turn (+10m past maneuverProgressM) MUST NEVER announce that turn
    const passedPos = interpolatePositionAtProgress(route, firstTurnM + 10);
    const passedTick = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: passedPos.lat,
        lng: passedPos.lng,
        speedKmh: 36,
        accuracyM: 6,
        parkedConfirmed: false,
        simSpeedMultiplier: 1,
      })
    );
    expect(passedTick.suppressedStaleCueKeys).toContain(turn4x!.cueKey);
    expect(passedTick.eligibleCues.some((c) => c.cueKey === turn4x!.cueKey)).toBe(false);
  });

  it('supports unlimited forward/backward seeking while paused and invalidates stale pre-seek ticks', async () => {
    // Contribute shared landmark turn + destination entrance on ORDER_1
    await withTx(async (client) => {
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' });
      await updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.972058,
        lng: 77.642774,
        bearingDeg: 88.4,
      });
      const cap1 = await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.972058,
        lng: 77.642774,
        accuracyM: 6,
        bearingDeg: 88.4,
      });
      await runVoiceContributionPipeline(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        captureId: cap1.captureId,
        rawTranscript: VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript,
        languageHint: 'ta',
        sourceType: 'WISPR_FLOW_DICTATION',
      });
    });

    const ds0 = await withTx((client) => listDeliveriesAndSessions(client, 'partner-a'));
    const route = ds0.orders.find((o) => o.id === ORDER_1)!.route!;
    const turnPosSample = interpolatePositionAtProgress(route, 40);
    const turnM = turnPosSample.upcomingTurn!.maneuverProgressM;
    const beforeTurnM = Math.max(10, turnM - 35);
    const backM = Math.max(5, beforeTurnM - 65);

    // Repeat forward -> speak -> backward (paused) -> straight/early guidance -> forward -> speak 3 full cycles!
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      const beforeSess = await withTx((client) => listDeliveriesAndSessions(client, 'partner-a'));
      const epochBeforeSeek = beforeSess.sessions[0].context_epoch;

      const fwdPos = interpolatePositionAtProgress(route, beforeTurnM);
      const fwdTick = await withTx((client) =>
        evaluateNavigationTick(client, {
          orderId: ORDER_1,
          partnerId: 'partner-a',
          lat: fwdPos.lat,
          lng: fwdPos.lng,
          speedKmh: 0, // paused manual seek!
          accuracyM: 6,
          parkedConfirmed: false,
          expectedEpoch: epochBeforeSeek,
          isSeek: true,
          seekProgressM: beforeTurnM,
          simSpeedMultiplier: 1,
          interactionReason: 'SEEK',
        })
      );

      expect(fwdTick.contextEpoch).toBeGreaterThan(epochBeforeSeek);
      const turnCue = fwdTick.eligibleCues.find(
        (c) => c.category === 'IMMINENT_TURN' || c.category === 'BASELINE_ROUTE_CUE'
      );
      expect(turnCue).toBeDefined();

      // Mark SPOKEN cleanly with updated contextEpoch (would normally prevent re-speaking without seek invalidation!)
      const ackRes = await withTx((client) =>
        acknowledgeCuePlaybackLifecycle(client, {
          orderId: ORDER_1,
          cueKey: turnCue!.cueKey,
          outcome: 'SPOKEN',
          progressM: beforeTurnM,
          expectedEpoch: fwdTick.contextEpoch,
        })
      );
      expect(ackRes.skippedStale).toBe(false);

      // Delayed/stale pre-seek response using epochBeforeSeek MUST be rejected with 409!
      await expect(
        withTx((client) =>
          evaluateNavigationTick(client, {
            orderId: ORDER_1,
            partnerId: 'partner-a',
            lat: fwdPos.lat,
            lng: fwdPos.lng,
            speedKmh: 20,
            accuracyM: 6,
            parkedConfirmed: false,
            expectedEpoch: epochBeforeSeek,
          })
        )
      ).rejects.toThrow(LifecycleTransitionError);

      // Now seek BACKWARDS to `backM` (while paused) -> emits guidance for `backM` AND resets turn cue ahead!
      const backPos = interpolatePositionAtProgress(route, backM);
      const backTick = await withTx((client) =>
        evaluateNavigationTick(client, {
          orderId: ORDER_1,
          partnerId: 'partner-a',
          lat: backPos.lat,
          lng: backPos.lng,
          speedKmh: 0,
          accuracyM: 6,
          parkedConfirmed: false,
          expectedEpoch: fwdTick.contextEpoch,
          isSeek: true,
          seekProgressM: backM,
          simSpeedMultiplier: 1,
          interactionReason: 'SEEK',
        })
      );
      expect(backTick.eligibleCues.length).toBeGreaterThan(0);
    }

    // Confirm no duplicate cues during uninterrupted normal forward ticks when NOT seeking!
    const normPos = interpolatePositionAtProgress(route, beforeTurnM);
    const tNorm1 = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: normPos.lat,
        lng: normPos.lng,
        speedKmh: 36,
        accuracyM: 6,
        parkedConfirmed: false,
        simSpeedMultiplier: 1,
      })
    );
    const cue = tNorm1.eligibleCues.find(
      (c) => c.category === 'IMMINENT_TURN' || c.category === 'BASELINE_ROUTE_CUE'
    )!;
    expect(cue).toBeDefined();
    await withTx((client) =>
      acknowledgeCuePlaybackLifecycle(client, {
        orderId: ORDER_1,
        cueKey: cue.cueKey,
        outcome: 'SPOKEN',
        progressM: beforeTurnM,
      })
    );
    const tNorm2 = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: normPos.lat,
        lng: normPos.lng,
        speedKmh: 36,
        accuracyM: 6,
        parkedConfirmed: false,
        simSpeedMultiplier: 1,
      })
    );
    expect(tNorm2.eligibleCues.some((c) => c.cueKey === cue.cueKey)).toBe(false);
  });

  it('delivers non-spammy straight-road confirmation on navigation start and resume without repeating every tick', async () => {
    const activated = await withTx((client) =>
      applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' })
    );
    const route = activated.route!;
    const startPos = interpolatePositionAtProgress(route, 4);

    // 1. At route start (~4m), straight-road confirmation fires
    const startTick = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: startPos.lat,
        lng: startPos.lng,
        speedKmh: 36,
        accuracyM: 6,
        parkedConfirmed: false,
        simSpeedMultiplier: 1,
        interactionReason: 'START',
      })
    );
    const straightCue = startTick.eligibleCues.find((c) => c.category === 'CONTINUE_STRAIGHT');
    expect(straightCue).toBeDefined();
    expect(straightCue!.spokenText).toContain('Continue straight');

    await withTx((client) =>
      acknowledgeCuePlaybackLifecycle(client, {
        orderId: ORDER_1,
        cueKey: straightCue!.cueKey,
        outcome: 'SPOKEN',
        progressM: 4,
      })
    );

    // Next normal tick 5m later does NOT repeat the same straight-road confirmation
    const nextPos = interpolatePositionAtProgress(route, 9);
    const nextTick = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: nextPos.lat,
        lng: nextPos.lng,
        speedKmh: 36,
        accuracyM: 6,
        parkedConfirmed: false,
        simSpeedMultiplier: 1,
        interactionReason: 'PLAYBACK',
      })
    );
    expect(nextTick.eligibleCues.some((c) => c.cueKey === straightCue!.cueKey)).toBe(false);
  });

  it('announces named conflicting landmark warnings without emitting unverified directions and replays cleanly on seek', async () => {
    let instructionId = '';
    await withTx(async (client) => {
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' });
      await updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.972058,
        lng: 77.642774,
        bearingDeg: 88.4,
      });
      const cap = await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.972058,
        lng: 77.642774,
        accuracyM: 6,
        bearingDeg: 88.4,
      });
      const saved = await runVoiceContributionPipeline(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        captureId: cap.captureId,
        rawTranscript: VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript,
        languageHint: 'ta',
        sourceType: 'WISPR_FLOW_DICTATION',
      });
      instructionId = saved.instructionIds[0]!;
      await validateMemoryObservation(client, {
        targetType: 'ROUTE_INSTRUCTION',
        targetId: instructionId,
        validatorPartnerId: 'partner-b',
        verdict: 'CONFLICT',
        notes: 'Conflicting turn reported',
      });
    });

    const ds = await withTx((client) => listDeliveriesAndSessions(client, 'partner-a'));
    const route = ds.orders.find((o) => o.id === ORDER_1)!.route!;
    const mem = await withTx((client) =>
      retrieveContextMemories(client, { orderId: ORDER_1, currentProgressM: 90 })
    );
    const conflictMem = mem.routeCues.find((c) => c.instructionId === instructionId);
    expect(conflictMem?.eligibleForDefinitiveGuidance).toBe(false);

    const approachM = Math.min(
      conflictMem!.maneuverProgressM,
      conflictMem!.announcementProgressM + 10
    );
    const seekBackM = Math.max(conflictMem!.announcementProgressM, approachM - 6);

    // Tick approaching Ganesh Medical -> emits named conflict caution instead of disputed turn
    const pos = interpolatePositionAtProgress(route, approachM);
    const tick1 = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: pos.lat,
        lng: pos.lng,
        speedKmh: 36,
        accuracyM: 6,
        parkedConfirmed: false,
      })
    );
    const conflictCue = tick1.eligibleCues.find((c) => c.category === 'CONFLICT_CAUTION');
    expect(conflictCue).toBeDefined();
    expect(conflictCue!.spokenText).toBe('Conflicting landmark: Ganesh Medical. Please check visually.');

    // Acknowledge spoken, then verify normal playback tick does not spam it again
    await withTx((client) =>
      acknowledgeCuePlaybackLifecycle(client, {
        orderId: ORDER_1,
        cueKey: conflictCue!.cueKey,
        outcome: 'SPOKEN',
        progressM: approachM,
      })
    );
    const tick2 = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: pos.lat,
        lng: pos.lng,
        speedKmh: 36,
        accuracyM: 6,
        parkedConfirmed: false,
      })
    );
    expect(tick2.eligibleCues.some((c) => c.cueKey === conflictCue!.cueKey)).toBe(false);

    // Seek backward inside the approach zone -> conflict cue becomes eligible again for replay!
    const seekBackPos = interpolatePositionAtProgress(route, seekBackM);
    const seekTick = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: seekBackPos.lat,
        lng: seekBackPos.lng,
        speedKmh: 0,
        accuracyM: 6,
        parkedConfirmed: false,
        expectedEpoch: tick2.contextEpoch,
        isSeek: true,
        seekProgressM: seekBackM,
        interactionReason: 'SEEK',
      })
    );
    expect(
      seekTick.eligibleCues.some(
        (c) =>
          c.category === 'CONFLICT_CAUTION' &&
          c.spokenText === 'Conflicting landmark: Ganesh Medical. Please check visually.'
      )
    ).toBe(true);
  });
});
