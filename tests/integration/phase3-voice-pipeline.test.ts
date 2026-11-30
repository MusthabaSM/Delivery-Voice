import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  applyLifecycleEvent,
  updatePartnerSessionState,
} from '@/lib/delivery/lifecycle';
import { resetAndReseedDemoDatabase } from '@/lib/demo/baseline-seed';
import { validateMemoryObservation } from '@/lib/memory/validation';
import {
  CaptureSessionError,
  startServerVoiceCapture,
} from '@/lib/voice/capture-session';
import { runVoiceContributionPipeline } from '@/lib/voice/contribution-pipeline';
import { VERIFIED_PHASE1_TRANSCRIPTS } from '@/lib/voice/fixtures/verified-transcripts';
import {
  acknowledgeCuePlaybackLifecycle,
  evaluateNavigationTick,
} from '@/lib/voice/orchestrator/decision-engine';

const { Pool } = pg;
const TEST_DB_URL = process.env.TEST_DATABASE_URL || '';

function assertSafeIsolatedTestDatabase(dbUrl: string) {
  if (!dbUrl || !dbUrl.includes('_test')) {
    throw new Error('TEST_DATABASE_URL must target an isolated *_test database.');
  }
}

const ORDER_1 = '33333333-3333-4333-8333-333333330001'; // Partner A -> House A
const ORDER_2 = '33333333-3333-4333-8333-333333330002'; // Partner B -> House A (typo match)
const ORDER_3 = '33333333-3333-4333-8333-333333330003'; // Partner C -> House B (8th Main)

describe('Phase 3 PostgreSQL + PostGIS Voice Pipeline & Contextual Orchestration Integration', () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    assertSafeIsolatedTestDatabase(TEST_DB_URL);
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

  async function completeOrderCleanly(orderId: string) {
    await withTx((client) =>
      applyLifecycleEvent(client, { orderId, eventType: 'DESTINATION_ARRIVED' })
    );
    await withTx((client) =>
      applyLifecycleEvent(client, { orderId, eventType: 'DELIVERY_COMPLETED' })
    );
  }

  async function runPartnerAScenarioA() {
    // 1. Activate Order 1 & park safely near Ganesh Medical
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

    // 2. Capture & commit Phase 1 verified Tamil transcript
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
    const res1 = await withTx((client) =>
      runVoiceContributionPipeline(client, {
        captureId: cap1.captureId,
        partnerId: 'partner-a',
        orderId: ORDER_1,
        sourceType: 'WISPR_FLOW_DICTATION',
        rawTranscript: VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript,
        languageHint: 'ta',
      })
    );

    // 3. Drive to House A, park safely, and speak entrance observation
    await withTx(async (client) => {
      await updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.971664,
        lng: 77.64402,
        bearingDeg: 88.6,
      });
    });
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
    const res2 = await withTx((client) =>
      runVoiceContributionPipeline(client, {
        captureId: cap2.captureId,
        partnerId: 'partner-a',
        orderId: ORDER_1,
        sourceType: 'WISPR_FLOW_DICTATION',
        rawTranscript: 'White house with a blue gate on the left.',
        languageHint: 'en',
      })
    );

    return { res1, res2 };
  }

  it('Check 13-15: executes full Scenarios A -> B -> C starting from empty shared memory using real speech transcripts', async () => {
    // Baseline verification: zero shared landmarks or observations before Partner A
    const preCounts = await withTx(async (client) => {
      const lm = await client.query<{ c: string }>('SELECT count(*)::text AS c FROM landmarks');
      const d = await client.query<{ c: string }>('SELECT count(*)::text AS c FROM destination_observations');
      return { landmarks: Number(lm.rows[0].c), destObs: Number(d.rows[0].c) };
    });
    expect(preCounts.landmarks).toBe(0);
    expect(preCounts.destObs).toBe(0);

    // Scenario A: Partner A speaks Phase 1 Tamil transcript + House A entrance
    const { res1, res2 } = await runPartnerAScenarioA();
    expect(res1.status).toBe('PERSISTED');
    expect(res1.landmarkId).toBeTruthy();
    expect(res1.instructionIds).toHaveLength(2); // LANDMARK_PASS + TURN_RIGHT
    expect(res2.status).toBe('PERSISTED');
    expect(res2.destinationObservationIds).toHaveLength(1);

    // Verify DB records LISR payload & committed session
    const dbCheck = await withTx(async (client) => {
      const vc = await client.query<{ nlu_provider: string; fallback_used: boolean }>(
        `SELECT nlu_provider, fallback_used FROM voice_contributions WHERE id = $1`,
        [res1.contributionId]
      );
      const lm = await client.query<{ canonical_name: string }>(
        `SELECT canonical_name FROM landmarks WHERE id = $1`,
        [res1.landmarkId]
      );
      return { vc: vc.rows[0], lm: lm.rows[0] };
    });
    expect(dbCheck.vc.nlu_provider).toBe('deterministic');
    expect(dbCheck.lm.canonical_name).toBe('Ganesh Medical');

    // Complete Partner A Order 1 cleanly
    await completeOrderCleanly(ORDER_1);

    // Scenario B: Partner B (Hindi, House A typo) activates stop & receives fused + entrance cues in Hindi BEFORE arrival
    await withTx((client) =>
      applyLifecycleEvent(client, { orderId: ORDER_2, eventType: 'STOP_ACTIVATED' })
    );

    const tickBApproach = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_2,
        partnerId: 'partner-b',
        lat: 12.972062,
        lng: 77.64289, // inside announcement window before 4th Cross junction
        speedKmh: 20,
        accuracyM: 6,
        parkedConfirmed: false,
      })
    );
    expect(tickBApproach.navState).toBe('ON_ROUTE');
    const fusedCue = tickBApproach.eligibleCues.find((c) => c.source === 'FUSED');
    expect(fusedCue).toBeDefined();
    expect(fusedCue?.language).toBe('hi');
    expect(fusedCue?.spokenText).toContain('Ganesh Medical');
    expect(fusedCue?.spokenText).toContain('दाएं मुड़ें');

    // Final approach BEFORE DESTINATION_ARRIVED delivers House A entrance cue in Hindi
    const tickBFinal = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_2,
        partnerId: 'partner-b',
        lat: 12.971662,
        lng: 77.64385,
        speedKmh: 15,
        accuracyM: 5,
        parkedConfirmed: false,
      })
    );
    expect(tickBFinal.inFinalApproach).toBe(true);
    const entranceCue = tickBFinal.eligibleCues.find((c) => c.category === 'FINAL_APPROACH_ENTRANCE');
    expect(entranceCue).toBeDefined();
    expect(entranceCue?.language).toBe('hi');
    expect(entranceCue?.spokenText).toContain('White house with a blue gate');

    await completeOrderCleanly(ORDER_2);

    // Scenario C: Partner C (Tamil, House B on 8th Main -> LEFT at NODE_4TH_9TH)
    await withTx((client) =>
      applyLifecycleEvent(client, { orderId: ORDER_3, eventType: 'STOP_ACTIVATED' })
    );
    const tickCApproach = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_3,
        partnerId: 'partner-c',
        lat: 12.972053,
        lng: 77.64258,
        speedKmh: 22,
        accuracyM: 6,
        parkedConfirmed: false,
      })
    );
    const tickCTurn = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_3,
        partnerId: 'partner-c',
        lat: 12.972062,
        lng: 77.64289,
        speedKmh: 22,
        accuracyM: 6,
        parkedConfirmed: false,
      })
    );
    const allCuesC = [...tickCApproach.eligibleCues, ...tickCTurn.eligibleCues];
    // Receives Ganesh Medical (reusable along 9th Main Rd)
    expect(allCuesC.some((c) => c.landmarkName === 'Ganesh Medical')).toBe(true);
    // Receives baseline LEFT turn onto 4th Cross Road North, NEVER Partner A's TURN_RIGHT!
    expect(allCuesC.some((c) => c.actionType === 'TURN_LEFT')).toBe(true);
    expect(allCuesC.some((c) => c.actionType === 'TURN_RIGHT')).toBe(false);

    // Final approach for House B must NOT leak House A entrance observation!
    const tickCFinal = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_3,
        partnerId: 'partner-c',
        lat: 12.972625,
        lng: 77.6442,
        speedKmh: 15,
        accuracyM: 5,
        parkedConfirmed: false,
      })
    );
    expect(tickCFinal.eligibleCues.some((c) => c.category === 'FINAL_APPROACH_ENTRANCE')).toBe(false);
  });

  it('Check 16: enforces duplicate suppression and large GPS jump stale suppression', async () => {
    await runPartnerAScenarioA();
    await completeOrderCleanly(ORDER_1);
    await withTx((client) =>
      applyLifecycleEvent(client, { orderId: ORDER_2, eventType: 'STOP_ACTIVATED' })
    );

    // 1. Trigger fused cue at 180m and acknowledge SPOKEN
    const t1 = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_2,
        partnerId: 'partner-b',
        lat: 12.972062,
        lng: 77.64289,
        speedKmh: 20,
        accuracyM: 6,
        parkedConfirmed: false,
      })
    );
    const fused = t1.eligibleCues.find((c) => c.source === 'FUSED')!;
    expect(fused).toBeDefined();
    await withTx((client) =>
      acknowledgeCuePlaybackLifecycle(client, {
        orderId: ORDER_2,
        cueKey: fused.cueKey,
        outcome: 'SPOKEN',
        progressM: t1.routeProgressM,
      })
    );

    // Repeat nearby GPS tick must NOT duplicate already SPOKEN cue
    const t2 = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_2,
        partnerId: 'partner-b',
        lat: 12.972064,
        lng: 77.64292,
        speedKmh: 20,
        accuracyM: 6,
        parkedConfirmed: false,
      })
    );
    expect(t2.eligibleCues.some((c) => c.cueKey === fused.cueKey)).toBe(false);

    // 2. On Order 3 (fresh), large GPS jump past junction (onto SEG_8TH_MAIN) marks passed cues SKIPPED_STALE
    await withTx((client) =>
      applyLifecycleEvent(client, { orderId: ORDER_3, eventType: 'STOP_ACTIVATED' })
    );
    const jumpTick = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_3,
        partnerId: 'partner-c',
        lat: 12.972607,
        lng: 77.643654, // already turned onto 8th Main Rd
        speedKmh: 25,
        accuracyM: 6,
        parkedConfirmed: false,
      })
    );
    expect(jumpTick.suppressedStaleCueKeys.length).toBeGreaterThan(0);
    expect(jumpTick.eligibleCues.some((c) => c.landmarkName === 'Ganesh Medical')).toBe(false);
    expect(jumpTick.eligibleCues.some((c) => c.actionType === 'TURN_LEFT')).toBe(false);
  });

  it('Check 17: tolerates minor GPS jitter within dynamic bound while suppressing turns when genuinely OFF_ROUTE', async () => {
    await runPartnerAScenarioA();
    await completeOrderCleanly(ORDER_1);
    await withTx((client) =>
      applyLifecycleEvent(client, { orderId: ORDER_2, eventType: 'STOP_ACTIVATED' })
    );

    // Minor ~15m wobble north of 10th Main (with 8m GPS acc -> tolerance 20m): stays ON_ROUTE
    const jitterTick = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_2,
        partnerId: 'partner-b',
        lat: 12.971785,
        lng: 77.643673,
        speedKmh: 18,
        accuracyM: 8,
        parkedConfirmed: false,
      })
    );
    expect(jitterTick.navState).toBe('ON_ROUTE');
    expect(jitterTick.distanceToRouteM).toBeLessThanOrEqual(jitterTick.jitterToleranceM);

    // Genuine 65m deviation onto 11th Main South: switches to OFF_ROUTE & emits OFF_ROUTE_REASSESS
    const offRouteTick = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_2,
        partnerId: 'partner-b',
        lat: 12.97106,
        lng: 77.643673,
        speedKmh: 25,
        accuracyM: 6,
        parkedConfirmed: false,
      })
    );
    expect(offRouteTick.navState).toBe('OFF_ROUTE');
    expect(offRouteTick.eligibleCues).toHaveLength(1);
    expect(offRouteTick.eligibleCues[0].category).toBe('OFF_ROUTE_REASSESS');
  });

  it('Check 18: performs live DB reliability revalidation before playback even after STOP_ACTIVATED preloading', async () => {
    const { res1, res2 } = await runPartnerAScenarioA();
    await completeOrderCleanly(ORDER_1);

    // STOP_ACTIVATED preloads positive House A & Ganesh Medical memory
    await withTx((client) =>
      applyLifecycleEvent(client, { orderId: ORDER_2, eventType: 'STOP_ACTIVATED' })
    );

    // Mid-session before Partner B arrives: another partner flags CONFLICT on House A destination observation & Ganesh Medical!
    await withTx(async (client) => {
      await validateMemoryObservation(client, {
        targetType: 'DESTINATION_OBSERVATION',
        targetId: res2.destinationObservationIds[0],
        validatorPartnerId: 'partner-c',
        verdict: 'CONFLICT',
        notes: 'Gate repainted green and access moved',
        competingNote: 'Green gate now',
      });
      await validateMemoryObservation(client, {
        targetType: 'LANDMARK',
        targetId: res1.landmarkId!,
        validatorPartnerId: 'partner-c',
        verdict: 'CONFLICT',
        notes: 'Medical shop signboard removed',
      });
    });

    // Very next ticks must suppress definitive guidance & emit CONFLICT_CAUTION
    const approachTick = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_2,
        partnerId: 'partner-b',
        lat: 12.972062,
        lng: 77.64289,
        speedKmh: 20,
        accuracyM: 6,
        parkedConfirmed: false,
      })
    );
    expect(approachTick.suppressedConflictCueKeys.length).toBeGreaterThan(0);
    expect(approachTick.eligibleCues.some((c) => c.category === 'CONFLICT_CAUTION')).toBe(true);
    expect(approachTick.eligibleCues.some((c) => c.source === 'FUSED')).toBe(false);

    const finalTick = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_2,
        partnerId: 'partner-b',
        lat: 12.971662,
        lng: 77.64385,
        speedKmh: 15,
        accuracyM: 5,
        parkedConfirmed: false,
      })
    );
    expect(finalTick.eligibleCues.some((c) => c.category === 'FINAL_APPROACH_ENTRANCE')).toBe(false);
    expect(finalTick.eligibleCues.some((c) => c.category === 'CONFLICT_CAUTION')).toBe(true);
  });

  it('Check 19: invalidates open captures on safety change, order completion, or accuracy-bounded drift (>25m/15-35m)', async () => {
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

    // 1. Leaving SAFELY_PARKED invalidates capture permanently even if rider re-parks!
    const capSafety = await withTx((client) =>
      startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.972058,
        lng: 77.642774,
        accuracyM: 6,
        bearingDeg: 88.4,
      })
    );
    await withTx((client) =>
      updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'MOVING',
        speedKmh: 18,
      })
    );
    await withTx((client) =>
      updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
      })
    );
    await expect(
      withTx((client) =>
        runVoiceContributionPipeline(client, {
          captureId: capSafety.captureId,
          partnerId: 'partner-a',
          orderId: ORDER_1,
          sourceType: 'WISPR_FLOW_DICTATION',
          rawTranscript: 'This is Ganesh Medical',
        })
      )
    ).rejects.toThrow(CaptureSessionError);

    // 2. Accuracy-bounded drift (> 15m allowed when acc=6m -> old 150m tolerance rejected!)
    const capDrift = await withTx((client) =>
      startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.972058,
        lng: 77.642774,
        accuracyM: 6,
        bearingDeg: 88.4,
      })
    );
    await expect(
      withTx((client) =>
        runVoiceContributionPipeline(client, {
          captureId: capDrift.captureId,
          partnerId: 'partner-a',
          orderId: ORDER_1,
          sourceType: 'WISPR_FLOW_DICTATION',
          rawTranscript: 'This is Ganesh Medical',
          currentLat: 12.97246, // ~45m north
          currentLng: 77.642774,
          currentAccuracyM: 6,
        })
      )
    ).rejects.toThrow(/drifted/i);

    // 3. Completing order invalidates any open capture
    const capOrder = await withTx((client) =>
      startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.972058,
        lng: 77.642774,
        accuracyM: 6,
        bearingDeg: 88.4,
      })
    );
    await completeOrderCleanly(ORDER_1);
    await expect(
      withTx((client) =>
        runVoiceContributionPipeline(client, {
          captureId: capOrder.captureId,
          partnerId: 'partner-a',
          orderId: ORDER_1,
          sourceType: 'WISPR_FLOW_DICTATION',
          rawTranscript: 'This is Ganesh Medical',
        })
      )
    ).rejects.toThrow(CaptureSessionError);
  });

  it('Check 20-21: blocks false coordinate binding under poor GPS (>25m) & rejects incompatible active-route turns', async () => {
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

    // Check 20: Poor GPS accuracy (42m > 25m) stores UNRESOLVED_LOCATION with null landmark_anchor
    const capPoor = await withTx((client) =>
      startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.972058,
        lng: 77.642774,
        accuracyM: 42,
        bearingDeg: 88.4,
      })
    );
    expect(capPoor.poorGpsAccuracyWarning).toBe(true);

    const resPoor = await withTx((client) =>
      runVoiceContributionPipeline(client, {
        captureId: capPoor.captureId,
        partnerId: 'partner-a',
        orderId: ORDER_1,
        sourceType: 'WISPR_FLOW_DICTATION',
        rawTranscript: 'This is Ganesh Medical',
      })
    );
    expect(resPoor.status).toBe('UNRESOLVED_SAVED');
    expect(resPoor.instructionIds).toHaveLength(0);
    const lmRow = await withTx((client) =>
      client.query<{ status: string; has_anchor: boolean }>(
        `SELECT status, (landmark_anchor IS NOT NULL) AS has_anchor FROM landmarks WHERE id = $1`,
        [resPoor.landmarkId]
      )
    );
    expect(lmRow.rows[0].status).toBe('UNRESOLVED_LOCATION');
    expect(lmRow.rows[0].has_anchor).toBe(false);

    // Check 21: Incompatible turn maneuver against Order 1 route (which turns RIGHT at 4th Cross)
    const capWrongTurn = await withTx((client) =>
      startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.972058,
        lng: 77.642774,
        accuracyM: 6,
        bearingDeg: 88.4,
      })
    );
    const resWrongTurn = await withTx((client) =>
      runVoiceContributionPipeline(client, {
        captureId: capWrongTurn.captureId,
        partnerId: 'partner-a',
        orderId: ORDER_1,
        sourceType: 'WISPR_FLOW_DICTATION',
        rawTranscript: 'Turn left at the next junction.',
      })
    );
    expect(resWrongTurn.status).toBe('NEEDS_CLARIFICATION');
    expect(resWrongTurn.contributionId).toBeNull();
    expect(resWrongTurn.clarificationPrompt).toMatch(/does not match the active route/i);
  });

  it('Check 22: persists rich visual destination attributes in DB and delivers concise multilingual guidance for future riders without leaking unit notes', async () => {
    await withTx(async (client) => {
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' });
      await updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.971664,
        lng: 77.64402,
        bearingDeg: 88.6,
      });
    });

    const cap = await withTx((client) =>
      startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.971664,
        lng: 77.64402,
        accuracyM: 5,
        bearingDeg: 88.6,
      })
    );

    const richSpeech =
      'This is a yellow two-storey house near the temple. It has a black gate and a red nameboard. The entrance is on the left side of the road.';
    const contrib = await withTx((client) =>
      runVoiceContributionPipeline(client, {
        captureId: cap.captureId,
        partnerId: 'partner-a',
        orderId: ORDER_1,
        sourceType: 'WISPR_FLOW_DICTATION',
        rawTranscript: richSpeech,
        languageHint: 'en',
      })
    );
    expect(contrib.status).toBe('PERSISTED');
    expect(contrib.destinationObservationIds).toHaveLength(1);

    const storedPayload = await withTx(async (client) => {
      const r = await client.query<{ semantic_payload: Record<string, unknown> }>(
        `SELECT semantic_payload FROM destination_observations WHERE id = $1`,
        [contrib.destinationObservationIds[0]]
      );
      return r.rows[0].semantic_payload;
    });
    expect(storedPayload.houseColour).toBe('yellow');
    expect(storedPayload.gateColour).toBe('black');
    expect(storedPayload.floorsCount).toBe(2);
    expect(String(storedPayload.nearbyLandmark).toLowerCase()).toContain('temple');
    expect(storedPayload.side).toBe('LEFT');
    expect(storedPayload.otherFeatures).toEqual(
      expect.arrayContaining([expect.stringMatching(/red nameboard/i)])
    );

    await completeOrderCleanly(ORDER_1);

    // Partner B approaches House A in Hindi and receives structured visual entrance cue with unverified notice
    await withTx((client) =>
      applyLifecycleEvent(client, { orderId: ORDER_2, eventType: 'STOP_ACTIVATED' })
    );
    const tickB = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_2,
        partnerId: 'partner-b',
        lat: 12.971662,
        lng: 77.64385,
        speedKmh: 15,
        accuracyM: 5,
        parkedConfirmed: false,
      })
    );
    const entranceCue = tickB.eligibleCues.find((c) => c.category === 'FINAL_APPROACH_ENTRANCE');
    expect(entranceCue).toBeDefined();
    expect(entranceCue?.spokenText.toLowerCase()).toContain('yellow');
    expect(entranceCue?.spokenText.toLowerCase()).toContain('black gate');
    expect(entranceCue?.spokenText).toContain('असत्यापित');
    // Order 1 customer private unit text must never appear in shared Order 2 guidance
    expect(entranceCue?.spokenText).not.toMatch(/Flat\s+3B/i);
  });
});
