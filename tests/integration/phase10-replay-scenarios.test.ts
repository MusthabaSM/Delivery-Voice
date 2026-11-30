import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  applyLifecycleEvent,
  LifecycleTransitionError,
  listDeliveriesAndSessions,
  updatePartnerSessionState,
} from '@/lib/delivery/lifecycle';
import { resetAndReseedDemoDatabase } from '@/lib/demo/baseline-seed';
import { DemoReplayError, replayFinalApproach, restartDemoDelivery } from '@/lib/demo/replay';
import { retrieveContextMemories } from '@/lib/geo/retrieval/context-retrieval';
import { undoLastContribution } from '@/lib/memory/contribution';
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

const ORDER_1 = '33333333-3333-4333-8333-333333330001'; // Partner A -> House A Flat 3B
const ORDER_2 = '33333333-3333-4333-8333-333333330002'; // Partner B -> House A Flat 3B

describe('Phase 10 Replayable Demo Scenarios & Knowledge Deduplication Integration', () => {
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

  const savedAppEnv = process.env.APP_ENV;
  const savedDemoMode = process.env.DEMO_MODE;
  const savedAllowReset = process.env.ALLOW_DEMO_RESET;

  beforeEach(async () => {
    process.env.APP_ENV = 'demo';
    process.env.DEMO_MODE = 'true';
    process.env.ALLOW_DEMO_RESET = 'true';
    await withTx(async (client) => {
      await resetAndReseedDemoDatabase(client);
      await client.query(`
        INSERT INTO app_metadata (key, value)
        VALUES ('demo_sandbox', 'true'), ('demo_sandbox_db', current_database())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      `);
    });
  });

  afterEach(() => {
    if (savedAppEnv === undefined) {
      delete process.env.APP_ENV;
    } else {
      process.env.APP_ENV = savedAppEnv;
    }
    if (savedDemoMode === undefined) {
      delete process.env.DEMO_MODE;
    } else {
      process.env.DEMO_MODE = savedDemoMode;
    }
    if (savedAllowReset === undefined) {
      delete process.env.ALLOW_DEMO_RESET;
    } else {
      process.env.ALLOW_DEMO_RESET = savedAllowReset;
    }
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

  it('restarts completed, failed, cancelled, and arrived deliveries while preserving partner, language, destination, and shared knowledge', async () => {
    // 1. Partner A selects Tamil, activates ORDER_1, parks, contributes landmark + entrance, arrives, completes
    await withTx(async (client) => {
      await updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'MOVING',
        speedKmh: 20,
        preferredLanguage: 'ta',
      });
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' });
      await updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.972058,
        lng: 77.642774,
        bearingDeg: 88.4,
      });

      const lmCap = await startServerVoiceCapture(client, {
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
        captureId: lmCap.captureId,
        rawTranscript: VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript,
        languageHint: 'ta',
        sourceType: 'WISPR_FLOW_DICTATION',
      });

      await updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.971664,
        lng: 77.64402,
        bearingDeg: 88.6,
      });
      const entCap = await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.971664,
        lng: 77.64402,
        accuracyM: 5,
        bearingDeg: 88.6,
      });
      await runVoiceContributionPipeline(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        captureId: entCap.captureId,
        rawTranscript: 'White house with a blue gate on the left.',
        languageHint: 'en',
        sourceType: 'WISPR_FLOW_DICTATION',
      });

      // Leave an open voice capture session on partner-a to verify Restart invalidates pending captures
      await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.971664,
        lng: 77.64402,
        accuracyM: 5,
        bearingDeg: 88.6,
      });

      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'DESTINATION_ARRIVED' });
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'DELIVERY_COMPLETED' });
    });

    // Normal strict lifecycle remains enforced: cannot transition DELIVERY_COMPLETED -> STOP_ACTIVATED normally
    await expect(
      withTx((client) =>
        applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' })
      )
    ).rejects.toThrow(LifecycleTransitionError);

    // 2. Restart Delivery from DELIVERY_COMPLETED
    const restartRes = await withTx((client) =>
      restartDemoDelivery(client, { orderId: ORDER_1 })
    );
    expect(restartRes.previousStatus).toBe('DELIVERY_COMPLETED');
    expect(restartRes.restoredStatus).toBe('ASSIGNED');
    expect(restartRes.order.status).toBe('ASSIGNED');
    expect(restartRes.order.partnerId).toBe('partner-a');
    expect(restartRes.order.lastProgressM).toBe(0);

    // Language preserved, safety reset to MOVING, open capture invalidated, shared knowledge intact
    const stateCheck = await withTx(async (client) => {
      const ds = await listDeliveriesAndSessions(client, 'partner-a');
      const lmCount = await client.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM landmarks');
      const doCount = await client.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM destination_observations'
      );
      const openCap = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM voice_capture_sessions WHERE partner_id = 'partner-a' AND status = 'OPEN'`
      );
      const cueCount = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM session_announced_cues WHERE order_id = $1`,
        [ORDER_1]
      );
      return {
        session: ds.sessions[0],
        landmarks: Number(lmCount.rows[0].cnt),
        destObs: Number(doCount.rows[0].cnt),
        openCap: Number(openCap.rows[0].cnt),
        cues: Number(cueCount.rows[0].cnt),
      };
    });
    expect(stateCheck.session.preferred_language).toBe('ta');
    expect(stateCheck.session.safety_state).toBe('MOVING');
    expect(stateCheck.session.route_progress_m).toBe(0);
    expect(stateCheck.landmarks).toBe(1);
    expect(stateCheck.destObs).toBe(1);
    expect(stateCheck.openCap).toBe(0);
    expect(stateCheck.cues).toBe(0);

    // Verify restart from DELIVERY_FAILED and ORDER_CANCELLED, then complete again with same partner A
    await withTx(async (client) => {
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' });
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'DELIVERY_FAILED' });
    });
    const afterFailed = await withTx((client) => restartDemoDelivery(client, { orderId: ORDER_1 }));
    expect(afterFailed.previousStatus).toBe('DELIVERY_FAILED');
    expect(afterFailed.order.status).toBe('ASSIGNED');

    await withTx((client) =>
      applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'ORDER_CANCELLED' })
    );
    const afterCancelled = await withTx((client) =>
      restartDemoDelivery(client, { orderId: ORDER_1 })
    );
    expect(afterCancelled.previousStatus).toBe('ORDER_CANCELLED');
    expect(afterCancelled.order.status).toBe('ASSIGNED');

    await withTx(async (client) => {
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' });
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'DESTINATION_ARRIVED' });
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'DELIVERY_COMPLETED' });
    });
    const completedAgain = await withTx((client) => listDeliveriesAndSessions(client, 'partner-a'));
    expect(completedAgain.orders.find((o) => o.id === ORDER_1)?.status).toBe('DELIVERY_COMPLETED');
  });

  it('replays final approach ~100m before destination and re-triggers final-approach entrance cue', async () => {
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
      const entCap = await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.971664,
        lng: 77.64402,
        accuracyM: 5,
        bearingDeg: 88.6,
      });
      await runVoiceContributionPipeline(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        captureId: entCap.captureId,
        rawTranscript: 'White house with a blue gate on the left.',
        languageHint: 'en',
        sourceType: 'WISPR_FLOW_DICTATION',
      });
      const sess = await listDeliveriesAndSessions(client, 'partner-a');
      await acknowledgeCuePlaybackLifecycle(client, {
        orderId: ORDER_1,
        cueKey: 'final_approach:entrance:11111111-1111-4111-8111-111111110001',
        outcome: 'SPOKEN',
        progressM: 320,
        expectedEpoch: sess.sessions[0].context_epoch,
      });
      await applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'DESTINATION_ARRIVED' });
    });

    // Replay ~100m approach directly from DESTINATION_ARRIVED
    const replay = await withTx((client) =>
      replayFinalApproach(client, { orderId: ORDER_1, metersBeforeDestination: 100 })
    );
    expect(replay.previousStatus).toBe('DESTINATION_ARRIVED');
    expect(replay.restoredStatus).toBe('STOP_ACTIVATED');
    expect(replay.remainingRouteM).toBeGreaterThan(0);
    expect(replay.remainingRouteM).toBeLessThanOrEqual(115);

    // Tick near destination now re-announces the final-approach entrance cue cleanly!
    const destPos = interpolatePositionAtProgress(
      replay.order.route!,
      replay.order.route!.totalLengthM
    );
    const tick = await withTx((client) =>
      evaluateNavigationTick(client, {
        orderId: ORDER_1,
        partnerId: 'partner-a',
        lat: destPos.lat,
        lng: destPos.lng,
        speedKmh: 18,
        accuracyM: 6,
        parkedConfirmed: false,
        expectedEpoch: replay.contextEpoch,
      })
    );
    expect(
      tick.eligibleCues.some((c) => c.category === 'FINAL_APPROACH_ENTRANCE')
    ).toBe(true);
  });

  it('prevents same-partner duplicate knowledge and false verification inflation on replayed deliveries', async () => {
    let landmarkId = '';
    let instructionIds1: string[] = [];
    let instructionIds1b: string[] = [];
    let destObsId = '';
    let initialInstructionTotal = 0;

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
      const res1 = await runVoiceContributionPipeline(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        captureId: cap1.captureId,
        rawTranscript: VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript,
        languageHint: 'ta',
        sourceType: 'WISPR_FLOW_DICTATION',
      });
      landmarkId = res1.landmarkId!;
      instructionIds1 = res1.instructionIds;

      await updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.971664,
        lng: 77.64402,
        bearingDeg: 88.6,
      });
      const cap1b = await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.971664,
        lng: 77.64402,
        accuracyM: 5,
        bearingDeg: 88.6,
      });
      const res1b = await runVoiceContributionPipeline(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        captureId: cap1b.captureId,
        rawTranscript: 'White house with a blue gate on the left.',
        languageHint: 'en',
        sourceType: 'WISPR_FLOW_DICTATION',
      });
      instructionIds1b = res1b.instructionIds;
      destObsId = res1b.destinationObservationIds[0]!;
      const riCntRes = await client.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM route_instructions'
      );
      initialInstructionTotal = Number(riCntRes.rows[0].cnt);
    });

    // Self-confirmation by same partner A must NOT increment verification_count or promote to CONFIRMED
    const selfConfirm = await withTx((client) =>
      validateMemoryObservation(client, {
        targetType: 'LANDMARK',
        targetId: landmarkId,
        validatorPartnerId: 'partner-a',
        verdict: 'CONFIRM',
      })
    );
    expect(selfConfirm.deduplicated).toBe(true);
    expect(selfConfirm.newState).toBe('UNVERIFIED');

    // Restart delivery, partner A replays & submits identical contributions again
    await withTx((client) => restartDemoDelivery(client, { orderId: ORDER_1 }));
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
      const cap2 = await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.972058,
        lng: 77.642774,
        accuracyM: 6,
        bearingDeg: 88.4,
      });
      const res2 = await runVoiceContributionPipeline(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        captureId: cap2.captureId,
        rawTranscript: VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript,
        languageHint: 'ta',
        sourceType: 'WISPR_FLOW_DICTATION',
      });
      expect(res2.landmarkId).toBe(landmarkId);
      expect(res2.instructionIds).toEqual(instructionIds1);
      expect(res2.deduplicated).toBe(true);

      await updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.971664,
        lng: 77.64402,
        bearingDeg: 88.6,
      });
      const cap2b = await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.971664,
        lng: 77.64402,
        accuracyM: 5,
        bearingDeg: 88.6,
      });
      const res2b = await runVoiceContributionPipeline(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        captureId: cap2b.captureId,
        rawTranscript: 'White house with a blue gate on the left',
        languageHint: 'en',
        sourceType: 'WISPR_FLOW_DICTATION',
      });
      expect(res2b.instructionIds).toEqual(instructionIds1b);
      expect(res2b.destinationObservationIds[0]).toBe(destObsId);
      expect(res2b.deduplicated).toBe(true);
    });

    // Counts did NOT duplicate across landmarks, route_instructions, or destination_observations
    const countsAfterSamePartner = await withTx(async (client) => {
      const lm = await client.query<{ status: string; verification_count: number; cnt: string }>(
        `SELECT status, verification_count, (SELECT COUNT(*)::text FROM landmarks) AS cnt
         FROM landmarks WHERE id = $1`,
        [landmarkId]
      );
      const riRes = await client.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM route_instructions'
      );
      const doRes = await client.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM destination_observations'
      );
      return {
        landmarkStatus: lm.rows[0].status,
        verificationCount: lm.rows[0].verification_count,
        landmarkTotal: Number(lm.rows[0].cnt),
        instructionTotal: Number(riRes.rows[0].cnt),
        destObsTotal: Number(doRes.rows[0].cnt),
      };
    });
    expect(countsAfterSamePartner.landmarkTotal).toBe(1);
    expect(countsAfterSamePartner.instructionTotal).toBe(initialInstructionTotal);
    expect(countsAfterSamePartner.destObsTotal).toBe(1);
    expect(countsAfterSamePartner.landmarkStatus).toBe('UNVERIFIED');
    expect(countsAfterSamePartner.verificationCount).toBe(1);

    // Different rider (Partner B on ORDER_2) sees shared landmark & confirms ONCE -> CONFIRMED (count = 2)
    await withTx((client) => applyLifecycleEvent(client, { orderId: ORDER_2, eventType: 'STOP_ACTIVATED' }));
    const retB = await withTx((client) =>
      retrieveContextMemories(client, { orderId: ORDER_2, currentProgressM: 290 })
    );
    expect(retB.routeCues.some((c) => c.landmarkId === landmarkId)).toBe(true);

    const partnerBConfirm1 = await withTx((client) =>
      validateMemoryObservation(client, {
        targetType: 'LANDMARK',
        targetId: landmarkId,
        validatorPartnerId: 'partner-b',
        verdict: 'CONFIRM',
      })
    );
    expect(partnerBConfirm1.newState).toBe('CONFIRMED');

    // Second CONFIRM from same Partner B must NOT inflate verification_count beyond 2
    const partnerBConfirm2 = await withTx((client) =>
      validateMemoryObservation(client, {
        targetType: 'LANDMARK',
        targetId: landmarkId,
        validatorPartnerId: 'partner-b',
        verdict: 'CONFIRM',
      })
    );
    expect(partnerBConfirm2.deduplicated).toBe(true);

    const finalCount = await withTx(async (client) => {
      const r = await client.query<{ verification_count: number }>(
        'SELECT verification_count FROM landmarks WHERE id = $1',
        [landmarkId]
      );
      return r.rows[0].verification_count;
    });
    expect(finalCount).toBe(2);
  });

  it('blocks demo replay outside demo mode while keeping destructive full reset explicit', async () => {
    process.env.ALLOW_DEMO_RESET = 'false';

    await expect(
      withTx((client) => restartDemoDelivery(client, { orderId: ORDER_1 }))
    ).rejects.toThrow(DemoReplayError);

    process.env.APP_ENV = 'production';
    process.env.ALLOW_DEMO_RESET = 'true';

    await expect(
      withTx((client) => replayFinalApproach(client, { orderId: ORDER_1 }))
    ).rejects.toThrow(DemoReplayError);
  });

  it('undoes only the targeted contribution without deleting unrelated landmarks or entrance notes', async () => {
    await withTx((client) => applyLifecycleEvent(client, { orderId: ORDER_1, eventType: 'STOP_ACTIVATED' }));
    await withTx((client) =>
      updatePartnerSessionState(client, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.972058,
        lng: 77.642774,
        bearingDeg: 88.4,
      })
    );

    // 1. Save a valid landmark + turn contribution
    const firstCommit = await withTx(async (client) => {
      const cap1 = await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.972058,
        lng: 77.642774,
        accuracyM: 6,
        bearingDeg: 88.4,
      });
      return runVoiceContributionPipeline(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        captureId: cap1.captureId,
        rawTranscript: VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript,
        languageHint: 'ta',
        sourceType: 'WISPR_FLOW_DICTATION',
      });
    });
    expect(firstCommit.contributionId).toBeTruthy();

    // 2. Move safely and save a second destination entrance observation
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
    const secondCommit = await withTx(async (client) => {
      const cap2 = await startServerVoiceCapture(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        lat: 12.971664,
        lng: 77.64402,
        accuracyM: 5,
        bearingDeg: 88.6,
      });
      return runVoiceContributionPipeline(client, {
        partnerId: 'partner-a',
        orderId: ORDER_1,
        captureId: cap2.captureId,
        rawTranscript: 'Yellow house with a black gate near the temple',
        languageHint: 'en',
        sourceType: 'WISPR_FLOW_DICTATION',
      });
    });
    expect(secondCommit.contributionId).toBeTruthy();

    // Undo ONLY the second contribution
    const undoRes = await withTx((client) =>
      undoLastContribution(client, {
        partnerId: 'partner-a',
        contributionId: secondCommit.contributionId,
      })
    );
    expect(undoRes.undone).toBe(true);
    expect(undoRes.removedDestinationObservations).toBe(1);
    expect(undoRes.removedLandmarks).toBe(0);

    // First contribution's landmark remains intact in PostgreSQL while second destination observation is gone
    const afterUndo = await withTx(async (client) => {
      const lmCnt = await client.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM landmarks');
      const doCnt = await client.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM destination_observations WHERE voice_contribution_id = $1',
        [secondCommit.contributionId]
      );
      return { landmarks: Number(lmCnt.rows[0].cnt), secondDestObs: Number(doCnt.rows[0].cnt) };
    });
    expect(afterUndo.landmarks).toBe(1);
    expect(afterUndo.secondDestObs).toBe(0);
  });
});
