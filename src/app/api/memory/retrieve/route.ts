import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import { retrieveContextMemories } from '@/lib/geo/retrieval/context-retrieval';

export const dynamic = 'force-dynamic';

const RetrieveSchema = z.object({
  orderId: z.string().uuid(),
  currentProgressM: z.number().min(0).optional(),
  bearingToleranceDeg: z.number().min(5).max(120).optional(),
  upcomingOnly: z.boolean().optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = RetrieveSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation error', issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const result = await withTransaction((client) => retrieveContextMemories(client, parsed.data));
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Context retrieval failed' },
      { status: 500 }
    );
  }
}
