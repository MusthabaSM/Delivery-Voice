import type { PoolClient } from 'pg';
import {
  angularDeltaDeg,
  haversineDistanceM,
  signedTurnAngleDeg,
  type TraversalDirection,
} from '@/lib/geo/routing/provider';
import { computeAllowedStationaryDriftM } from '@/lib/voice/capture-session';

export class ContributionRejectedError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface CaptureSnapshotInput {
  capturedAt: string;
  lat: number;
  lng: number;
  accuracyM: number;
  bearingDeg: number;
  segmentId?: string | null;
  routeProgressM?: number | null;
}

export interface StructuredLandmarkInput {
  canonicalName: string;
  category: 'MEDICAL' | 'SHOP' | 'TEMPLE' | 'JUNCTION' | 'GATE' | 'HAZARD' | 'OTHER';
  spatialBinding: 'PROXIMAL' | 'REMOTE_UNBOUND';
  remoteOffsetHint?: string | null;
  anchorLat?: number | null;
  anchorLng?: number | null;
}

export interface StructuredRouteInstructionInput {
  incomingSegmentId: string;
  outgoingSegmentId?: string | null;
  traversalDirection?: TraversalDirection;
  actionType: 'LANDMARK_PASS' | 'TURN_LEFT' | 'TURN_RIGHT' | 'GO_STRAIGHT' | 'WATCH_HAZARD' | 'LANDMARK_NOTE';
  relativeSide?: 'LEFT' | 'RIGHT' | 'OPPOSITE' | 'CENTER' | null;
  travelBearingDeg?: number;
  maneuverLat?: number;
  maneuverLng?: number;
  announcementLat?: number;
  announcementLng?: number;
  triggerOffsetM?: number;
  note?: string | null;
}

export interface StructuredDestinationObservationInput {
  observationScope: 'ENTRANCE' | 'UNIT' | 'ACCESS_CONSTRAINT';
  entranceLat?: number;
  entranceLng?: number;
  houseColour?: string | null;
  gateColour?: string | null;
  side?: 'LEFT' | 'RIGHT' | 'OPPOSITE' | 'CENTER' | null;
  floorHint?: string | null;
  accessNote: string;
}

export interface ContributeMemoryInput {
  partnerId: string;
  orderId: string;
  sourceType: 'SIMULATED_STRUCTURED_FIXTURE' | 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API';
  rawTranscript: string;
  language: 'en' | 'ta' | 'hi' | 'tanglish' | 'hinglish';
  captureSnapshot: CaptureSnapshotInput;
  idempotencyKey?: string | null;
  landmark?: StructuredLandmarkInput | null;
  routeInstructions?: StructuredRouteInstructionInput[];
  destinationObservations?: StructuredDestinationObservationInput[];
}

interface SessionRow {
  partner_id: string;
  active_order_id: string | null;
  safety_state: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
  current_accuracy_m: number;
  lng: number | null;
  lat: number | null;
}

interface OrderRow {
  id: string;
  partner_id: string;
  status: string;
  resolved_address_id: string | null;
  resolved_unit_id: string | null;
  resolution_band: string | null;
  updated_at: Date;
}

interface SegmentCheckRow {
  id: string;
  from_node_id: string;
  to_node_id: string;
  is_oneway: boolean;
  forward_bearing_deg: number;
  reverse_bearing_deg: number;
  length_m: number;
  dist_to_capture_m: number;
  from_lng: number;
  from_lat: number;
  to_lng: number;
  to_lat: number;
}

const MAX_CAPTURE_AGE_SECONDS = 120;
const MAX_FUTURE_SKEW_SECONDS = 5;
const MAX_JUNCTION_RADIUS_M = 35;
const MAX_CAPTURE_TO_SEGMENT_M = 120;

export async function contributeSharedMemory(
  client: PoolClient,
  input: ContributeMemoryInput
): Promise<{
  deduplicated: boolean;
  contributionId: string;
  landmarkId: string | null;
  instructionIds: string[];
  destinationObservationIds: string[];
}> {
  // 0. Check idempotency key first before creating duplicate records
  if (input.idempotencyKey) {
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM voice_contributions
       WHERE contributor_partner_id = $1 AND idempotency_key = $2`,
      [input.partnerId, input.idempotencyKey]
    );
    if (existing.rowCount && existing.rows[0]) {
      const cId = existing.rows[0].id;
      const lm = await client.query<{ id: string }>(
        `SELECT id FROM landmarks WHERE source_contribution_id = $1`,
        [cId]
      );
      const ri = await client.query<{ id: string }>(
        `SELECT id FROM route_instructions WHERE voice_contribution_id = $1`,
        [cId]
      );
      const doRes = await client.query<{ id: string }>(
        `SELECT id FROM destination_observations WHERE voice_contribution_id = $1`,
        [cId]
      );
      return {
        deduplicated: true,
        contributionId: cId,
        landmarkId: lm.rows[0]?.id ?? null,
        instructionIds: ri.rows.map((r) => r.id),
        destinationObservationIds: doRes.rows.map((r) => r.id),
      };
    }
  }

  // 1. Re-verify server-maintained safety state & active delivery session (never trust client alone)
  const sessRes = await client.query<SessionRow>(
    `SELECT
       partner_id,
       active_order_id,
       safety_state,
       current_accuracy_m,
       ST_X(current_geog::geometry) AS lng,
       ST_Y(current_geog::geometry) AS lat
     FROM partner_sessions
     WHERE partner_id = $1
     FOR UPDATE`,
    [input.partnerId]
  );

  if (sessRes.rowCount === 0) {
    throw new ContributionRejectedError(`Partner session for "${input.partnerId}" not found.`, 404);
  }
  const session = sessRes.rows[0];
  if (session.safety_state !== 'SAFELY_PARKED') {
    throw new ContributionRejectedError(
      `Voice contribution rejected: server session safety state is ${session.safety_state} (must be SAFELY_PARKED).`,
      403
    );
  }

  const orderRes = await client.query<OrderRow>(
    `SELECT id, partner_id, status, resolved_address_id, resolved_unit_id, resolution_band, updated_at
     FROM delivery_orders
     WHERE id = $1
     FOR UPDATE`,
    [input.orderId]
  );

  if (orderRes.rowCount === 0) {
    throw new ContributionRejectedError(`Order "${input.orderId}" not found.`, 404);
  }
  const order = orderRes.rows[0];

  if (order.partner_id !== input.partnerId) {
    throw new ContributionRejectedError('Order does not belong to this partner.', 403);
  }
  if (!['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(order.status)) {
    throw new ContributionRejectedError(
      `Order is in status ${order.status}; active stop (STOP_ACTIVATED or DESTINATION_ARRIVED) required.`,
      409
    );
  }
  if (session.active_order_id !== order.id) {
    throw new ContributionRejectedError(
      'Order is not the active delivery stop in server session.',
      409
    );
  }

  // 2. Capture timestamp & coordinate consistency validation
  const capturedAtMs = Date.parse(input.captureSnapshot.capturedAt);
  if (!Number.isFinite(capturedAtMs)) {
    throw new ContributionRejectedError('Invalid captureSnapshot.capturedAt timestamp.', 422);
  }
  const nowMs = Date.now();
  if (capturedAtMs - nowMs > MAX_FUTURE_SKEW_SECONDS * 1000) {
    throw new ContributionRejectedError('captureSnapshot.capturedAt cannot be in the future.', 422);
  }
  if (nowMs - capturedAtMs > MAX_CAPTURE_AGE_SECONDS * 1000) {
    throw new ContributionRejectedError(
      `captureSnapshot is stale (older than ${MAX_CAPTURE_AGE_SECONDS}s).`,
      409
    );
  }
  if (input.captureSnapshot.accuracyM > 100 || input.captureSnapshot.accuracyM <= 0) {
    throw new ContributionRejectedError('Invalid or excessively coarse GPS accuracy.', 422);
  }

  if (session.lat !== null && session.lng !== null) {
    const driftM = haversineDistanceM(
      { lat: session.lat, lng: session.lng },
      { lat: input.captureSnapshot.lat, lng: input.captureSnapshot.lng }
    );
    const allowedDriftM = computeAllowedStationaryDriftM(
      input.captureSnapshot.accuracyM,
      session.current_accuracy_m ?? input.captureSnapshot.accuracyM
    );
    if (driftM > allowedDriftM) {
      throw new ContributionRejectedError(
        `Capture coordinates drift ${driftM.toFixed(1)}m from server-tracked partner position (accuracy-bounded limit ${allowedDriftM}m).`,
        409
      );
    }
  }

  // 3. Geographical instruction validation BEFORE inserting any rows
  const routeInstructions = input.routeInstructions ?? [];
  const validatedInstructions: Array<{
    input: StructuredRouteInstructionInput;
    direction: TraversalDirection;
    bearingDeg: number;
    maneuverLat: number;
    maneuverLng: number;
    announcementLat: number | null;
    announcementLng: number | null;
    triggerOffsetM: number;
    proximalBinding: 'PROXIMAL' | 'REMOTE_UNBOUND';
  }> = [];

  const isRemoteUnbound = input.landmark?.spatialBinding === 'REMOTE_UNBOUND';

  for (const instr of routeInstructions) {
    const inSegRes = await client.query<SegmentCheckRow>(
      `SELECT
         rs.id, rs.from_node_id, rs.to_node_id, rs.is_oneway,
         rs.forward_bearing_deg, rs.reverse_bearing_deg, rs.length_m,
         ST_Distance(rs.geom, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography) AS dist_to_capture_m,
         ST_X(nf.location::geometry) AS from_lng, ST_Y(nf.location::geometry) AS from_lat,
         ST_X(nt.location::geometry) AS to_lng, ST_Y(nt.location::geometry) AS to_lat
       FROM road_segments rs
       JOIN road_nodes nf ON nf.id = rs.from_node_id
       JOIN road_nodes nt ON nt.id = rs.to_node_id
       WHERE rs.id = $1`,
      [instr.incomingSegmentId, input.captureSnapshot.lng, input.captureSnapshot.lat]
    );

    if (inSegRes.rowCount === 0) {
      throw new ContributionRejectedError(
        `Unknown incoming segment "${instr.incomingSegmentId}".`,
        422
      );
    }
    const inSeg = inSegRes.rows[0];
    if (!isRemoteUnbound && inSeg.dist_to_capture_m > MAX_CAPTURE_TO_SEGMENT_M) {
      throw new ContributionRejectedError(
        `Capture position is ${inSeg.dist_to_capture_m.toFixed(1)}m away from incoming segment ${instr.incomingSegmentId}.`,
        422
      );
    }

    const direction: TraversalDirection = instr.traversalDirection ?? 'forward';
    if (direction === 'reversed' && inSeg.is_oneway) {
      throw new ContributionRejectedError(
        `Segment ${inSeg.id} is one-way and cannot be traversed in reverse.`,
        422
      );
    }

    const inBearing =
      direction === 'forward' ? inSeg.forward_bearing_deg : inSeg.reverse_bearing_deg;

    if (
      instr.travelBearingDeg !== undefined &&
      angularDeltaDeg(instr.travelBearingDeg, inBearing) > 55
    ) {
      throw new ContributionRejectedError(
        `Declared travel bearing (${instr.travelBearingDeg}°) conflicts with ${direction} segment bearing (${inBearing.toFixed(1)}°).`,
        422
      );
    }

    const exitNodeId = direction === 'forward' ? inSeg.to_node_id : inSeg.from_node_id;
    const exitNodeCoord =
      direction === 'forward'
        ? { lat: inSeg.to_lat, lng: inSeg.to_lng }
        : { lat: inSeg.from_lat, lng: inSeg.from_lng };

    let maneuverLat = instr.maneuverLat ?? (instr.outgoingSegmentId ? exitNodeCoord.lat : input.captureSnapshot.lat);
    let maneuverLng = instr.maneuverLng ?? (instr.outgoingSegmentId ? exitNodeCoord.lng : input.captureSnapshot.lng);

    if (instr.outgoingSegmentId) {
      const outSegRes = await client.query<SegmentCheckRow>(
        `SELECT
           rs.id, rs.from_node_id, rs.to_node_id, rs.is_oneway,
           rs.forward_bearing_deg, rs.reverse_bearing_deg, rs.length_m,
           0::double precision AS dist_to_capture_m,
           ST_X(nf.location::geometry) AS from_lng, ST_Y(nf.location::geometry) AS from_lat,
           ST_X(nt.location::geometry) AS to_lng, ST_Y(nt.location::geometry) AS to_lat
         FROM road_segments rs
         JOIN road_nodes nf ON nf.id = rs.from_node_id
         JOIN road_nodes nt ON nt.id = rs.to_node_id
         WHERE rs.id = $1`,
        [instr.outgoingSegmentId]
      );

      if (outSegRes.rowCount === 0) {
        throw new ContributionRejectedError(
          `Unknown outgoing segment "${instr.outgoingSegmentId}".`,
          422
        );
      }
      const outSeg = outSegRes.rows[0];

      // Connectivity check at exitNodeId
      let outBearing: number | null = null;
      if (outSeg.from_node_id === exitNodeId) {
        outBearing = outSeg.forward_bearing_deg;
      } else if (!outSeg.is_oneway && outSeg.to_node_id === exitNodeId) {
        outBearing = outSeg.reverse_bearing_deg;
      }

      if (outBearing === null) {
        throw new ContributionRejectedError(
          `Segments ${inSeg.id} (${direction}) and ${outSeg.id} are not connected at junction ${exitNodeId}.`,
          422
        );
      }

      // Maneuver point must correspond to the junction node
      const distToJunction = haversineDistanceM(
        { lat: maneuverLat, lng: maneuverLng },
        exitNodeCoord
      );
      if (distToJunction > MAX_JUNCTION_RADIUS_M) {
        throw new ContributionRejectedError(
          `Maneuver point is ${distToJunction.toFixed(1)}m from junction ${exitNodeId} (max ${MAX_JUNCTION_RADIUS_M}m).`,
          422
        );
      }

      // Declared turn direction must agree with route geometry
      const turnAngle = signedTurnAngleDeg(inBearing, outBearing);
      if (instr.actionType === 'TURN_RIGHT' && (turnAngle < 30 || turnAngle > 150)) {
        throw new ContributionRejectedError(
          `Declared TURN_RIGHT disagrees with road geometry turn angle (${turnAngle.toFixed(1)}°).`,
          422
        );
      }
      if (instr.actionType === 'TURN_LEFT' && (turnAngle > -30 || turnAngle < -150)) {
        throw new ContributionRejectedError(
          `Declared TURN_LEFT disagrees with road geometry turn angle (${turnAngle.toFixed(1)}°).`,
          422
        );
      }
      if (instr.actionType === 'GO_STRAIGHT' && Math.abs(turnAngle) > 35) {
        throw new ContributionRejectedError(
          `Declared GO_STRAIGHT disagrees with road geometry turn angle (${turnAngle.toFixed(1)}°).`,
          422
        );
      }
    }

    const triggerOffsetM = instr.triggerOffsetM ?? 45;
    if (triggerOffsetM <= 0) {
      throw new ContributionRejectedError('triggerOffsetM must be greater than 0.', 422);
    }

    // Announcement position must precede maneuver along incoming segment
    if (instr.announcementLat !== undefined && instr.announcementLng !== undefined) {
      const announceCheck = await client.query<{
        announce_frac: number;
        maneuver_frac: number;
        announce_dist_m: number;
      }>(
        `SELECT
           ST_LineLocatePoint(rs.geom::geometry, ST_SetSRID(ST_MakePoint($2, $3), 4326)) AS announce_frac,
           ST_LineLocatePoint(rs.geom::geometry, ST_SetSRID(ST_MakePoint($4, $5), 4326)) AS maneuver_frac,
           ST_Distance(rs.geom, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography) AS announce_dist_m
         FROM road_segments rs
         WHERE rs.id = $1`,
        [instr.incomingSegmentId, instr.announcementLng, instr.announcementLat, maneuverLng, maneuverLat]
      );
      const chk = announceCheck.rows[0];
      if (chk.announce_dist_m > 30) {
        throw new ContributionRejectedError(
          `Announcement point is ${chk.announce_dist_m.toFixed(1)}m away from incoming segment ${instr.incomingSegmentId}.`,
          422
        );
      }
      const precedes =
        direction === 'forward'
          ? chk.announce_frac < chk.maneuver_frac - 0.01
          : chk.announce_frac > chk.maneuver_frac + 0.01;
      if (!precedes) {
        throw new ContributionRejectedError(
          'Announcement point must precede maneuver point along incoming segment.',
          422
        );
      }
    }

    validatedInstructions.push({
      input: instr,
      direction,
      bearingDeg: instr.travelBearingDeg ?? inBearing,
      maneuverLat,
      maneuverLng,
      announcementLat: instr.announcementLat ?? null,
      announcementLng: instr.announcementLng ?? null,
      triggerOffsetM,
      proximalBinding: isRemoteUnbound ? 'REMOTE_UNBOUND' : 'PROXIMAL',
    });
  }

  // Validate destination observations
  const destObservations = input.destinationObservations ?? [];
  for (const d of destObservations) {
    if (!order.resolved_address_id || order.resolution_band === 'NEEDS_CONFIRMATION') {
      throw new ContributionRejectedError(
        'Cannot attach destination observation until physical address is resolved.',
        422
      );
    }
    if (d.observationScope === 'UNIT' && !order.resolved_unit_id) {
      throw new ContributionRejectedError(
        'Unit-scoped observation requires a resolved unit_id on the active order.',
        422
      );
    }
  }

  // 4. Atomic persistence: voice_contribution + landmark + linked route_instructions + destination_observations
  const vcRes = await client.query<{ id: string }>(
    `INSERT INTO voice_contributions (
       contributor_partner_id, source_order_id, raw_transcript, contributor_language,
       capture_geog, capture_accuracy_m, capture_bearing_deg,
       safety_state_at_capture, safety_verified_at_commit, captured_at,
       incoming_segment_id, outgoing_segment_id, lisr_payload, source_type, idempotency_key
     )
     VALUES (
       $1, $2, $3, $4,
       ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography,
       $7, $8,
       'SAFELY_PARKED', TRUE, $9::timestamptz,
       $10, $11, $12::jsonb, $13, $14
     )
     RETURNING id`,
    [
      input.partnerId,
      order.id,
      input.rawTranscript,
      input.language,
      input.captureSnapshot.lng,
      input.captureSnapshot.lat,
      input.captureSnapshot.accuracyM,
      input.captureSnapshot.bearingDeg,
      input.captureSnapshot.capturedAt,
      validatedInstructions[0]?.input.incomingSegmentId ?? input.captureSnapshot.segmentId ?? null,
      validatedInstructions.find((v) => v.input.outgoingSegmentId)?.input.outgoingSegmentId ?? null,
      JSON.stringify({
        landmark: input.landmark ?? null,
        routeInstructions,
        destinationObservations: destObservations,
      }),
      input.sourceType,
      input.idempotencyKey ?? null,
    ]
  );

  const contributionId = vcRes.rows[0].id;
  let landmarkId: string | null = null;

  if (input.landmark) {
    const isRemote = input.landmark.spatialBinding === 'REMOTE_UNBOUND';
    const anchorLat = isRemote ? null : (input.landmark.anchorLat ?? input.captureSnapshot.lat);
    const anchorLng = isRemote ? null : (input.landmark.anchorLng ?? input.captureSnapshot.lng);

    const lmRes = await client.query<{ id: string }>(
      `INSERT INTO landmarks (
         source_contribution_id, canonical_name, normalized_name,
         landmark_category, landmark_anchor, status
       )
       VALUES (
         $1, $2, $3, $4,
         CASE WHEN $5::double precision IS NOT NULL AND $6::double precision IS NOT NULL
              THEN ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography
              ELSE NULL END,
         $7
       )
       RETURNING id`,
      [
        contributionId,
        input.landmark.canonicalName.trim(),
        input.landmark.canonicalName.trim().toLowerCase(),
        input.landmark.category,
        anchorLng,
        anchorLat,
        isRemote ? 'UNRESOLVED_LOCATION' : 'UNVERIFIED',
      ]
    );
    landmarkId = lmRes.rows[0].id;
  }

  const instructionIds: string[] = [];
  for (let idx = 0; idx < validatedInstructions.length; idx += 1) {
    const item = validatedInstructions[idx];
    const riRes = await client.query<{ id: string }>(
      `INSERT INTO route_instructions (
         voice_contribution_id, landmark_id, contributor_partner_id, source_order_id,
         incoming_segment_id, outgoing_segment_id, traversal_direction, travel_bearing_deg,
         proximal_binding, action_type, relative_side,
         maneuver_point, announcement_point, trigger_offset_m,
         semantic_payload, reliability_state, idempotency_key
       )
       VALUES (
         $1, $2, $3, $4,
         $5, $6, $7, $8,
         $9, $10, $11,
         CASE WHEN $9 = 'REMOTE_UNBOUND' THEN NULL
              ELSE ST_SetSRID(ST_MakePoint($12, $13), 4326)::geography END,
         CASE WHEN $14::double precision IS NOT NULL AND $15::double precision IS NOT NULL AND $9 <> 'REMOTE_UNBOUND'
              THEN ST_SetSRID(ST_MakePoint($14, $15), 4326)::geography
              ELSE NULL END,
         $16,
         $17::jsonb,
         'UNVERIFIED',
         $18
       )
       RETURNING id`,
      [
        contributionId,
        landmarkId,
        input.partnerId,
        order.id,
        item.input.incomingSegmentId,
        item.input.outgoingSegmentId ?? null,
        item.direction,
        item.bearingDeg,
        item.proximalBinding,
        item.input.actionType,
        item.input.relativeSide ?? null,
        item.maneuverLng,
        item.maneuverLat,
        item.announcementLng,
        item.announcementLat,
        item.triggerOffsetM,
        JSON.stringify({
          landmarkName: input.landmark?.canonicalName ?? null,
          actionType: item.input.actionType,
          relativeSide: item.input.relativeSide ?? null,
          remoteOffsetHint: input.landmark?.remoteOffsetHint ?? null,
          note: item.input.note ?? null,
        }),
        input.idempotencyKey ? `${input.idempotencyKey}:${idx}` : null,
      ]
    );
    instructionIds.push(riRes.rows[0].id);
  }

  const destinationObservationIds: string[] = [];
  for (const d of destObservations) {
    const entLat = d.entranceLat ?? input.captureSnapshot.lat;
    const entLng = d.entranceLng ?? input.captureSnapshot.lng;
    const unitId = d.observationScope === 'ENTRANCE' ? null : order.resolved_unit_id;

    const doRes = await client.query<{ id: string }>(
      `INSERT INTO destination_observations (
         voice_contribution_id, physical_address_id, unit_id,
         contributor_partner_id, source_order_id, observation_scope,
         observed_entrance_geog, semantic_payload, raw_transcript,
         contributor_language, capture_accuracy_m, captured_at, reliability_state
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         CASE WHEN $6 = 'ENTRANCE' THEN ST_SetSRID(ST_MakePoint($7, $8), 4326)::geography ELSE NULL END,
         $9::jsonb, $10, $11, $12, $13::timestamptz, 'UNVERIFIED'
       )
       RETURNING id`,
      [
        contributionId,
        order.resolved_address_id,
        unitId,
        input.partnerId,
        order.id,
        d.observationScope,
        entLng,
        entLat,
        JSON.stringify({
          houseColour: d.houseColour ?? null,
          gateColour: d.gateColour ?? null,
          side: d.side ?? null,
          floorHint: d.floorHint ?? null,
          accessNote: d.accessNote,
        }),
        input.rawTranscript,
        input.language,
        input.captureSnapshot.accuracyM,
        input.captureSnapshot.capturedAt,
      ]
    );
    destinationObservationIds.push(doRes.rows[0].id);

    // Update building entrance ONLY if unverified/unset (preserve conflicts via memory_validations)
    if (d.observationScope === 'ENTRANCE' && order.resolved_address_id) {
      await client.query(
        `UPDATE physical_addresses
         SET
           building_entrance_geog = COALESCE(
             building_entrance_geog,
             ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography
           ),
           building_entrance_desc = COALESCE(building_entrance_desc, $4),
           entrance_confidence = CASE
             WHEN entrance_confidence = 'UNVERIFIED' THEN 'SINGLE_OBSERVATION'
             ELSE entrance_confidence
           END,
           updated_at = now()
         WHERE id = $1`,
        [order.resolved_address_id, entLng, entLat, d.accessNote]
      );
    }

    if (d.observationScope === 'UNIT' && unitId) {
      await client.query(
        `UPDATE address_units
         SET unit_notes = COALESCE(unit_notes, $2)
         WHERE id = $1`,
        [unitId, d.accessNote]
      );
    }
  }

  return {
    deduplicated: false,
    contributionId,
    landmarkId,
    instructionIds,
    destinationObservationIds,
  };
}
