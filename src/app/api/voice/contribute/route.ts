import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withTransaction } from '@/lib/db/pool';
import { ContributionRejectedError } from '@/lib/memory/contribution';
import { CaptureSessionError } from '@/lib/voice/capture-session';
import { runVoiceContributionPipeline } from '@/lib/voice/contribution-pipeline';
import { SupportedVoiceLanguageSchema } from '@/lib/voice/semantic-contract';

export const dynamic = 'force-dynamic';

const PipelineContributeSchema = z.object({
  captureId: z.string().uuid(),
  partnerId: z.string().min(1).max(80),
  orderId: z.string().uuid(),
  sourceType: z
    .enum(['WISPR_FLOW_DICTATION', 'WEB_SPEECH_API', 'SIMULATED_STRUCTURED_FIXTURE'])
    .default('WISPR_FLOW_DICTATION'),
  rawTranscript: z.string().min(1).max(600),
  languageHint: SupportedVoiceLanguageSchema.optional(),
  nluMode: z.enum(['auto', 'deterministic', 'gemini']).optional(),
  currentLat: z.number().min(-90).max(90).optional(),
  currentLng: z.number().min(-180).max(180).optional(),
  currentAccuracyM: z.number().positive().max(100).optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = PipelineContributeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation error', issues: parsed.error.issues },
      { status: 400 }
    );
  }

  try {
    const result = await withTransaction((client) =>
      runVoiceContributionPipeline(client, parsed.data)
    );
    const status = result.status === 'NEEDS_CLARIFICATION' ? 200 : 201;
    return NextResponse.json({ ok: true, ...result }, { status });
  } catch (err) {
    if (err instanceof CaptureSessionError || err instanceof ContributionRejectedError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    const maybeStatus = (err as { statusCode?: number })?.statusCode;
    if (typeof maybeStatus === 'number' && maybeStatus >= 400 && maybeStatus < 500) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Request rejected' },
        { status: maybeStatus }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Voice contribution pipeline failed' },
      { status: 500 }
    );
  }
}
