import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import {
  MemoryValidationError,
  validateMemoryObservation,
} from '@/lib/memory/validation';

export const dynamic = 'force-dynamic';

const ValidateMemorySchema = z.object({
  targetType: z.enum(['LANDMARK', 'ROUTE_INSTRUCTION', 'DESTINATION_OBSERVATION', 'ENTRANCE']),
  targetId: z.string().uuid(),
  validatorPartnerId: z.string().min(1).max(80),
  verdict: z.enum(['CONFIRM', 'CONFLICT', 'MARK_OUTDATED']),
  notes: z.string().max(300).nullable().optional(),
  competingNote: z.string().max(300).nullable().optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = ValidateMemorySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation error', issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const result = await withTransaction((client) => validateMemoryObservation(client, parsed.data));
    return NextResponse.json({ ok: true, ...result }, { status: 201 });
  } catch (err) {
    if (err instanceof MemoryValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Memory validation failed' },
      { status: 500 }
    );
  }
}
