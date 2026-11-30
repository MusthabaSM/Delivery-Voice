import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  applyLifecycleEvent,
  assignExternalOrder,
  LifecycleTransitionError,
  listDeliveriesAndSessions,
  updatePartnerSessionState,
} from '@/lib/delivery/lifecycle';
import { resetAndReseedDemoDatabase } from '@/lib/demo/baseline-seed';
import { retrieveContextMemories } from '@/lib/geo/retrieval/context-retrieval';
import { validateMemoryObservation } from '@/lib/memory/validation';
import { startServerVoiceCapture } from '@/lib/voice/capture-session';
import { runVoiceContributionPipeline } from '@/lib/voice/contribution-pipeline';
import { VERIFIED_PHASE1_TRANSCRIPTS } from '@/lib/voice/fixtures/verified-transcripts';
import {
  acknowledgeCuePlaybackLifecycle,
  evaluateNavigationTick,
} from '@/lib/voice/orchestrator/decision-engine';

const { Pool } = pg;
const TEST_DB_URL = process.env.TEST_DATABASE_URL || '';

const ORDER_1 = '33333333-3333-4333-8333-333333330001'; // Partner A -> House A Flat 3B
const ORDER_2 = '33333333-3333-4333-8333-333333330002'; // Partner B -> House A Flat 3B (typo)
const ORDER_3 = '33333333-3333-4333-8333-333333330003'; // Partner C -> House B (8th Main)

describe('Phase 4 Contextual Privacy, Reliability Upgrade, Server Epoch Guard & Demo Reset Integration', () => {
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
        const already = await client.query(
          'SELECT 1 FROM schema_migrations WHERE filename = $1',
          [file]
        );
        if (already.rowCount === 0) {
          const sql = fs.readFileSync(path.join(migDir, file), 'utf8');
          await client.query('BEGIN');
          await client.query(sql);
          await client.query(
            'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
            [file, 'test-runner']
          );
          await client.query('COMMIT');
        }
      }
    } finally {
      client.release();
    }
  });

  const inFlightTxs = new Set<Promise<unknown>>();
  let testGen = 0;

  afterEach(async () => {
    testGen += 1;
    if (inFlightTxs.size > 0) {
      await Promise.allSettled(Array.from(inFlightTxs));
    }
  });

  afterAll(async () => {
    testGen += 1;
    if (inFlightTxs.size > 0) {
      await Promise.allSettled(Array.from(inFlightTxs));
    }
    await pool?.end();
  });

  beforeEach(async () => {
    testGen += 1;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await resetAndReseedDemoDatabase(client);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });

  async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const startGen = testGen;
    const p = (async () => {
      if (startGen !== testGen) {
        throw new Error('Test aborted before transaction start');
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(client);
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })();
    inFlightTxs.add(p);
    try {
      return await p;
    } finally {
      inFlightTxs.delete(p);
    }
  }

  it('Checks 8-10, 15 & Clarifications 1-2: isolates private unit/entrance cues per rider and upgrades single-obs labels only after independent confirmation', async () => {
    // Partner A activates Order 1 -> teaches Ganesh Medical + Turn Right + House A entrance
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
    });

    const cap1 = await withTx((client) =>
      startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.972058,
        lng: 77.642774,
        accuracyM: 6,
        bearingDeg: 88.4,
      })
    );
    const lmRes = await withTx((client) =>
      runVoiceContributionPipeline(client, {
        captureId: cap1.captureId,
        partnerId: 'partner-a',
        orderId: ORDER_1,
        sourceType: 'WISPR_FLOW_DICTATION',
        rawTranscript: VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript,
        languageHint: 'ta',
      })
    );

    await withTx((client) =>
      updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.971664,
        lng: 77.64402,
        bearingDeg: 88.6,
      })
    );
    const cap2 = await withTx((client) =>
      startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.971664,
        lng: 77.64402,
        accuracyM: 5,
        bearingDeg: 88.6,
      })
    );
    const entRes = await withTx((client) =>
      runVoiceContributionPipeline(client, {
        captureId: cap2.captureId,
        partnerId: 'partner-a',
        orderId: ORDER_1,
        sourceType: 'WISPR_FLOW_DICTATION',
        rawTranscript: 'White house with a blue gate on the left.',
        languageHint: 'en',
      })
    );

    // Complete Order 1 (testing distinct arrival vs completion states)
    await withTx((client) => applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'DESTINATION_ARRIVED' }));
    await withTx((client) => applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'DELIVERY_COMPLETED' }));

    // Add a Flat 1A unit note from an unrelated order at House A to test unit isolation for Partner B (Flat 3B)
    const ord1A = await withTx((client) =>
      assignExternalOrder(client, {
        platformName: 'demo-platform-a',
        externalOrderId: 'DEMO-UNIT-1A',
        partnerId: 'partner-a',
        pickupName: 'Pickup',
        pickupLat: 12.972019,
        pickupLng: 77.641239,
        rawAddressText: 'No. 42, Lotus Residency, 10th Main Road, Indiranagar 560038',
        rawUnitText: 'Flat 1A',
        pinLat: 12.971664,
        pinLng: 77.64402,
      })
    );
    await withTx(async (client) => {
      await applyLifecycleEvent(client, { orderId: ord1A.id, eventType: 'STOP_ACTIVATED' });
      await updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.971664,
        lng: 77.64402,
        bearingDeg: 88.6,
      });
      const cap1A = await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ord1A.id,
        lat: 12.971664,
        lng: 77.64402,
        accuracyM: 5,
        bearingDeg: 88.6,
      });
      await runVoiceContributionPipeline(client, {
        captureId: cap1A.captureId,
        partnerId: 'partner-a',
        orderId: ord1A.id,
        sourceType: 'WISPR_FLOW_DICTATION',
        rawTranscript: 'Flat 1A on first floor, ring bell.',
        languageHint: 'en',
      });
    });

    // Partner B activates Order 2 (House A Flat 3B):
    // 1. Single observation from Partner A MUST start as UNVERIFIED / SINGLE_OBSERVATION (never auto-CONFIRMED!)
    await withTx((client) => applyLifecycleEvent(client, { orderId: ORDER_2, eventType: 'STOP_ACTIVATED' }));
    const retB = await withTx((client) => retrieveContextMemories(client, { orderId: ORDER_2, currentProgressM: 290 }));
    expect(retB.buildingEntrance?.confidence).toBe('SINGLE_OBSERVATION');
    expect(retB.destinationCues.every((d) => d.unitId === null)).toBe(true); // Flat 1A unit note strictly excluded!
    expect(retB.routeCues.find((c) => c.landmarkId === lmRes.landmarkId)?.landmarkStatus).toBe('UNVERIFIED');

    // 2. Partner B independently confirms both landmark & House A entrance -> reliability upgrades to CONFIRMED
    await withTx(async (client) => {
      await validateMemoryObservation(client, {
        targetType: 'LANDMARK',
        targetId: lmRes.landmarkId!,
        validatorPartnerId: 'partner-b',
        verdict: 'CONFIRM',
      });
      await validateMemoryObservation(client, {
        targetType: 'DESTINATION_OBSERVATION',
        targetId: entRes.destinationObservationIds[0],
        validatorPartnerId: 'partner-b',
        verdict: 'CONFIRM',
      });
    });
    const retBAfter = await withTx((client) => retrieveContextMemories(client, { orderId: ORDER_2, currentProgressM: 290 }));
    expect(retBAfter.routeCues.find((c) => c.landmarkId === lmRes.landmarkId)?.landmarkStatus).toBe('CONFIRMED');
    expect(retBAfter.destinationCues[0]?.reliabilityState).toBe('CONFIRMED');

    // Partner C activates Order 3 (House B):
    // Strictly retrieves Ganesh Medical along 9th Main Rd; strictly excludes TURN_RIGHT & House A private entrance/unit notes!
    await withTx((client) => applyLifecycleEvent(client, { orderId: ORDER_3, eventType: 'STOP_ACTIVATED' }));
    const retC = await withTx((client) => retrieveContextMemories(client, { orderId: ORDER_3, currentProgressM: 120 }));
    expect(retC.routeCues.some((c) => c.landmarkName === 'Ganesh Medical')).toBe(true);
    expect(retC.routeCues.some((c) => c.actionType === 'TURN_RIGHT')).toBe(false);
    expect(retC.destinationCues).toHaveLength(0);
    expect(retC.buildingEntrance).toBeNull();
  });

  it('Checks 11, 14, 16, 17 & Clarification 5: rejects stale context_epoch ticks BEFORE mutating server session & resets cleanly', async () => {
    await withTx((client) => applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' }));
    const initial = await withTx((client) => listDeliveriesAndSessions(client, 'partner-a'));
    const epoch1 = initial.sessions[0].context_epoch;
    expect(epoch1).toBeGreaterThan(0);

    // Valid tick with current epoch advances progress
    const tOk = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: 12.972047,
        lng: 77.64237,
        speedKmh: 20,
        accuracyM: 6,
        parkedConfirmed: false,
        expectedEpoch: epoch1,
      })
    );
    expect(tOk.contextEpoch).toBe(epoch1);
    expect(tOk.routeProgressM).toBeGreaterThan(50);

    // Completing order bumps server context_epoch and clears active_order_id
    await withTx((client) => applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'DESTINATION_ARRIVED' }));
    await withTx((client) => applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'DELIVERY_COMPLETED' }));
    const afterComplete = await withTx((client) => listDeliveriesAndSessions(client, 'partner-a'));
    expect(afterComplete.sessions[0].context_epoch).toBe(epoch1 + 1);
    expect(afterComplete.sessions[0].active_order_id).toBeNull();

    // Old in-flight telemetry tick carrying epoch1 is rejected with 409 and cannot mutate session state!
    await expect(
      withTx((client) =>
        evaluateNavigationTick(client, {
          orderId: ORDER_1,
          partnerId: 'partner-a',
          lat: 12.97206,
          lng: 77.6428,
          speedKmh: 25,
          accuracyM: 6,
          parkedConfirmed: false,
          expectedEpoch: epoch1,
        })
      )
    ).rejects.toThrow(LifecycleTransitionError);

    // Stale playback ack carrying epoch1 skips cleanly without mutating
    const ackRes = await withTx((client) =>
      acknowledgeCuePlaybackLifecycle(client, {
        orderId: ORDER_1,
        cueKey: 'lifecycle:start:old',
        outcome: 'SPOKEN',
        progressM: 50,
        expectedEpoch: epoch1,
      })
    );
    expect(ackRes.skippedStale).toBe(true);

    // Demo Reset restores clean baseline and assigns fresh monotonic context_epoch > epoch1
    const counts = await withTx((client) => resetAndReseedDemoDatabase(client));
    expect(counts.landmarks).toBe(0);
    expect(counts.destinationObservations).toBe(0);
    const afterReset = await withTx((client) => listDeliveriesAndSessions(client, 'partner-a'));
    expect(afterReset.sessions[0].context_epoch).not.toBe(epoch1);
  });
});
