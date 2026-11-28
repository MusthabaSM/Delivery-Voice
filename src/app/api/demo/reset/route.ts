import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db/pool';
import { resetAndReseedDemoDatabase } from '@/lib/demo/baseline-seed';
import { verifyDemoResetPermission } from '@/lib/demo/reset-guard';

export const dynamic = 'force-dynamic';

export async function POST() {
  try {
    const result = await withTransaction(async (client) => {
      const guard = await verifyDemoResetPermission(client);
      if (!guard.allowed) {
        return { allowed: false as const, reason: guard.reason };
      }
      const counts = await resetAndReseedDemoDatabase(client);
      return { allowed: true as const, counts };
    });

    if (!result.allowed) {
      return NextResponse.json(
        { ok: false, error: result.reason },
        { status: 403 }
      );
    }

    return NextResponse.json({
      ok: true,
      counts: result.counts,
      resetAt: new Date().toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Demo reset failed',
      },
      { status: 500 }
    );
  }
}
