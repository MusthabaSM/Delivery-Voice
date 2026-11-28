import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/db/pool';
import { listDeliveriesAndSessions } from '@/lib/delivery/lifecycle';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const partnerId = searchParams.get('partnerId') ?? undefined;

  try {
    const data = await withTransaction((client) => listDeliveriesAndSessions(client, partnerId));
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to list deliveries' },
      { status: 500 }
    );
  }
}
