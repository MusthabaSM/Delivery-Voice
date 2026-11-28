import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db/pool';
import { fetchOrderById } from '@/lib/delivery/lifecycle';
import { retrieveContextMemories } from '@/lib/geo/retrieval/context-retrieval';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const activeOrderIdParam = searchParams.get('orderId');
  const validUuid =
    activeOrderIdParam &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(activeOrderIdParam)
      ? activeOrderIdParam
      : null;

  try {
    const payload = await withTransaction(async (client) => {
      const [
        addresses,
        units,
        pins,
        aliases,
        landmarks,
        instructions,
        destObs,
        validations,
        voiceContributions,
      ] = await Promise.all([
        client.query(`
          SELECT
            id, canonical_house_num, canonical_building, canonical_street,
            canonical_locality, postal_code, entrance_confidence, building_entrance_desc,
            ST_Y(building_entrance_geog::geometry) AS entrance_lat,
            ST_X(building_entrance_geog::geometry) AS entrance_lng
          FROM physical_addresses
          ORDER BY canonical_house_num ASC
        `),
        client.query(`
          SELECT id, physical_address_id, unit_number, normalized_unit, unit_notes
          FROM address_units
          ORDER BY unit_number ASC
        `),
        client.query(`
          SELECT
            id, physical_address_id, external_order_ref,
            ST_Y(pin_geog::geometry) AS lat,
            ST_X(pin_geog::geometry) AS lng,
            displacement_from_entrance_m
          FROM customer_map_pins
          ORDER BY created_at DESC
        `),
        client.query(`
          SELECT id, physical_address_id, raw_text, normalized_text, source_platform
          FROM address_aliases
          ORDER BY created_at DESC
        `),
        client.query(`
          SELECT
            id, source_contribution_id, canonical_name, landmark_category, status,
            verification_count, unresolved_reason,
            ST_Y(landmark_anchor::geometry) AS anchor_lat,
            ST_X(landmark_anchor::geometry) AS anchor_lng
          FROM landmarks
          ORDER BY created_at DESC
        `),
        client.query(`
          SELECT
            ri.id, ri.voice_contribution_id, ri.landmark_id, l.canonical_name AS landmark_name,
            ri.contributor_partner_id, ri.incoming_segment_id, ri.outgoing_segment_id,
            ri.traversal_direction, ri.travel_bearing_deg, ri.proximal_binding,
            ri.action_type, ri.relative_side, ri.trigger_offset_m, ri.reliability_state,
            ri.unresolved_reason, ri.semantic_payload,
            ST_Y(ri.maneuver_point::geometry) AS maneuver_lat,
            ST_X(ri.maneuver_point::geometry) AS maneuver_lng,
            ST_Y(ri.announcement_point::geometry) AS announce_lat,
            ST_X(ri.announcement_point::geometry) AS announce_lng
          FROM route_instructions ri
          LEFT JOIN landmarks l ON l.id = ri.landmark_id
          ORDER BY ri.created_at DESC
        `),
        client.query(`
          SELECT
            id, voice_contribution_id, physical_address_id, unit_id, contributor_partner_id,
            observation_scope, reliability_state, semantic_payload, raw_transcript,
            contributor_language, capture_accuracy_m,
            ST_Y(observed_entrance_geog::geometry) AS lat,
            ST_X(observed_entrance_geog::geometry) AS lng,
            captured_at
          FROM destination_observations
          ORDER BY created_at DESC
        `),
        client.query(`
          SELECT id, target_type, target_id, validator_partner_id, verdict, notes, created_at
          FROM memory_validations
          ORDER BY created_at DESC
        `),
        client.query(`
          SELECT
            vc.id, vc.contributor_partner_id, dp.display_name AS contributor_name,
            vc.source_order_id, vc.raw_transcript, vc.contributor_language,
            vc.nlu_provider, vc.fallback_used, vc.fallback_reason, vc.source_type,
            vc.lisr_payload, vc.capture_accuracy_m, vc.captured_at,
            vc.incoming_segment_id, vc.outgoing_segment_id,
            ST_Y(vc.capture_geog::geometry) AS lat,
            ST_X(vc.capture_geog::geometry) AS lng
          FROM voice_contributions vc
          JOIN delivery_partners dp ON dp.id = vc.contributor_partner_id
          ORDER BY vc.captured_at DESC
        `),
      ]);

      // Build active-order retrieval vs exclusion explanations when orderId is provided
      let retrievalAudit: {
        orderId: string;
        externalOrderId: string;
        partnerId: string;
        routeAudit: Array<{
          instructionId: string;
          landmarkName: string | null;
          actionType: string;
          status: 'INCLUDED' | 'EXCLUDED';
          reasonCode: string;
          explanation: string;
        }>;
        destinationAudit: Array<{
          observationId: string;
          physicalAddressId: string;
          observationScope: string;
          status: 'INCLUDED' | 'EXCLUDED';
          reasonCode: string;
          explanation: string;
        }>;
      } | null = null;

      if (validUuid) {
        const order = await fetchOrderById(client, validUuid);
        if (order) {
          const retrieval = await retrieveContextMemories(client, {
            orderId: order.id,
            currentProgressM: order.lastProgressM ?? 0,
          });
          const retrievedInstrIds = new Set(retrieval.routeCues.map((c) => c.instructionId));
          const stepMap = new Map<string, { nextSegmentId: string | null; bearingDeg: number }>();
          if (order.route) {
            for (let i = 0; i < order.route.steps.length; i += 1) {
              stepMap.set(order.route.steps[i].segmentId, {
                nextSegmentId: order.route.steps[i + 1]?.segmentId ?? null,
                bearingDeg: order.route.steps[i].bearingDeg,
              });
            }
          }

          const routeAudit = instructions.rows.map((ri) => {
            if (retrievedInstrIds.has(ri.id)) {
              const rc = retrieval.routeCues.find((c) => c.instructionId === ri.id)!;
              return {
                instructionId: ri.id,
                landmarkName: ri.landmark_name,
                actionType: ri.action_type,
                status: 'INCLUDED' as const,
                reasonCode: rc.conflictWarning ? 'INCLUDED_WITH_CONFLICT_CAUTION' : 'RETRIEVED_ON_ACTIVE_ROUTE',
                explanation: rc.conflictWarning
                  ? `Retrieved on ${ri.incoming_segment_id} but flagged CONFLICTING (suppresses definitive guidance in favour of caution)`
                  : `Matches active approach segment ${ri.incoming_segment_id}${ri.outgoing_segment_id ? ` -> ${ri.outgoing_segment_id}` : ''} within bearing tolerance`,
              };
            }

            if (ri.reliability_state === 'OUTDATED') {
              return {
                instructionId: ri.id,
                landmarkName: ri.landmark_name,
                actionType: ri.action_type,
                status: 'EXCLUDED' as const,
                reasonCode: 'EXCLUDED_OUTDATED',
                explanation: 'Excluded: reliability state is OUTDATED.',
              };
            }
            if (ri.proximal_binding === 'REMOTE_UNBOUND') {
              return {
                instructionId: ri.id,
                landmarkName: ri.landmark_name,
                actionType: ri.action_type,
                status: 'EXCLUDED' as const,
                reasonCode: 'EXCLUDED_REMOTE_UNBOUND',
                explanation: 'Excluded: stored as REMOTE_UNBOUND (unresolved location) without GPS binding.',
              };
            }
            if (!order.route || order.route.steps.length === 0) {
              return {
                instructionId: ri.id,
                landmarkName: ri.landmark_name,
                actionType: ri.action_type,
                status: 'EXCLUDED' as const,
                reasonCode: 'EXCLUDED_NO_ACTIVE_ROUTE',
                explanation: 'Order has no active computed route yet (activate stop first).',
              };
            }
            const step = stepMap.get(ri.incoming_segment_id);
            if (!step) {
              return {
                instructionId: ri.id,
                landmarkName: ri.landmark_name,
                actionType: ri.action_type,
                status: 'EXCLUDED' as const,
                reasonCode: 'EXCLUDED_NOT_ON_ACTIVE_ROUTE',
                explanation: `Excluded: segment ${ri.incoming_segment_id} is not traversed by ${order.externalOrderId}'s route.`,
              };
            }
            if (ri.outgoing_segment_id && ri.outgoing_segment_id !== step.nextSegmentId) {
              return {
                instructionId: ri.id,
                landmarkName: ri.landmark_name,
                actionType: ri.action_type,
                status: 'EXCLUDED' as const,
                reasonCode: 'EXCLUDED_INCOMPATIBLE_BRANCH',
                explanation: `Excluded: turns toward ${ri.outgoing_segment_id}, whereas ${order.externalOrderId} takes ${step.nextSegmentId ?? 'destination'}`,
              };
            }
            return {
              instructionId: ri.id,
              landmarkName: ri.landmark_name,
              actionType: ri.action_type,
              status: 'EXCLUDED' as const,
              reasonCode: 'EXCLUDED_DIRECTION_OR_STATUS',
              explanation: `Excluded: travel bearing (${Math.round(ri.travel_bearing_deg)}°) or parent landmark status mismatches route (${Math.round(step.bearingDeg)}°).`,
            };
          });

          const retrievedDestIds = new Set(retrieval.destinationCues.map((d) => d.observationId));
          const destinationAudit = destObs.rows.map((d) => {
            if (retrievedDestIds.has(d.id)) {
              const dc = retrieval.destinationCues.find((x) => x.observationId === d.id)!;
              return {
                observationId: d.id,
                physicalAddressId: d.physical_address_id,
                observationScope: d.observation_scope,
                status: 'INCLUDED' as const,
                reasonCode: dc.conflictWarning ? 'INCLUDED_CONFLICT_CAUTION' : 'RETRIEVED_FOR_DESTINATION',
                explanation: dc.conflictWarning
                  ? `Matches resolved address but flagged CONFLICTING — triggers caution instead of definitive entrance`
                  : `Matches resolved destination address (${d.observation_scope} scope) — released on final approach`,
              };
            }
            if (d.reliability_state === 'OUTDATED') {
              return {
                observationId: d.id,
                physicalAddressId: d.physical_address_id,
                observationScope: d.observation_scope,
                status: 'EXCLUDED' as const,
                reasonCode: 'EXCLUDED_OUTDATED',
                explanation: 'Excluded: reliability state is OUTDATED.',
              };
            }
            if (retrieval.destinationMemoryBlocked) {
              return {
                observationId: d.id,
                physicalAddressId: d.physical_address_id,
                observationScope: d.observation_scope,
                status: 'EXCLUDED' as const,
                reasonCode: 'EXCLUDED_ADDRESS_BLOCKED',
                explanation: `Excluded: destination memory blocked (${retrieval.destinationMemoryBlockReason}).`,
              };
            }
            if (d.physical_address_id !== order.resolvedAddressId) {
              return {
                observationId: d.id,
                physicalAddressId: d.physical_address_id,
                observationScope: d.observation_scope,
                status: 'EXCLUDED' as const,
                reasonCode: 'EXCLUDED_DIFFERENT_ADDRESS',
                explanation: `Excluded: belongs to physical address ${d.physical_address_id.slice(-4)}, isolated from ${order.externalOrderId}'s destination`,
              };
            }
            return {
              observationId: d.id,
              physicalAddressId: d.physical_address_id,
              observationScope: d.observation_scope,
              status: 'EXCLUDED' as const,
              reasonCode: 'EXCLUDED_DIFFERENT_UNIT_SCOPE',
              explanation: `Excluded: unit-scoped note does not match active order unit`,
            };
          });

          retrievalAudit = {
            orderId: order.id,
            externalOrderId: order.externalOrderId,
            partnerId: order.partnerId,
            routeAudit,
            destinationAudit,
          };
        }
      }

      return {
        physicalAddresses: addresses.rows,
        addressUnits: units.rows,
        customerMapPins: pins.rows,
        addressAliases: aliases.rows,
        landmarks: landmarks.rows,
        routeInstructions: instructions.rows,
        destinationObservations: destObs.rows,
        memoryValidations: validations.rows,
        voiceContributions: voiceContributions.rows,
        retrievalAudit,
      };
    });

    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Memory inspection failed' },
      { status: 500 }
    );
  }
}
