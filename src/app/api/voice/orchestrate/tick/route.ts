import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import { LifecycleTransitionError } from '@/lib/delivery/lifecycle';
import { evaluateNavigationTick } from '@/lib/voice/orchestrator/decision-engine';
import { SupportedVoiceLanguageSchema } from '@/lib/voice/semantic-contract';

export const dynamic = 'force-dynamic';

const TickSchema = z.object({
  orderId: z.string().uuid(),
  partnerId: z.string().min(1).max(80),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  speedKmh: z.number().min(0).max(160),
  accuracyM: z.number().positive().max(150),
  parkedConfirmed: z.boolean().default(false),
  targetLang: SupportedVoiceLanguageSchema.optional(),
  expectedEpoch: z.number().int().positive().optional(),
  simSpeedMultiplier: z.union([z.literal(0.5), z.literal(1), z.literal(2), z.literal(4)]).optional(),
  isSeek: z.boolean().optional(),
  seekProgressM: z.number().min(0).optional(),
  interactionReason: z.enum(['PLAYBACK', 'SEEK', 'RESUME', 'START']).optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = TickSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation error', issues: parsed.error.issues },
      { status: 400 }
    );
  }

  try {
    const tick = await withTransaction((client) => evaluateNavigationTick(client, parsed.data));
    return NextResponse.json({ ok: true, tick }, { status: 200 });
  } catch (err) {
    if (err instanceof LifecycleTransitionError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    const msg = err instanceof Error ? err.message : 'Navigation orchestration failed';
    const status = msg.toLowerCase().includes('not found') ? 404 : msg.includes('belongs to') ? 403 : 422;
    return NextResponse.json({ error: msg }, { status });
  }
}
