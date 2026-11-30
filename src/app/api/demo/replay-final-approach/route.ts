import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import { LifecycleTransitionError } from '@/lib/delivery/lifecycle';
import { DemoReplayError, replayFinalApproach } from '@/lib/demo/replay';

export const dynamic = 'force-dynamic';

const ReplayFinalApproachSchema = z.object({
  orderId: z.string().uuid(),
  metersBeforeDestination: z.number().min(10).max(400).optional(),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = ReplayFinalApproachSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid replay-final-approach payload.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const result = await withTransaction((client) =>
      replayFinalApproach(client, {
        orderId: parsed.data.orderId,
        metersBeforeDestination: parsed.data.metersBeforeDestination,
      })
    );

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof DemoReplayError || err instanceof LifecycleTransitionError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    const message = err instanceof Error ? err.message : 'Unknown replay final approach error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
