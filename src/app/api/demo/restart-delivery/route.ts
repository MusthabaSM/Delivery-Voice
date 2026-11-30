import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import { LifecycleTransitionError } from '@/lib/delivery/lifecycle';
import { DemoReplayError, restartDemoDelivery } from '@/lib/demo/replay';

export const dynamic = 'force-dynamic';

const RestartDeliverySchema = z.object({
  orderId: z.string().uuid(),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = RestartDeliverySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid restart-delivery payload.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const result = await withTransaction((client) =>
      restartDemoDelivery(client, { orderId: parsed.data.orderId })
    );

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof DemoReplayError || err instanceof LifecycleTransitionError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    const message = err instanceof Error ? err.message : 'Unknown restart delivery error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
