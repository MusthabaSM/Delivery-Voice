import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import { LifecycleTransitionError, updatePartnerSessionState } from '@/lib/delivery/lifecycle';

export const dynamic = 'force-dynamic';

const SessionUpdateSchema = z.object({
  partnerId: z.string().min(1).max(80),
  safetyState: z.enum(['MOVING', 'STOPPED_IN_TRAFFIC', 'SAFELY_PARKED']),
  speedKmh: z.number().min(0).max(200),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  bearingDeg: z.number().min(0).max(360).optional(),
  segmentId: z.string().max(80).nullable().optional(),
  routeProgressM: z.number().min(0).optional(),
  preferredLanguage: z.enum(['en', 'ta', 'hi', 'tanglish', 'hinglish']).optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = SessionUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation error', issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const session = await withTransaction((client) => updatePartnerSessionState(client, parsed.data));
    return NextResponse.json({ ok: true, session });
  } catch (err) {
    if (err instanceof LifecycleTransitionError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to update session state' },
      { status: 500 }
    );
  }
}
