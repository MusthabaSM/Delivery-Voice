import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import { undoLastContribution } from '@/lib/memory/contribution';

export const dynamic = 'force-dynamic';

const UndoContributionSchema = z.object({
  partnerId: z.string().min(1).max(80),
  contributionId: z.string().uuid().optional().nullable(),
  orderId: z.string().uuid().optional().nullable(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = UndoContributionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation error', issues: parsed.error.issues },
      { status: 400 }
    );
  }

  try {
    const result = await withTransaction((client) => undoLastContribution(client, parsed.data));
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to undo contribution' },
      { status: 500 }
    );
  }
}
