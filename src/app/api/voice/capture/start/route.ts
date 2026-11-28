import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import { CaptureSessionError, startServerVoiceCapture } from '@/lib/voice/capture-session';

export const dynamic = 'force-dynamic';

const StartCaptureSchema = z.object({
  partnerId: z.string().min(1).max(80),
  orderId: z.string().uuid(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().positive().max(100),
  bearingDeg: z.number().min(0).max(360).default(0),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = StartCaptureSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation error', issues: parsed.error.issues },
      { status: 400 }
    );
  }

  try {
    const capture = await withTransaction((client) => startServerVoiceCapture(client, parsed.data));
    return NextResponse.json({ ok: true, capture }, { status: 201 });
  } catch (err) {
    if (err instanceof CaptureSessionError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to start voice capture session' },
      { status: 500 }
    );
  }
}
