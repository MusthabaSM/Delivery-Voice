import { NextResponse } from 'next/server';
import { z } from 'zod';
import { EspeakInputError, synthesizeEspeakWav } from '@/lib/speech/tts-espeak';

export const dynamic = 'force-dynamic';

const TtsRequestSchema = z.object({
  lang: z.enum(['en', 'ta', 'hi']),
  text: z.string().min(1).max(300),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = TtsRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation error', issues: parsed.error.issues },
      { status: 400 }
    );
  }

  try {
    const { wavBuffer, meta } = await synthesizeEspeakWav(parsed.data.lang, parsed.data.text);
    return new NextResponse(new Uint8Array(wavBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'audio/wav',
        'Content-Length': String(wavBuffer.length),
        'Cache-Control': 'no-store',
        'X-TTS-Provider': 'espeak-ng',
        'X-Audio-Sample-Rate': String(meta.sampleRate),
        'X-Audio-Duration-Seconds': meta.durationSeconds.toFixed(3),
      },
    });
  } catch (err) {
    if (err instanceof EspeakInputError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'eSpeak NG execution failed' },
      { status: 500 }
    );
  }
}
