import { NextResponse } from 'next/server';
import { query } from '@/lib/db/pool';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [addresses, units, pins, aliases, landmarks, instructions, destObs, validations] =
      await Promise.all([
        query(`
          SELECT
            id, canonical_house_num, canonical_building, canonical_street,
            canonical_locality, postal_code, entrance_confidence, building_entrance_desc,
            ST_Y(building_entrance_geog::geometry) AS entrance_lat,
            ST_X(building_entrance_geog::geometry) AS entrance_lng
          FROM physical_addresses
          ORDER BY canonical_house_num ASC
        `),
        query(`
          SELECT id, physical_address_id, unit_number, normalized_unit, unit_notes
          FROM address_units
          ORDER BY unit_number ASC
        `),
        query(`
          SELECT
            id, physical_address_id, external_order_ref,
            ST_Y(pin_geog::geometry) AS lat,
            ST_X(pin_geog::geometry) AS lng,
            displacement_from_entrance_m
          FROM customer_map_pins
          ORDER BY created_at DESC
        `),
        query(`
          SELECT id, physical_address_id, raw_text, normalized_text, source_platform
          FROM address_aliases
          ORDER BY created_at DESC
        `),
        query(`
          SELECT
            id, canonical_name, landmark_category, status, verification_count,
            ST_Y(landmark_anchor::geometry) AS anchor_lat,
            ST_X(landmark_anchor::geometry) AS anchor_lng
          FROM landmarks
          ORDER BY created_at DESC
        `),
        query(`
          SELECT
            ri.id, ri.landmark_id, l.canonical_name AS landmark_name,
            ri.incoming_segment_id, ri.outgoing_segment_id, ri.traversal_direction,
            ri.travel_bearing_deg, ri.proximal_binding, ri.action_type,
            ri.trigger_offset_m, ri.reliability_state,
            ST_Y(ri.maneuver_point::geometry) AS maneuver_lat,
            ST_X(ri.maneuver_point::geometry) AS maneuver_lng,
            ST_Y(ri.announcement_point::geometry) AS announce_lat,
            ST_X(ri.announcement_point::geometry) AS announce_lng
          FROM route_instructions ri
          LEFT JOIN landmarks l ON l.id = ri.landmark_id
          ORDER BY ri.created_at DESC
        `),
        query(`
          SELECT
            id, physical_address_id, unit_id, contributor_partner_id,
            observation_scope, reliability_state, semantic_payload,
            ST_Y(observed_entrance_geog::geometry) AS lat,
            ST_X(observed_entrance_geog::geometry) AS lng,
            captured_at
          FROM destination_observations
          ORDER BY created_at DESC
        `),
        query(`
          SELECT id, target_type, target_id, validator_partner_id, verdict, notes, created_at
          FROM memory_validations
          ORDER BY created_at DESC
        `),
      ]);

    return NextResponse.json({
      physicalAddresses: addresses.rows,
      addressUnits: units.rows,
      customerMapPins: pins.rows,
      addressAliases: aliases.rows,
      landmarks: landmarks.rows,
      routeInstructions: instructions.rows,
      destinationObservations: destObs.rows,
      memoryValidations: validations.rows,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Memory inspection failed' },
      { status: 500 }
    );
  }
}
