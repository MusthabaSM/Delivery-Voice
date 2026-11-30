import type { PoolClient } from 'pg';
import type { ComputedRoute } from '@/lib/geo/routing/provider';

export interface RetrievedRouteCue {
  instructionId: string;
  landmarkId: string | null;
  landmarkName: string | null;
  landmarkCategory: string | null;
  landmarkStatus: string | null;
  incomingSegmentId: string;
  outgoingSegmentId: string | null;
  traversalDirection: 'forward' | 'reversed';
  actionType: string;
  relativeSide: string | null;
  triggerOffsetM: number;
  landmarkProgressM: number | null;
  maneuverProgressM: number;
  announcementProgressM: number;
  distanceToAnnouncementM: number;
  distanceToManeuverM: number;
  bearingDeltaDeg: number;
  reliabilityState: string;
  eligibleForDefinitiveGuidance: boolean;
  conflictWarning: boolean;
  validations: Array<{ verdict: string; notes: string | null; validator: string; createdAt: string }>;
  semanticPayload: Record<string, unknown>;
  alreadyAnnounced: boolean;
}

export interface RetrievedDestinationCue {
  observationId: string;
  observationScope: 'ENTRANCE' | 'UNIT' | 'ACCESS_CONSTRAINT';
  physicalAddressId: string;
  unitId: string | null;
  reliabilityState: string;
  eligibleForDefinitiveGuidance: boolean;
  conflictWarning: boolean;
  entranceCoords: { lat: number; lng: number } | null;
  semanticPayload: Record<string, unknown>;
  validations: Array<{ verdict: string; notes: string | null; validator: string; createdAt: string }>;
}

export interface ContextRetrievalResult {
  orderId: string;
  orderStatus: string;
  resolutionBand: string | null;
  resolvedAddressId: string | null;
  resolvedUnitId: string | null;
  resolvedBuildingName?: string | null;
  currentProgressM: number;
  totalRouteLengthM: number;
  finalApproachStartM: number;
  inFinalApproach: boolean;
  destinationMemoryBlocked: boolean;
  destinationMemoryBlockReason: string | null;
  buildingEntrance: {
    lat: number;
    lng: number;
    buildingName?: string | null;
    description: string | null;
    confidence: string;
  } | null;
  routeCues: RetrievedRouteCue[];
  destinationCues: RetrievedDestinationCue[];
  bearingToleranceDeg: number;
}

interface OrderRow {
  id: string;
  status: string;
  resolution_band: string | null;
  resolved_address_id: string | null;
  resolved_unit_id: string | null;
  route_json: ComputedRoute | null;
}

interface RouteCueRow {
  instruction_id: string;
  landmark_id: string | null;
  canonical_name: string | null;
  landmark_category: string | null;
  landmark_status: string | null;
  incoming_segment_id: string;
  outgoing_segment_id: string | null;
  traversal_direction: 'forward' | 'reversed';
  action_type: string;
  relative_side: string | null;
  trigger_offset_m: number;
  landmark_progress_m: number | null;
  maneuver_progress_m: number;
  announcement_progress_m: number;
  bearing_delta_deg: number;
  reliability_state: string;
  semantic_payload: Record<string, unknown>;
  validations: Array<{ verdict: string; notes: string | null; validator: string; createdAt: string }>;
  already_announced: boolean;
}

interface DestCueRow {
  id: string;
  observation_scope: 'ENTRANCE' | 'UNIT' | 'ACCESS_CONSTRAINT';
  physical_address_id: string;
  unit_id: string | null;
  reliability_state: string;
  lng: number | null;
  lat: number | null;
  semantic_payload: Record<string, unknown>;
  validations: Array<{ verdict: string; notes: string | null; validator: string; createdAt: string }>;
}

interface BuildingRow {
  lng: number | null;
  lat: number | null;
  canonical_building: string | null;
  building_entrance_desc: string | null;
  entrance_confidence: string;
}

const DEFAULT_BEARING_TOLERANCE_DEG = 45;
const FINAL_APPROACH_LEAD_M = 60;

export async function retrieveContextMemories(
  client: PoolClient,
  params: {
    orderId: string;
    route?: ComputedRoute | null;
    currentProgressM?: number;
    bearingToleranceDeg?: number;
    upcomingOnly?: boolean;
  }
): Promise<ContextRetrievalResult> {
  const orderRes = await client.query<OrderRow>(
    `SELECT id, status, resolution_band, resolved_address_id, resolved_unit_id, route_json
     FROM delivery_orders
     WHERE id = $1`,
    [params.orderId]
  );

  if (orderRes.rowCount === 0) {
    throw new Error(`Delivery order "${params.orderId}" not found.`);
  }

  const order = orderRes.rows[0];
  const route = params.route ?? order.route_json;
  const currentProgressM = params.currentProgressM ?? 0;
  const bearingToleranceDeg = params.bearingToleranceDeg ?? DEFAULT_BEARING_TOLERANCE_DEG;

  const routeCues: RetrievedRouteCue[] = [];
  const totalRouteLengthM = route?.totalLengthM ?? 0;

  if (route && route.steps.length > 0) {
    const activeStepsPayload = route.steps.map((step, idx) => ({
      incoming_segment_id: step.segmentId,
      next_segment_id: route.steps[idx + 1]?.segmentId ?? null,
      traversal_direction: step.traversalDirection,
      bearing_deg: step.bearingDeg,
      start_progress_m: step.startProgressM,
      end_progress_m: step.endProgressM,
      step_length_m: step.lengthM,
    }));

    const cuesRes = await client.query<RouteCueRow>(
      `WITH active_steps AS (
         SELECT * FROM jsonb_to_recordset($1::jsonb)
         AS s(
           incoming_segment_id TEXT,
           next_segment_id TEXT,
           traversal_direction TEXT,
           bearing_deg DOUBLE PRECISION,
           start_progress_m DOUBLE PRECISION,
           end_progress_m DOUBLE PRECISION,
           step_length_m DOUBLE PRECISION
         )
       ),
       computed AS (
         SELECT
           ri.id AS instruction_id,
           ri.landmark_id,
           l.canonical_name,
           l.landmark_category,
           l.status AS landmark_status,
           ri.incoming_segment_id,
           ri.outgoing_segment_id,
           s.traversal_direction,
           ri.action_type,
           ri.relative_side,
           ri.trigger_offset_m,
           ri.semantic_payload,
           ri.reliability_state,
           ABS(DEGREES(ATAN2(
             SIN(RADIANS(ri.travel_bearing_deg - s.bearing_deg)),
             COS(RADIANS(ri.travel_bearing_deg - s.bearing_deg))
           )))::double precision AS bearing_delta_deg,
           CASE
             WHEN l.landmark_anchor IS NULL THEN NULL
             WHEN s.traversal_direction = 'reversed' THEN
               s.start_progress_m + ((1.0 - ST_LineLocatePoint(rs.geom::geometry, l.landmark_anchor::geometry)) * rs.length_m)
             ELSE
               s.start_progress_m + (ST_LineLocatePoint(rs.geom::geometry, l.landmark_anchor::geometry) * rs.length_m)
           END AS landmark_progress_m,
           CASE
             WHEN s.traversal_direction = 'reversed' THEN
               s.start_progress_m + ((1.0 - ST_LineLocatePoint(rs.geom::geometry, COALESCE(ri.maneuver_point, l.landmark_anchor)::geometry)) * rs.length_m)
             ELSE
               s.start_progress_m + (ST_LineLocatePoint(rs.geom::geometry, COALESCE(ri.maneuver_point, l.landmark_anchor)::geometry) * rs.length_m)
           END AS raw_maneuver_progress_m,
           CASE
             WHEN ri.announcement_point IS NOT NULL THEN
               CASE
                 WHEN s.traversal_direction = 'reversed' THEN
                   s.start_progress_m + ((1.0 - ST_LineLocatePoint(rs.geom::geometry, ri.announcement_point::geometry)) * rs.length_m)
                 ELSE
                   s.start_progress_m + (ST_LineLocatePoint(rs.geom::geometry, ri.announcement_point::geometry) * rs.length_m)
               END
             ELSE NULL
           END AS raw_announce_progress_m
         FROM route_instructions ri
         LEFT JOIN landmarks l ON l.id = ri.landmark_id
         JOIN road_segments rs ON rs.id = ri.incoming_segment_id
         JOIN active_steps s ON s.incoming_segment_id = ri.incoming_segment_id
         WHERE
           ri.proximal_binding = 'PROXIMAL'
           AND (ri.maneuver_point IS NOT NULL OR l.landmark_anchor IS NOT NULL)
           AND ri.reliability_state <> 'OUTDATED'
           AND (l.id IS NULL OR l.status <> 'OUTDATED')
           AND (ri.outgoing_segment_id IS NULL OR ri.outgoing_segment_id = s.next_segment_id)
           AND ABS(DEGREES(ATAN2(
             SIN(RADIANS(ri.travel_bearing_deg - s.bearing_deg)),
             COS(RADIANS(ri.travel_bearing_deg - s.bearing_deg))
           ))) <= $2
       )
       SELECT
         c.instruction_id,
         c.landmark_id,
         c.canonical_name,
         c.landmark_category,
         c.landmark_status,
         c.incoming_segment_id,
         c.outgoing_segment_id,
         c.traversal_direction,
         c.action_type,
         c.relative_side,
         c.trigger_offset_m,
         c.landmark_progress_m,
         c.raw_maneuver_progress_m AS maneuver_progress_m,
         COALESCE(c.raw_announce_progress_m, GREATEST(0, c.raw_maneuver_progress_m - c.trigger_offset_m)) AS announcement_progress_m,
         c.bearing_delta_deg,
         c.reliability_state,
         c.semantic_payload,
         COALESCE(
           (SELECT json_agg(
              json_build_object('verdict', mv.verdict, 'notes', mv.notes, 'validator', mv.validator_partner_id, 'createdAt', mv.created_at)
              ORDER BY mv.created_at DESC
            )
            FROM memory_validations mv
            WHERE (mv.target_type = 'ROUTE_INSTRUCTION' AND mv.target_id = c.instruction_id)
               OR (c.landmark_id IS NOT NULL AND mv.target_type = 'LANDMARK' AND mv.target_id = c.landmark_id)
           ),
           '[]'::json
         ) AS validations,
         EXISTS (
           SELECT 1 FROM session_announced_cues sac
           WHERE sac.order_id = $3 AND sac.cue_key = ('route_instr:' || c.instruction_id::text)
         ) AS already_announced
       FROM computed c
       ORDER BY announcement_progress_m ASC, c.raw_maneuver_progress_m ASC`,
      [JSON.stringify(activeStepsPayload), bearingToleranceDeg, params.orderId]
    );

    for (const r of cuesRes.rows) {
      if (params.upcomingOnly && r.maneuver_progress_m + 15 < currentProgressM) {
        continue;
      }
      const hasConflict =
        r.reliability_state === 'CONFLICTING' || r.landmark_status === 'CONFLICTING';
      routeCues.push({
        instructionId: r.instruction_id,
        landmarkId: r.landmark_id,
        landmarkName: r.canonical_name,
        landmarkCategory: r.landmark_category,
        landmarkStatus: r.landmark_status,
        incomingSegmentId: r.incoming_segment_id,
        outgoingSegmentId: r.outgoing_segment_id,
        traversalDirection: r.traversal_direction,
        actionType: r.action_type,
        relativeSide: r.relative_side,
        triggerOffsetM: Number(r.trigger_offset_m.toFixed(2)),
        landmarkProgressM:
          r.landmark_progress_m !== null ? Number(r.landmark_progress_m.toFixed(2)) : null,
        maneuverProgressM: Number(r.maneuver_progress_m.toFixed(2)),
        announcementProgressM: Number(r.announcement_progress_m.toFixed(2)),
        distanceToAnnouncementM: Number((r.announcement_progress_m - currentProgressM).toFixed(2)),
        distanceToManeuverM: Number((r.maneuver_progress_m - currentProgressM).toFixed(2)),
        bearingDeltaDeg: Number(r.bearing_delta_deg.toFixed(2)),
        reliabilityState: r.reliability_state,
        eligibleForDefinitiveGuidance: !hasConflict,
        conflictWarning: hasConflict,
        validations: r.validations,
        semanticPayload: r.semantic_payload,
        alreadyAnnounced: r.already_announced,
      });
    }
  }

  // Destination memory retrieval (strictly locked when resolution is ambiguous or missing)
  let destinationMemoryBlocked = false;
  let destinationMemoryBlockReason: string | null = null;
  let buildingEntrance: ContextRetrievalResult['buildingEntrance'] = null;
  let resolvedBuildingName: string | null = null;
  const destinationCues: RetrievedDestinationCue[] = [];

  if (!order.resolved_address_id) {
    destinationMemoryBlocked = true;
    destinationMemoryBlockReason =
      order.resolution_band === 'NEEDS_CONFIRMATION'
        ? 'AMBIGUOUS_ADDRESS_NEEDS_CONFIRMATION'
        : 'ADDRESS_NOT_RESOLVED';
  } else if (order.resolution_band === 'NEEDS_CONFIRMATION') {
    destinationMemoryBlocked = true;
    destinationMemoryBlockReason = 'AMBIGUOUS_ADDRESS_NEEDS_CONFIRMATION';
  } else {
    const bldgRes = await client.query<BuildingRow>(
      `SELECT
         ST_X(building_entrance_geog::geometry) AS lng,
         ST_Y(building_entrance_geog::geometry) AS lat,
         canonical_building,
         building_entrance_desc,
         entrance_confidence
       FROM physical_addresses
       WHERE id = $1`,
      [order.resolved_address_id]
    );
    const bldg = bldgRes.rows[0];
    resolvedBuildingName = bldg?.canonical_building ?? null;
    if (bldg && bldg.lat !== null && bldg.lng !== null) {
      buildingEntrance = {
        lat: bldg.lat,
        lng: bldg.lng,
        buildingName: bldg.canonical_building,
        description: bldg.building_entrance_desc,
        confidence: bldg.entrance_confidence,
      };
    }

    const destRes = await client.query<DestCueRow>(
      `SELECT
         d.id,
         d.observation_scope,
         d.physical_address_id,
         d.unit_id,
         d.reliability_state,
         ST_X(d.observed_entrance_geog::geometry) AS lng,
         ST_Y(d.observed_entrance_geog::geometry) AS lat,
         d.semantic_payload,
         COALESCE(
           (SELECT json_agg(
              json_build_object('verdict', mv.verdict, 'notes', mv.notes, 'validator', mv.validator_partner_id, 'createdAt', mv.created_at)
              ORDER BY mv.created_at DESC
            )
            FROM memory_validations mv
            WHERE mv.target_type IN ('DESTINATION_OBSERVATION', 'ENTRANCE')
              AND mv.target_id = d.id),
           '[]'::json
         ) AS validations
       FROM destination_observations d
       WHERE
         d.physical_address_id = $1
         AND (
           (d.observation_scope = 'ENTRANCE' AND d.unit_id IS NULL)
           OR (d.unit_id IS NOT NULL AND $2::uuid IS NOT NULL AND d.unit_id = $2::uuid)
         )
         AND d.reliability_state <> 'OUTDATED'
       ORDER BY
         CASE d.reliability_state WHEN 'CONFIRMED' THEN 1 WHEN 'UNVERIFIED' THEN 2 WHEN 'CONFLICTING' THEN 3 ELSE 4 END,
         d.created_at DESC`,
      [order.resolved_address_id, order.resolved_unit_id]
    );

    for (const d of destRes.rows) {
      const hasConflict = d.reliability_state === 'CONFLICTING';
      destinationCues.push({
        observationId: d.id,
        observationScope: d.observation_scope,
        physicalAddressId: d.physical_address_id,
        unitId: d.unit_id,
        reliabilityState: d.reliability_state,
        eligibleForDefinitiveGuidance: !hasConflict,
        conflictWarning: hasConflict,
        entranceCoords: d.lat !== null && d.lng !== null ? { lat: d.lat, lng: d.lng } : null,
        semanticPayload: d.semantic_payload,
        validations: d.validations,
      });
    }
  }

  const finalApproachStartM = Number(Math.max(0, totalRouteLengthM - FINAL_APPROACH_LEAD_M).toFixed(2));
  const inFinalApproach = totalRouteLengthM > 0 && currentProgressM >= finalApproachStartM;

  return {
    orderId: order.id,
    orderStatus: order.status,
    resolutionBand: order.resolution_band,
    resolvedAddressId: order.resolved_address_id,
    resolvedUnitId: order.resolved_unit_id,
    resolvedBuildingName,
    currentProgressM: Number(currentProgressM.toFixed(2)),
    totalRouteLengthM,
    finalApproachStartM,
    inFinalApproach,
    destinationMemoryBlocked,
    destinationMemoryBlockReason,
    buildingEntrance,
    routeCues,
    destinationCues,
    bearingToleranceDeg,
  };
}
