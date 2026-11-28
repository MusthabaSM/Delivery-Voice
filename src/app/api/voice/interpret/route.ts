import { NextResponse } from 'next/server';
import { z } from 'zod';
import { interpretVoiceTranscript } from '@/lib/voice/nlu/gemini-nlu';

export const dynamic = 'force-dynamic';

const InterpretSchema = z.object({
  transcript: z.string().min(1).max(600),
  mode: z.enum(['auto', 'deterministic', 'gemini']).optional(),
  routeHint: z
    .object({
      activeSegments: z.array(z.string()).default([]),
      upcomingJunctions: z.array(z.string()).default([]),
      resolvedAddressLabel: z.string().nullable().optional(),
    })
    .optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = InterpretSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation error', issues: parsed.error.issues },
      { status: 400 }
    );
  }

  const interpretation = await interpretVoiceTranscript({
    transcript: parsed.data.transcript,
    mode: parsed.data.mode,
    routeHint: parsed.data.routeHint,
  });

  return NextResponse.json({ ok: true, interpretation }, { status: 200 });
}
