import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import {
  applyLifecycleEvent,
  assignExternalOrder,
  LifecycleTransitionError,
} from '@/lib/delivery/lifecycle';

export const dynamic = 'force-dynamic';

const OrderAssignedSchema = z.object({
  eventType: z.literal('ORDER_ASSIGNED'),
  platformName: z.string().min(1).max(80),
  externalOrderId: z.string().min(1).max(120),
  partnerId: z.string().min(1).max(80),
  pickupName: z.string().min(1).max(200),
  pickupLat: z.number().min(-90).max(90),
  pickupLng: z.number().min(-180).max(180),
  rawAddressText: z.string().min(3).max(400),
  rawUnitText: z.string().max(80).nullable().optional(),
  pinLat: z.number().min(-90).max(90),
  pinLng: z.number().min(-180).max(180),
  externalAddressKey: z.string().max(120).nullable().optional(),
});

const OrderTransitionSchema = z.object({
  eventType: z.enum([
    'PICKUP_STARTED',
    'PICKUP_ARRIVED',
    'ITEM_COLLECTED',
    'STOP_ACTIVATED',
    'DESTINATION_ARRIVED',
    'DELIVERY_COMPLETED',
    'DELIVERY_FAILED',
    'ORDER_CANCELLED',
  ]),
  orderId: z.string().uuid(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const DeliveryEventSchema = z.discriminatedUnion('eventType', [
  OrderAssignedSchema,
  OrderTransitionSchema,
]);

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = DeliveryEventSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation error', issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const order = await withTransaction(async (client) => {
      if (parsed.data.eventType === 'ORDER_ASSIGNED') {
        const { eventType: _ignore, ...orderInput } = parsed.data;
        return assignExternalOrder(client, orderInput);
      }
      return applyLifecycleEvent(client, {
        orderId: parsed.data.orderId,
        eventType: parsed.data.eventType,
        payload: parsed.data.payload,
      });
    });

    return NextResponse.json(
      { ok: true, order },
      { status: parsed.data.eventType === 'ORDER_ASSIGNED' ? 201 : 200 }
    );
  } catch (err) {
    if (err instanceof LifecycleTransitionError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lifecycle transition failed' },
      { status: 500 }
    );
  }
}
