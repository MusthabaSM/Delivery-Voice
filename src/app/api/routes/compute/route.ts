import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import {
  DemoRoadNetworkRoutingProvider,
  RouteNotConnectedError,
} from '@/lib/geo/routing/provider';

export const dynamic = 'force-dynamic';

const ComputeRouteSchema = z.object({
  origin: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  destination: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = ComputeRouteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation error', issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const router = new DemoRoadNetworkRoutingProvider();
    const route = await withTransaction((client) =>
      router.computeRoute(client, parsed.data.origin, parsed.data.destination)
    );
    return NextResponse.json(route);
  } catch (err) {
    if (err instanceof RouteNotConnectedError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Route computation failed' },
      { status: 500 }
    );
  }
}
