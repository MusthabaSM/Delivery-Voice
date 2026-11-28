import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import {
  contributeSharedMemory,
  ContributionRejectedError,
} from '@/lib/memory/contribution';

export const dynamic = 'force-dynamic';

const ContributeSchema = z.object({
  partnerId: z.string().min(1).max(80),
  orderId: z.string().uuid(),
  sourceType: z
    .enum(['SIMULATED_STRUCTURED_FIXTURE', 'WISPR_FLOW_DICTATION', 'WEB_SPEECH_API'])
    .default('SIMULATED_STRUCTURED_FIXTURE'),
  rawTranscript: z.string().min(1).max(500),
  language: z.enum(['en', 'ta', 'hi', 'tanglish', 'hinglish']).default('en'),
  idempotencyKey: z.string().max(120).nullable().optional(),
  captureSnapshot: z.object({
    capturedAt: z.string().min(1),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z.number().positive(),
    bearingDeg: z.number().min(0).max(360),
    segmentId: z.string().max(80).nullable().optional(),
    routeProgressM: z.number().min(0).nullable().optional(),
  }),
  landmark: z
    .object({
      canonicalName: z.string().min(1).max(150),
      category: z.enum(['MEDICAL', 'SHOP', 'TEMPLE', 'JUNCTION', 'GATE', 'HAZARD', 'OTHER']),
      spatialBinding: z.enum(['PROXIMAL', 'REMOTE_UNBOUND']),
      remoteOffsetHint: z.string().max(160).nullable().optional(),
      anchorLat: z.number().min(-90).max(90).nullable().optional(),
      anchorLng: z.number().min(-180).max(180).nullable().optional(),
    })
    .nullable()
    .optional(),
  routeInstructions: z
    .array(
      z.object({
        incomingSegmentId: z.string().min(1).max(80),
        outgoingSegmentId: z.string().max(80).nullable().optional(),
        traversalDirection: z.enum(['forward', 'reversed']).optional(),
        actionType: z.enum([
          'LANDMARK_PASS',
          'TURN_LEFT',
          'TURN_RIGHT',
          'GO_STRAIGHT',
          'WATCH_HAZARD',
          'LANDMARK_NOTE',
        ]),
        relativeSide: z.enum(['LEFT', 'RIGHT', 'OPPOSITE', 'CENTER']).nullable().optional(),
        travelBearingDeg: z.number().min(0).max(360).optional(),
        maneuverLat: z.number().min(-90).max(90).optional(),
        maneuverLng: z.number().min(-180).max(180).optional(),
        announcementLat: z.number().min(-90).max(90).optional(),
        announcementLng: z.number().min(-180).max(180).optional(),
        triggerOffsetM: z.number().positive().max(300).optional(),
        note: z.string().max(300).nullable().optional(),
      })
    )
    .optional(),
  destinationObservations: z
    .array(
      z.object({
        observationScope: z.enum(['ENTRANCE', 'UNIT', 'ACCESS_CONSTRAINT']),
        entranceLat: z.number().min(-90).max(90).optional(),
        entranceLng: z.number().min(-180).max(180).optional(),
        houseColour: z.string().max(60).nullable().optional(),
        gateColour: z.string().max(60).nullable().optional(),
        side: z.enum(['LEFT', 'RIGHT', 'OPPOSITE', 'CENTER']).nullable().optional(),
        floorHint: z.string().max(80).nullable().optional(),
        accessNote: z.string().min(1).max(300),
      })
    )
    .optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = ContributeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation error', issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const result = await withTransaction((client) => contributeSharedMemory(client, parsed.data));
    return NextResponse.json({ ok: true, ...result }, { status: result.deduplicated ? 200 : 201 });
  } catch (err) {
    if (err instanceof ContributionRejectedError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Memory contribution failed' },
      { status: 500 }
    );
  }
}
