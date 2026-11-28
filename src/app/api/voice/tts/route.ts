import { NextResponse } from 'next/server';
import { z } from 'zod';
import { EspeakInputError } from '@/lib/speech/tts-espeak';
import { SupportedVoiceLanguageSchema } from '@/lib/voice/semantic-contract';
import { synthesizeRoutedTts } from '@/lib/voice/tts/router';
import { SarvamTtsError } from '@/lib/voice/tts/sarvam-tts';

export const dynamic = 'force-dynamic';

const RoutedTtsSchema = z.object({
  lang: SupportedVoiceLanguageSchema,
  text: z.string().min(1).max(300),
  requestedProvider: z.enum(['auto', 'sarvam', 'espeak']).optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = RoutedTtsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation error', issues: parsed.error.issues },
      { status: 400 }
    );
  }

  try {
    const out = await synthesizeRoutedTts(parsed.data);
    return new NextResponse(new Uint8Array(out.wavBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'audio/wav',
        'Content-Length': String(out.wavBuffer.length),
        'Cache-Control': 'no-store',
        'X-TTS-Provider': out.provider,
        'X-TTS-Fallback-Used': String(out.fallbackUsed),
        'X-TTS-Fallback-Reason': out.fallbackReason ?? '',
        'X-Audio-Sample-Rate': String(out.sampleRate),
        'X-Audio-Duration-Seconds': out.durationSeconds.toFixed(3),
      },
    });
  } catch (err) {
    if (err instanceof SarvamTtsError || err instanceof EspeakInputError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'TTS routing failed' },
      { status: 500 }
    );
  }
}
