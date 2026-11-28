import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveAddress } from '@/lib/address/resolver';
import { withTransaction } from '@/lib/db/pool';

export const dynamic = 'force-dynamic';

const ResolveAddressBodySchema = z.object({
  rawAddressText: z.string().min(3).max(400),
  unitText: z.string().max(80).nullable().optional(),
  pinLat: z.number().min(-90).max(90),
  pinLng: z.number().min(-180).max(180),
  platformName: z.string().min(1).max(80).optional(),
  externalAddressKey: z.string().max(120).nullable().optional(),
  persistUnitIfMatched: z.boolean().optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = ResolveAddressBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation error', issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const result = await withTransaction((client) => resolveAddress(client, parsed.data));
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Address resolution failed' },
      { status: 500 }
    );
  }
}
