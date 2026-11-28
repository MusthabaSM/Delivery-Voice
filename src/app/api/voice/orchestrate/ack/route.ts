import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import { acknowledgeCuePlaybackLifecycle } from '@/lib/voice/orchestrator/decision-engine';

export const dynamic = 'force-dynamic';

const AckSchema = z.object({
  orderId: z.string().uuid(),
  cueKey: z.string().min(1).max(200),
  outcome: z.enum([
    'QUEUED',
    'PLAYING',
    'SPOKEN',
    'FAILED',
    'CANCELLED',
    'TEXT_ONLY',
    'BLOCKED_AUTOPLAY',
    'EXPIRED',
  ]),
  progressM: z.number().min(0),
  failureReason: z.string().max(300).nullable().optional(),
  expectedEpoch: z.number().int().positive().optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = AckSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation error', issues: parsed.error.issues },
      { status: 400 }
    );
  }

  const res = await withTransaction((client) => acknowledgeCuePlaybackLifecycle(client, parsed.data));
  return NextResponse.json({ ok: !res.skippedStale, skippedStale: res.skippedStale }, { status: 200 });
}
