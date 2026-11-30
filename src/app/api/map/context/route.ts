import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import { fetchOrderById } from '@/lib/delivery/lifecycle';
import { retrieveContextMemories } from '@/lib/geo/retrieval/context-retrieval';
import { haversineDistanceM } from '@/lib/geo/routing/provider';

export const dynamic = 'force-dynamic';

const QuerySchema = z.object({
  orderId: z.string().uuid().optional(),
  progressM: z.coerce.number().min(0).default(0),
});

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const rawOrderId = searchParams.get('orderId') || undefined;
  const rawProgressM = searchParams.get('progressM') ?? '0';

  const parsed = QuerySchema.safeParse({
    orderId: rawOrderId,
    progressM: rawProgressM,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid query parameters', issues: parsed.error.issues },
      { status: 400 }
    );
  }

  try {
    const payload = await withTransaction(async (client) => {
      const [nodesRes, segmentsRes] = await Promise.all([
        client.query<{
          id: string;
          intersection_label: string;
          lng: number;
          lat: number;
        }>(
          `SELECT id, intersection_label, ST_X(location::geometry) AS lng, ST_Y(location::geometry) AS lat
           FROM road_nodes
           ORDER BY id ASC`
        ),
        client.query<{
          id: string;
          road_name: string;
          highway_type: string;
          is_oneway: boolean;
          forward_bearing_deg: number;
          length_m: number;
          geojson: { type: 'LineString'; coordinates: [number, number][] };
        }>(
          `SELECT
             id, road_name, highway_type, is_oneway,
             forward_bearing_deg, length_m,
             ST_AsGeoJSON(geom::geometry)::jsonb AS geojson
           FROM road_segments
           ORDER BY id ASC`
        ),
      ]);

      const network = {
        nodes: nodesRes.rows.map((n) => ({
          id: n.id,
          label: n.intersection_label,
          lat: n.lat,
          lng: n.lng,
        })),
        segments: segmentsRes.rows.map((s) => ({
          id: s.id,
          roadName: s.road_name,
          highwayType: s.highway_type,
          isOneWay: s.is_oneway,
          forwardBearingDeg: s.forward_bearing_deg,
          lengthM: s.length_m,
          coordinates: s.geojson.coordinates,
        })),
      };

      if (!parsed.data.orderId) {
        return { network, riderContext: null };
      }

      const order = await fetchOrderById(client, parsed.data.orderId);
      if (!order) {
        return { network, riderContext: null };
      }

      const retrieval = await retrieveContextMemories(client, {
        orderId: order.id,
        currentProgressM: parsed.data.progressM,
      });

      // Contextual landmark coordinates & provenance ONLY for eligible routeCues on the active route
      const lmIds = Array.from(
        new Set(retrieval.routeCues.map((c) => c.landmarkId).filter((v): v is string => Boolean(v)))
      );
      const lmMetaMap = new Map<
        string,
        {
          lat: number;
          lng: number;
          verificationCount: number;
          status: string;
          description: string | null;
          contributorName: string | null;
        }
      >();

      if (lmIds.length > 0) {
        const lmRes = await client.query<{
          id: string;
          lat: number | null;
          lng: number | null;
          verification_count: number;
          status: string;
          raw_transcript: string | null;
          contributor_name: string | null;
        }>(
          `SELECT
             l.id, l.verification_count, l.status,
             ST_Y(l.landmark_anchor::geometry) AS lat,
             ST_X(l.landmark_anchor::geometry) AS lng,
             vc.raw_transcript,
             dp.display_name AS contributor_name
           FROM landmarks l
           LEFT JOIN voice_contributions vc ON vc.id = l.source_contribution_id
           LEFT JOIN delivery_partners dp ON dp.id = vc.contributor_partner_id
           WHERE l.id = ANY($1::uuid[]) AND l.status <> 'OUTDATED'`,
          [lmIds]
        );
        for (const r of lmRes.rows) {
          if (r.lat !== null && r.lng !== null) {
            lmMetaMap.set(r.id, {
              lat: r.lat,
              lng: r.lng,
              verificationCount: r.verification_count,
              status: r.status,
              description: r.raw_transcript,
              contributorName: r.contributor_name,
            });
          }
        }
      }

      const directionsByLandmark = new Map<string, string[]>();
      for (const rc of retrieval.routeCues) {
        if (!rc.landmarkId) continue;
        const noteText =
          typeof rc.semanticPayload?.note === 'string' && rc.semanticPayload.note.trim()
            ? rc.semanticPayload.note.trim()
            : null;
        const actionLabel =
          rc.actionType === 'TURN_RIGHT'
            ? 'Turn right'
            : rc.actionType === 'TURN_LEFT'
              ? 'Turn left'
              : rc.actionType === 'GO_STRAIGHT'
                ? 'Continue straight'
                : rc.actionType === 'U_TURN'
                  ? 'Make U-turn'
                  : 'Landmark pass-by';
        const desc = noteText ?? actionLabel;
        const list = directionsByLandmark.get(rc.landmarkId) ?? [];
        if (!list.includes(desc)) list.push(desc);
        directionsByLandmark.set(rc.landmarkId, list);
      }

      // Query maneuver/announcement coords ONLY for eligible routeCues
      const instrIds = retrieval.routeCues.map((c) => c.instructionId);
      const instrCoordMap = new Map<
        string,
        { maneuverLat: number | null; maneuverLng: number | null; announceLat: number | null; announceLng: number | null }
      >();
      if (instrIds.length > 0) {
        const icRes = await client.query<{
          id: string;
          maneuver_lat: number | null;
          maneuver_lng: number | null;
          announce_lat: number | null;
          announce_lng: number | null;
        }>(
          `SELECT
             id,
             ST_Y(maneuver_point::geometry) AS maneuver_lat,
             ST_X(maneuver_point::geometry) AS maneuver_lng,
             ST_Y(announcement_point::geometry) AS announce_lat,
             ST_X(announcement_point::geometry) AS announce_lng
           FROM route_instructions
           WHERE id = ANY($1::uuid[])`,
          [instrIds]
        );
        for (const r of icRes.rows) {
          instrCoordMap.set(r.id, {
            maneuverLat: r.maneuver_lat,
            maneuverLng: r.maneuver_lng,
            announceLat: r.announce_lat,
            announceLng: r.announce_lng,
          });
        }
      }

      // Honest reliability taxonomy labels (never auto-label single observation as verified!)
      const eligibleLandmarks = Array.from(
        new Map(
          retrieval.routeCues
            .filter((rc) => rc.landmarkId && lmMetaMap.has(rc.landmarkId))
            .map((rc) => {
              const meta = lmMetaMap.get(rc.landmarkId!)!;
              const reliabilityLabel = rc.conflictWarning
                ? 'Conflicting Information'
                : rc.landmarkStatus === 'CONFIRMED' || meta.verificationCount >= 2
                  ? 'Independently Confirmed Landmark'
                  : 'Rider-Observed Landmark (Unconfirmed)';
              return [
                rc.landmarkId!,
                {
                  landmarkId: rc.landmarkId!,
                  name: rc.landmarkName ?? 'Landmark',
                  category: rc.landmarkCategory ?? 'OTHER',
                  lat: meta.lat,
                  lng: meta.lng,
                  reliabilityState: rc.landmarkStatus ?? meta.status,
                  reliabilityLabel,
                  conflictWarning: rc.conflictWarning,
                  description: meta.description,
                  associatedDirections: directionsByLandmark.get(rc.landmarkId!) ?? [],
                  contributorName: meta.contributorName,
                  verificationCount: meta.verificationCount,
                  landmarkProgressM: rc.landmarkProgressM,
                },
              ];
            })
        ).values()
      );

      const eligibleManeuverMarkers = retrieval.routeCues
        .filter((rc) => rc.actionType !== 'LANDMARK_PASS')
        .map((rc) => {
          const pts = instrCoordMap.get(rc.instructionId);
          return {
            instructionId: rc.instructionId,
            actionType: rc.actionType,
            landmarkName: rc.landmarkName,
            incomingSegmentId: rc.incomingSegmentId,
            outgoingSegmentId: rc.outgoingSegmentId,
            maneuverLat: pts?.maneuverLat ?? null,
            maneuverLng: pts?.maneuverLng ?? null,
            announceLat: pts?.announceLat ?? null,
            announceLng: pts?.announceLng ?? null,
            reliabilityState: rc.reliabilityState,
            conflictWarning: rc.conflictWarning,
          };
        })
        .filter((m) => m.maneuverLat !== null && m.maneuverLng !== null);

      // Contextual destination entrance: strictly isolated to THIS active order's resolved address & unit
      let observedEntrance: {
        lat: number;
        lng: number;
        description: string | null;
        reliabilityState: string;
        reliabilityLabel: string;
        conflictWarning: boolean;
        unitNotes: string[];
        visualDetails?: {
          houseColour?: string | null;
          gateColour?: string | null;
          buildingType?: string | null;
          floorsCount?: number | null;
          nearbyLandmark?: string | null;
          landmarkRelation?: string | null;
          side?: string | null;
          otherFeatures?: string[];
          originalObservation?: string | null;
        };
      } | null = null;

      if (!retrieval.destinationMemoryBlocked && order.resolvedAddressId) {
        const entranceObs = retrieval.destinationCues.filter((d) => d.observationScope === 'ENTRANCE');
        const unitObs = retrieval.destinationCues.filter(
          (d) => d.observationScope === 'UNIT' && d.eligibleForDefinitiveGuidance
        );
        const primaryEntrance = entranceObs[0] ?? null;
        const anyConflict = retrieval.destinationCues.some((d) => d.conflictWarning);
        const coords =
          primaryEntrance?.entranceCoords ??
          (retrieval.buildingEntrance
            ? { lat: retrieval.buildingEntrance.lat, lng: retrieval.buildingEntrance.lng }
            : null);

        if (coords) {
          const relState = anyConflict
            ? 'CONFLICTING'
            : primaryEntrance?.reliabilityState === 'CONFIRMED' ||
                retrieval.buildingEntrance?.confidence === 'CONFIRMED'
              ? 'CONFIRMED'
              : 'UNVERIFIED';

          const reliabilityLabel = anyConflict
            ? 'Conflicting Entrance Reports'
            : relState === 'CONFIRMED'
              ? 'Independently Confirmed Entrance'
              : 'Rider-Observed Entrance (Unconfirmed)';

          const payload = primaryEntrance?.semanticPayload ?? {};
          observedEntrance = {
            lat: coords.lat,
            lng: coords.lng,
            description:
              (payload.accessNote as string | undefined) ??
              retrieval.buildingEntrance?.description ??
              null,
            reliabilityState: relState,
            reliabilityLabel,
            conflictWarning: anyConflict,
            unitNotes: unitObs
              .map((u) => u.semanticPayload?.accessNote as string | undefined)
              .filter((v): v is string => Boolean(v)),
            visualDetails: primaryEntrance
              ? {
                  houseColour: (payload.houseColour as string | null | undefined) ?? null,
                  gateColour: (payload.gateColour as string | null | undefined) ?? null,
                  buildingType: (payload.buildingType as string | null | undefined) ?? null,
                  floorsCount: (payload.floorsCount as number | null | undefined) ?? null,
                  nearbyLandmark: (payload.nearbyLandmark as string | null | undefined) ?? null,
                  landmarkRelation: (payload.landmarkRelation as string | null | undefined) ?? null,
                  side: (payload.side as string | null | undefined) ?? null,
                  otherFeatures: Array.isArray(payload.otherFeatures)
                    ? (payload.otherFeatures as string[])
                    : [],
                  originalObservation:
                    (payload.originalObservation as string | null | undefined) ?? null,
                }
              : undefined,
          };
        }
      }

      const displacementM =
        observedEntrance !== null
          ? Number(
              haversineDistanceM(order.customerPinCoords, {
                lat: observedEntrance.lat,
                lng: observedEntrance.lng,
              }).toFixed(1)
            )
          : null;

      return {
        network,
        riderContext: {
          orderId: order.id,
          externalOrderId: order.externalOrderId,
          partnerId: order.partnerId,
          status: order.status,
          resolutionBand: order.resolutionBand,
          pickupName: order.pickupName,
          pickupCoords: order.pickupCoords,
          customerPin: {
            lat: order.customerPinCoords.lat,
            lng: order.customerPinCoords.lng,
            label: 'Customer-Provided Map Pin',
          },
          observedEntrance,
          pinToEntranceDisplacementM: displacementM,
          destinationMemoryBlocked: retrieval.destinationMemoryBlocked,
          destinationMemoryBlockReason: retrieval.destinationMemoryBlockReason,
          route: order.route,
          eligibleLandmarks,
          eligibleManeuverMarkers,
        },
      };
    });

    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to build map context' },
      { status: 500 }
    );
  }
}
