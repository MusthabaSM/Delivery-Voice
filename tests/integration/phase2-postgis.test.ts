import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createPhysicalAddressForOrder,
  resolveAddress,
} from '@/lib/address/resolver';
import { normalizeAddress } from '@/lib/address/normalizer';
import {
  applyLifecycleEvent,
  assignExternalOrder,
  LifecycleTransitionError,
  updatePartnerSessionState,
} from '@/lib/delivery/lifecycle';
import { resetAndReseedDemoDatabase } from '@/lib/demo/baseline-seed';
import { evaluateDatabaseSandboxSentinel } from '@/lib/demo/reset-guard';
import { retrieveContextMemories } from '@/lib/geo/retrieval/context-retrieval';
import {
  DemoRoadNetworkRoutingProvider,
  projectPointOntoRoute,
} from '@/lib/geo/routing/provider';
import {
  contributeSharedMemory,
  ContributionRejectedError,
} from '@/lib/memory/contribution';
import { validateMemoryObservation } from '@/lib/memory/validation';

const { Pool } = pg;

const TEST_DB_URL = process.env.TEST_DATABASE_URL || '';

function assertSafeIsolatedTestDatabase(dbUrl: string) {
  if (!dbUrl) {
    throw new Error(
      'TEST_DATABASE_URL must be explicitly set to an isolated test database (e.g. deliveryvoice_test).'
    );
  }
  if (
    dbUrl.includes('.neon.tech') ||
    dbUrl.includes('sslmode=require') ||
    dbUrl.includes('sslmode=verify-full')
  ) {
    throw new Error('Refusing to run integration tests against external/TLS database.');
  }
  if (!dbUrl.includes('_test')) {
    throw new Error('TEST_DATABASE_URL must target an isolated *_test database.');
  }
}

describe('Phase 2 PostgreSQL + PostGIS Geographical Intelligence Integration Suite', () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    assertSafeIsolatedTestDatabase(TEST_DB_URL);
    pool = new Pool({ connectionString: TEST_DB_URL, max: 4 });

    // Apply all migrations idempotently into isolated test DB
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

      // Mark isolated test DB explicitly as a test sandbox
      const dbRes = await client.query<{ db_name: string }>('SELECT current_database() AS db_name');
      const guard = evaluateDatabaseSandboxSentinel({
        isExternalTls: false,
        metadataRows: [
          { key: 'demo_sandbox', value: 'true' },
          { key: 'demo_sandbox_db', value: dbRes.rows[0].db_name },
        ],
        currentDatabase: dbRes.rows[0].db_name,
      });
      expect(guard.allowed).toBe(true);
    } finally {
      client.release();
    }
  });

  const inFlightTxs = new Set<Promise<unknown>>();
  let testGen = 0;

  beforeEach(async () => {
    const gen = ++testGen;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await resetAndReseedDemoDatabase(client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    expect(gen).toBe(testGen);
  });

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
    if (pool) await pool.end();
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
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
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

  const ORDER_A = '33333333-3333-4333-8333-333333330001';
  const ORDER_B = '33333333-3333-4333-8333-333333330002';
  const ORDER_C = '33333333-3333-4333-8333-333333330003';
  const HOUSE_A_ID = '11111111-1111-4111-8111-111111111042';

  async function runPartnerAContributionFlow() {
    await withTx(async (c) => {
      await applyLifecycleEvent(c, { orderId: ORDER_A, eventType: 'STOP_ACTIVATED' });
      await updatePartnerSessionState(c, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.972058,
        lng: 77.642774,
        bearingDeg: 88.5,
      });

      await contributeSharedMemory(c, {
        partnerId: 'partner-a',
        orderId: ORDER_A,
        sourceType: 'SIMULATED_STRUCTURED_FIXTURE',
        rawTranscript: 'This is Ganesh Medical. Turn right after this shop.',
        language: 'en',
        idempotencyKey: 'partner-a-ganesh-1',
        captureSnapshot: {
          capturedAt: new Date().toISOString(),
          lat: 12.972058,
          lng: 77.642774,
          accuracyM: 6,
          bearingDeg: 88.5,
          segmentId: 'SEG_9TH_MAIN_E',
          routeProgressM: 168,
        },
        landmark: {
          canonicalName: 'Ganesh Medical',
          category: 'MEDICAL',
          spatialBinding: 'PROXIMAL',
          anchorLat: 12.972058,
          anchorLng: 77.642774,
        },
        routeInstructions: [
          {
            incomingSegmentId: 'SEG_9TH_MAIN_E',
            outgoingSegmentId: null,
            traversalDirection: 'forward',
            actionType: 'LANDMARK_PASS',
            relativeSide: 'LEFT',
            maneuverLat: 12.972058,
            maneuverLng: 77.642774,
            announcementLat: 12.972047,
            announcementLng: 77.642349,
            triggerOffsetM: 35,
            note: 'Pass Ganesh Medical on 9th Main Rd',
          },
          {
            incomingSegmentId: 'SEG_9TH_MAIN_E',
            outgoingSegmentId: 'SEG_4TH_CROSS_S',
            traversalDirection: 'forward',
            actionType: 'TURN_RIGHT',
            relativeSide: 'RIGHT',
            maneuverLat: 12.97207,
            maneuverLng: 77.643222,
            announcementLat: 12.972058,
            announcementLng: 77.642774,
            triggerOffsetM: 48,
            note: 'Turn right onto 4th Cross Road after Ganesh Medical',
          },
        ],
      });

      await updatePartnerSessionState(c, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.971664,
        lng: 77.64402,
        bearingDeg: 88.6,
      });

      await contributeSharedMemory(c, {
        partnerId: 'partner-a',
        orderId: ORDER_A,
        sourceType: 'SIMULATED_STRUCTURED_FIXTURE',
        rawTranscript: 'White house with a blue gate.',
        language: 'en',
        idempotencyKey: 'partner-a-house-a-entrance',
        captureSnapshot: {
          capturedAt: new Date().toISOString(),
          lat: 12.971664,
          lng: 77.64402,
          accuracyM: 5,
          bearingDeg: 88.6,
          segmentId: 'SEG_10TH_MAIN',
          routeProgressM: 335,
        },
        destinationObservations: [
          {
            observationScope: 'ENTRANCE',
            entranceLat: 12.971664,
            entranceLng: 77.64402,
            houseColour: 'white',
            gateColour: 'blue',
            side: 'LEFT',
            accessNote: 'White house with a blue gate on 10th Main Road',
          },
        ],
      });

      await applyLifecycleEvent(c, { orderId: ORDER_A, eventType: 'DESTINATION_ARRIVED' });
      await applyLifecycleEvent(c, { orderId: ORDER_A, eventType: 'DELIVERY_COMPLETED' });
    });
  }

  it('Checks 1, 5, 8, 9, 10: Sequential Scenario A -> B -> C + entrance isolation + exclusions + reversed segment math', async () => {
    // Baseline check: Partner A starts with ZERO contributed landmarks/observations
    const initialMem = await withTx((c) =>
      c.query(`SELECT (SELECT COUNT(*)::int FROM landmarks) AS lm, (SELECT COUNT(*)::int FROM destination_observations) AS do`)
    );
    expect(initialMem.rows[0].lm).toBe(0);
    expect(initialMem.rows[0].do).toBe(0);

    // Delivery 1 (Partner A contributes Ganesh Medical + Turn Right + White/Blue gate)
    await runPartnerAContributionFlow();

    // Check 8: Multi-observation persistence & distinct points
    const persisted = await withTx(async (c) => {
      const lm = await c.query(`SELECT canonical_name, ST_Y(landmark_anchor::geometry) AS lat, ST_X(landmark_anchor::geometry) AS lng FROM landmarks`);
      const ri = await c.query(`SELECT action_type, incoming_segment_id, outgoing_segment_id, trigger_offset_m, ST_Y(maneuver_point::geometry) AS mlat, ST_Y(announcement_point::geometry) AS alat FROM route_instructions ORDER BY outgoing_segment_id NULLS FIRST`);
      return { lm: lm.rows, ri: ri.rows };
    });
    expect(persisted.lm).toHaveLength(1);
    expect(persisted.lm[0].canonical_name).toBe('Ganesh Medical');
    expect(persisted.ri).toHaveLength(2);
    expect(persisted.ri[0].action_type).toBe('LANDMARK_PASS');
    expect(persisted.ri[0].outgoing_segment_id).toBeNull();
    expect(persisted.ri[1].action_type).toBe('TURN_RIGHT');
    expect(persisted.ri[1].outgoing_segment_id).toBe('SEG_4TH_CROSS_S');
    // Distinct landmark_anchor, maneuver_point, announcement_point
    expect(persisted.ri[1].mlat).not.toBe(persisted.ri[1].alat);

    // Delivery 2 (Partner B: typo "42 Lotus Residenzy" + 29m displaced pin -> AUTO_MATCH + preloaded memory at STOP_ACTIVATED)
    const orderB = await withTx((c) =>
      applyLifecycleEvent(c, { orderId: ORDER_B, eventType: 'STOP_ACTIVATED' })
    );
    expect(orderB.resolutionBand).toBe('AUTO_MATCH');
    expect(orderB.resolvedAddressId).toBe(HOUSE_A_ID);
    expect(orderB.preloadedMemory).not.toBeNull();
    expect(orderB.preloadedMemory!.routeCues.length).toBe(2);
    expect(orderB.preloadedMemory!.destinationCues.length).toBe(1);
    expect(orderB.preloadedMemory!.buildingEntrance?.description).toContain('White house with a blue gate');

    // Check 5: Displaced customer pin persisted separately and NEVER overwrote verified entrance
    const pinCheck = await withTx(async (c) => {
      const addr = await c.query<{ elat: number; elng: number }>(
        `SELECT ST_Y(building_entrance_geog::geometry) AS elat, ST_X(building_entrance_geog::geometry) AS elng FROM physical_addresses WHERE id = $1`,
        [HOUSE_A_ID]
      );
      const pins = await c.query<{ plat: number; plng: number; disp: number }>(
        `SELECT ST_Y(pin_geog::geometry) AS plat, ST_X(pin_geog::geometry) AS plng, displacement_from_entrance_m AS disp FROM customer_map_pins WHERE physical_address_id = $1 AND external_order_ref = 'DEMO-ORD-002'`,
        [HOUSE_A_ID]
      );
      return { addr: addr.rows[0], pin: pins.rows[0] };
    });
    expect(pinCheck.addr.elat).toBeCloseTo(12.971664, 5);
    expect(pinCheck.addr.elng).toBeCloseTo(77.64402, 5);
    expect(pinCheck.pin.plat).toBeCloseTo(12.97141, 5);
    expect(pinCheck.pin.disp).toBeGreaterThan(25);

    // Final approach timing check (prior to DESTINATION_ARRIVED)
    const finalApproachMem = await withTx((c) =>
      retrieveContextMemories(c, {
        orderId: ORDER_B,
        currentProgressM: orderB.route!.totalLengthM - 30,
      })
    );
    expect(finalApproachMem.inFinalApproach).toBe(true);
    expect(finalApproachMem.destinationCues).toHaveLength(1);

    // Delivery 3 (Partner C -> House B sharing 9th Main approach, turning North onto 4th Cross)
    const orderC = await withTx((c) =>
      applyLifecycleEvent(c, { orderId: ORDER_C, eventType: 'STOP_ACTIVATED' })
    );
    expect(orderC.route!.steps.map((s) => s.segmentId)).toEqual([
      'SEG_9TH_MAIN_W',
      'SEG_9TH_MAIN_E',
      'SEG_4TH_CROSS_N',
      'SEG_8TH_MAIN',
    ]);
    // Check 9 & 10: Partner C gets reusable Ganesh Medical LANDMARK_PASS, NOT Partner A's TURN_RIGHT or House A entrance!
    expect(orderC.preloadedMemory!.routeCues).toHaveLength(1);
    expect(orderC.preloadedMemory!.routeCues[0].landmarkName).toBe('Ganesh Medical');
    expect(orderC.preloadedMemory!.routeCues[0].actionType).toBe('LANDMARK_PASS');
    expect(orderC.preloadedMemory!.destinationCues).toHaveLength(0);

    // Check 10b: Opposite-direction route (House A back to Pickup Hub) traverses reversed segments monotonically & excludes Eastbound cues
    const reverseRoute = await withTx((c) =>
      new DemoRoadNetworkRoutingProvider().computeRoute(
        c,
        { lat: 12.971676, lng: 77.644518 }, // NODE_10TH_FAR
        { lat: 12.972019, lng: 77.641239 }  // NODE_100FT_9TH
      )
    );
    expect(reverseRoute.steps.every((s) => s.traversalDirection === 'reversed')).toBe(true);
    const projMid = projectPointOntoRoute(reverseRoute, { lat: 12.972058, lng: 77.642774 });
    const projNearEnd = projectPointOntoRoute(reverseRoute, { lat: 12.972034, lng: 77.641835 });
    expect(projNearEnd.progressM).toBeGreaterThan(projMid.progressM);

    const reverseRetrieval = await withTx((c) =>
      retrieveContextMemories(c, { orderId: ORDER_C, route: reverseRoute, currentProgressM: 0 })
    );
    expect(reverseRetrieval.routeCues).toHaveLength(0);

    // Check 10c: Unconnected parallel lane (SEG_11TH_MAIN / SEG_3RD_CROSS) instruction never retrieves on House A/C routes
    await withTx(async (c) => {
      await c.query(
        `INSERT INTO route_instructions (
           contributor_partner_id, incoming_segment_id, travel_bearing_deg,
           proximal_binding, action_type, maneuver_point, semantic_payload, reliability_state
         )
         VALUES
           ('partner-a', 'SEG_11TH_MAIN', 88.5, 'PROXIMAL', 'WATCH_HAZARD', ST_SetSRID(ST_MakePoint(77.6438, 12.97087), 4326)::geography, '{}'::jsonb, 'UNVERIFIED'),
           ('partner-a', 'SEG_3RD_CROSS', 358.0, 'PROXIMAL', 'WATCH_HAZARD', ST_SetSRID(ST_MakePoint(77.64277, 12.97205), 4326)::geography, '{}'::jsonb, 'UNVERIFIED')`
      );
    });
    const recheckC = await withTx((c) =>
      retrieveContextMemories(c, { orderId: ORDER_C, currentProgressM: 0 })
    );
    expect(recheckC.routeCues).toHaveLength(1);
  });

  it('Checks 2, 3, 4: Hard structural gates (12/4 vs 12/5, 12-A vs 12-B, 42 vs 44), ambiguity lock, and unit isolation', async () => {
    await withTx(async (c) => {
      // Seed 12/4 and 12-A at close coordinates
      await createPhysicalAddressForOrder(c, {
        parsed: normalizeAddress('No. 12/4, Palm Grove, 10th Main Road, Indiranagar 560038'),
        platformName: 'test-p',
        externalOrderRef: 'REF-12-4',
        pinLat: 12.97165,
        pinLng: 77.6435,
      });
      await createPhysicalAddressForOrder(c, {
        parsed: normalizeAddress('No. 12-A, Rose Villa, 8th Main Road, Indiranagar 560038'),
        platformName: 'test-p',
        externalOrderRef: 'REF-12-A',
        pinLat: 12.97261,
        pinLng: 77.6437,
      });

      // Conflicting 44 vs 42 (only ~19m apart)
      const res44 = await resolveAddress(c, {
        rawAddressText: 'No. 44, Lotus Residency, 10th Main Road, Indiranagar 560038',
        pinLat: 12.971668,
        pinLng: 77.6442,
      });
      expect(res44.resolvedAddressId).not.toBe(HOUSE_A_ID);

      // Conflicting 12/5 vs 12/4 at IDENTICAL GPS coordinates
      const res125 = await resolveAddress(c, {
        rawAddressText: 'No. 12/5, Palm Grove, 10th Main Road, Indiranagar 560038',
        pinLat: 12.97165,
        pinLng: 77.6435,
      });
      expect(res125.band).toBe('NEW_ADDRESS');
      expect(res125.rejectedCandidates.some((r) => r.reason === 'HOUSE_NUMBER_CONFLICT')).toBe(true);

      // Conflicting 12-B vs 12-A at IDENTICAL GPS coordinates
      const res12b = await resolveAddress(c, {
        rawAddressText: '12-B, Rose Villa, 8th Main Road, Indiranagar 560038',
        pinLat: 12.97261,
        pinLng: 77.6437,
      });
      expect(res12b.band).toBe('NEW_ADDRESS');
      expect(res12b.rejectedCandidates.some((r) => r.reason === 'HOUSE_NUMBER_CONFLICT')).toBe(true);

      // Missing house number -> never AUTO_MATCH, blocks memory exposure
      const missingHouse = await resolveAddress(c, {
        rawAddressText: 'Lotus Residency, 10th Main Road, Indiranagar 560038',
        pinLat: 12.971664,
        pinLng: 77.64402,
      });
      expect(missingHouse.band).not.toBe('AUTO_MATCH');
      expect(missingHouse.memoryExposureBlocked).toBe(true);

      // Competing close candidates (Lotus Residency 42 vs 44 without house number -> margin < 0.12 -> NEEDS_CONFIRMATION)
      expect(missingHouse.candidates.length).toBeGreaterThanOrEqual(2);
      expect(missingHouse.band).toBe('NEEDS_CONFIRMATION');
      expect(missingHouse.reasons).toContain('INSUFFICIENT_CANDIDATE_MARGIN');
    });

    // Check 4: Shared building entrance vs isolated unit info (Flat 201 vs Flat 202)
    await runPartnerAContributionFlow();

    const { order201, order202 } = await withTx(async (c) => {
      const o201 = await assignExternalOrder(c, {
        platformName: 'demo-platform-x',
        externalOrderId: 'UNIT-201',
        partnerId: 'partner-b',
        pickupName: 'Hub',
        pickupLat: 12.972019,
        pickupLng: 77.641239,
        rawAddressText: 'No. 42, Lotus Residency, 10th Main Road, Indiranagar 560038',
        rawUnitText: 'Flat 201',
        pinLat: 12.971664,
        pinLng: 77.64402,
      });
      await applyLifecycleEvent(c, { orderId: o201.id, eventType: 'STOP_ACTIVATED' });
      await updatePartnerSessionState(c, {
        partnerId: 'partner-b',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.971664,
        lng: 77.64402,
      });
      await contributeSharedMemory(c, {
        partnerId: 'partner-b',
        orderId: o201.id,
        sourceType: 'SIMULATED_STRUCTURED_FIXTURE',
        rawTranscript: 'Ring buzzer 201 on second floor left wing.',
        language: 'en',
        captureSnapshot: {
          capturedAt: new Date().toISOString(),
          lat: 12.971664,
          lng: 77.64402,
          accuracyM: 5,
          bearingDeg: 88,
        },
        destinationObservations: [
          {
            observationScope: 'UNIT',
            floorHint: '2nd floor',
            accessNote: 'Ring buzzer 201 left wing',
          },
        ],
      });
      await applyLifecycleEvent(c, { orderId: o201.id, eventType: 'DESTINATION_ARRIVED' });
      await applyLifecycleEvent(c, { orderId: o201.id, eventType: 'DELIVERY_COMPLETED' });

      const o202 = await assignExternalOrder(c, {
        platformName: 'demo-platform-x',
        externalOrderId: 'UNIT-202',
        partnerId: 'partner-c',
        pickupName: 'Hub',
        pickupLat: 12.972019,
        pickupLng: 77.641239,
        rawAddressText: 'No. 42, Lotus Residency, 10th Main Road, Indiranagar 560038',
        rawUnitText: 'Flat 202',
        pinLat: 12.971664,
        pinLng: 77.64402,
      });
      const act202 = await applyLifecycleEvent(c, { orderId: o202.id, eventType: 'STOP_ACTIVATED' });
      return { order201: o201, order202: act202 };
    });

    expect(order201.resolvedAddressId).toBe(HOUSE_A_ID);
    expect(order202.resolvedAddressId).toBe(HOUSE_A_ID);
    expect(order201.resolvedUnitId).not.toBe(order202.resolvedUnitId);
    // Flat 202 receives shared ENTRANCE cue but ZERO Flat 201 UNIT cues!
    expect(order202.preloadedMemory!.destinationCues.map((d) => d.observationScope)).toEqual(['ENTRANCE']);
  });

  it('Checks 6 & 7: Single-active-stop DB/transaction invariant & invalid lifecycle transitions', async () => {
    await withTx(async (c) => {
      await applyLifecycleEvent(c, { orderId: ORDER_A, eventType: 'STOP_ACTIVATED' });

      // Assigning another order must NOT disrupt active ORDER_A
      const extraOrder = await assignExternalOrder(c, {
        platformName: 'demo-platform-q',
        externalOrderId: 'QUEUE-002',
        partnerId: 'partner-a',
        pickupName: 'Hub',
        pickupLat: 12.972019,
        pickupLng: 77.641239,
        rawAddressText: 'No. 18, Banyan Courtyard, 8th Main Road, Indiranagar 560038',
        pinLat: 12.972628,
        pinLng: 77.64425,
      });
      expect(extraOrder.status).toBe('ASSIGNED');

      // Attempting STOP_ACTIVATED on second order must fail 409
      await expect(
        applyLifecycleEvent(c, { orderId: extraOrder.id, eventType: 'STOP_ACTIVATED' })
      ).rejects.toThrow(LifecycleTransitionError);

      // Invalid transition: DELIVERY_COMPLETED directly from ASSIGNED
      await expect(
        applyLifecycleEvent(c, { orderId: extraOrder.id, eventType: 'DELIVERY_COMPLETED' })
      ).rejects.toThrow(LifecycleTransitionError);

      // DESTINATION_ARRIVED never auto-completes
      const arrived = await applyLifecycleEvent(c, {
        orderId: ORDER_A,
        eventType: 'DESTINATION_ARRIVED',
      });
      expect(arrived.status).toBe('DESTINATION_ARRIVED');
    });

    // Direct DB partial unique index check
    await expect(
      withTx((c) =>
        c.query(
          `INSERT INTO delivery_orders (
             platform_name, external_order_id, partner_id, status,
             pickup_name, pickup_geog, raw_address_text, customer_pin_geog
           )
           VALUES (
             'raw-db-test', 'RAW-CONFLICT', 'partner-a', 'STOP_ACTIVATED',
             'Hub', ST_SetSRID(ST_MakePoint(77.641239, 12.972019), 4326)::geography,
             'No. 18, Banyan Courtyard', ST_SetSRID(ST_MakePoint(77.64425, 12.972628), 4326)::geography
           )`
        )
      )
    ).rejects.toThrow(/uq_one_active_stop_per_partner/);

    // True concurrent STOP_ACTIVATED race test on partner-b (1 succeeds, 1 fails 409/23505)
    const { cOrd1, cOrd2 } = await withTx(async (c) => {
      const o1 = await assignExternalOrder(c, {
        platformName: 'race-p',
        externalOrderId: 'RACE-1',
        partnerId: 'partner-b',
        pickupName: 'Hub',
        pickupLat: 12.972019,
        pickupLng: 77.641239,
        rawAddressText: 'No. 42, Lotus Residency, 10th Main Road, Indiranagar 560038',
        pinLat: 12.971664,
        pinLng: 77.64402,
      });
      const o2 = await assignExternalOrder(c, {
        platformName: 'race-p',
        externalOrderId: 'RACE-2',
        partnerId: 'partner-b',
        pickupName: 'Hub',
        pickupLat: 12.972019,
        pickupLng: 77.641239,
        rawAddressText: 'No. 18, Banyan Courtyard, 8th Main Road, Indiranagar 560038',
        pinLat: 12.972628,
        pinLng: 77.64425,
      });
      return { cOrd1: o1, cOrd2: o2 };
    });

    const raceResults = await Promise.allSettled([
      withTx((c) => applyLifecycleEvent(c, { orderId: cOrd1.id, eventType: 'STOP_ACTIVATED' })),
      withTx((c) => applyLifecycleEvent(c, { orderId: cOrd2.id, eventType: 'STOP_ACTIVATED' })),
    ]);
    const fulfilled = raceResults.filter((r) => r.status === 'fulfilled');
    const rejected = raceResults.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });

  it('Checks 8b, 11, 12: Safety/geo validation rejections, REMOTE_UNBOUND exclusion, and conflict provenance', async () => {
    await withTx(async (c) => {
      await applyLifecycleEvent(c, { orderId: ORDER_A, eventType: 'STOP_ACTIVATED' });

      // Non-parked safety rejection
      await updatePartnerSessionState(c, {
        partnerId: 'partner-a',
        safetyState: 'STOPPED_IN_TRAFFIC',
        speedKmh: 0,
        lat: 12.972058,
        lng: 77.642774,
      });

      await expect(
        contributeSharedMemory(c, {
          partnerId: 'partner-a',
          orderId: ORDER_A,
          sourceType: 'SIMULATED_STRUCTURED_FIXTURE',
          rawTranscript: 'This is Ganesh Medical',
          language: 'en',
          captureSnapshot: {
            capturedAt: new Date().toISOString(),
            lat: 12.972058,
            lng: 77.642774,
            accuracyM: 6,
            bearingDeg: 88.5,
          },
          landmark: {
            canonicalName: 'Ganesh Medical',
            category: 'MEDICAL',
            spatialBinding: 'PROXIMAL',
          },
        })
      ).rejects.toThrow(ContributionRejectedError);

      // Now mark SAFELY_PARKED and test invalid turn direction (TURN_RIGHT on LEFT turn SEG_9TH_MAIN_E -> SEG_4TH_CROSS_N)
      await updatePartnerSessionState(c, {
        partnerId: 'partner-a',
        safetyState: 'SAFELY_PARKED',
        speedKmh: 0,
        lat: 12.972058,
        lng: 77.642774,
      });

      await expect(
        contributeSharedMemory(c, {
          partnerId: 'partner-a',
          orderId: ORDER_A,
          sourceType: 'SIMULATED_STRUCTURED_FIXTURE',
          rawTranscript: 'Bad turn test',
          language: 'en',
          captureSnapshot: {
            capturedAt: new Date().toISOString(),
            lat: 12.972058,
            lng: 77.642774,
            accuracyM: 6,
            bearingDeg: 88.5,
          },
          routeInstructions: [
            {
              incomingSegmentId: 'SEG_9TH_MAIN_E',
              outgoingSegmentId: 'SEG_4TH_CROSS_N',
              actionType: 'TURN_RIGHT', // actually left turn!
              maneuverLat: 12.97207,
              maneuverLng: 77.643222,
              announcementLat: 12.972058,
              announcementLng: 77.642774,
              triggerOffsetM: 45,
            },
          ],
        })
      ).rejects.toThrow(/TURN_RIGHT disagrees/);

      // Disconnected segments rejected
      await expect(
        contributeSharedMemory(c, {
          partnerId: 'partner-a',
          orderId: ORDER_A,
          sourceType: 'SIMULATED_STRUCTURED_FIXTURE',
          rawTranscript: 'Disconnected turn test',
          language: 'en',
          captureSnapshot: {
            capturedAt: new Date().toISOString(),
            lat: 12.972058,
            lng: 77.642774,
            accuracyM: 6,
            bearingDeg: 88.5,
          },
          routeInstructions: [
            {
              incomingSegmentId: 'SEG_9TH_MAIN_E',
              outgoingSegmentId: 'SEG_10TH_MAIN',
              actionType: 'TURN_RIGHT',
              maneuverLat: 12.97207,
              maneuverLng: 77.643222,
            },
          ],
        })
      ).rejects.toThrow(/not connected/);

      // Announcement point AFTER maneuver rejected
      await expect(
        contributeSharedMemory(c, {
          partnerId: 'partner-a',
          orderId: ORDER_A,
          sourceType: 'SIMULATED_STRUCTURED_FIXTURE',
          rawTranscript: 'Late announcement test',
          language: 'en',
          captureSnapshot: {
            capturedAt: new Date().toISOString(),
            lat: 12.972058,
            lng: 77.642774,
            accuracyM: 6,
            bearingDeg: 88.5,
          },
          routeInstructions: [
            {
              incomingSegmentId: 'SEG_9TH_MAIN_E',
              outgoingSegmentId: 'SEG_4TH_CROSS_S',
              actionType: 'TURN_RIGHT',
              maneuverLat: 12.97207,
              maneuverLng: 77.643222,
              announcementLat: 12.97207,
              announcementLng: 77.643222, // right at junction, does not precede maneuver
              triggerOffsetM: 45,
            },
          ],
        })
      ).rejects.toThrow(/must precede maneuver/);

      // Check 11: REMOTE_UNBOUND landmark persisted with NULL anchor and excluded from live retrieval
      const remoteRes = await contributeSharedMemory(c, {
        partnerId: 'partner-a',
        orderId: ORDER_A,
        sourceType: 'SIMULATED_STRUCTURED_FIXTURE',
        rawTranscript: 'Ganesh Medical is two streets ahead.',
        language: 'en',
        idempotencyKey: 'remote-1',
        captureSnapshot: {
          capturedAt: new Date().toISOString(),
          lat: 12.972058,
          lng: 77.642774,
          accuracyM: 6,
          bearingDeg: 88.5,
        },
        landmark: {
          canonicalName: 'Remote Pharmacy',
          category: 'MEDICAL',
          spatialBinding: 'REMOTE_UNBOUND',
          remoteOffsetHint: 'two streets ahead',
        },
        routeInstructions: [
          {
            incomingSegmentId: 'SEG_9TH_MAIN_E',
            actionType: 'LANDMARK_NOTE',
            note: 'Remote landmark ahead',
          },
        ],
      });

      // Idempotent duplicate request returns deduplicated=true without adding rows
      const dupRes = await contributeSharedMemory(c, {
        partnerId: 'partner-a',
        orderId: ORDER_A,
        sourceType: 'SIMULATED_STRUCTURED_FIXTURE',
        rawTranscript: 'Ganesh Medical is two streets ahead.',
        language: 'en',
        idempotencyKey: 'remote-1',
        captureSnapshot: {
          capturedAt: new Date().toISOString(),
          lat: 12.972058,
          lng: 77.642774,
          accuracyM: 6,
          bearingDeg: 88.5,
        },
      });
      expect(dupRes.deduplicated).toBe(true);
      expect(dupRes.contributionId).toBe(remoteRes.contributionId);

      const lmRow = await c.query<{ anchor: unknown; status: string }>(
        `SELECT landmark_anchor AS anchor, status FROM landmarks WHERE id = $1`,
        [remoteRes.landmarkId]
      );
      expect(lmRow.rows[0].anchor).toBeNull();
      expect(lmRow.rows[0].status).toBe('UNRESOLVED_LOCATION');

      const retrieval = await retrieveContextMemories(c, { orderId: ORDER_A, currentProgressM: 0 });
      expect(retrieval.routeCues).toHaveLength(0);
    });

    // Check 12: Reset clean before testing conflict provenance on Partner A -> Partner B flow
    await withTx((c) => resetAndReseedDemoDatabase(c));
    await runPartnerAContributionFlow();
    const orderB = await withTx((c) =>
      applyLifecycleEvent(c, { orderId: ORDER_B, eventType: 'STOP_ACTIVATED' })
    );
    const origObsId = orderB.preloadedMemory!.destinationCues[0].observationId;

    const valRes = await withTx((c) =>
      validateMemoryObservation(c, {
        targetType: 'DESTINATION_OBSERVATION',
        targetId: origObsId,
        validatorPartnerId: 'partner-b',
        verdict: 'CONFLICT',
        competingNote: 'Gate repainted grey, blue gate removed',
      })
    );
    expect(valRes.newState).toBe('CONFLICTING');
    expect(valRes.competingObservationId).not.toBeNull();

    const afterConflict = await withTx((c) =>
      retrieveContextMemories(c, { orderId: ORDER_B, currentProgressM: 0 })
    );
    expect(afterConflict.destinationCues.length).toBe(2);
    expect(afterConflict.destinationCues.every((d) => d.conflictWarning === true)).toBe(true);
    expect(afterConflict.destinationCues.every((d) => d.eligibleForDefinitiveGuidance === false)).toBe(true);
  });
});
