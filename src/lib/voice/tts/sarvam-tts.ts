import { finalizeAndInspectWav } from '@/lib/speech/tts-espeak';
import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';

const SARVAM_LANG_MAP: Record<SupportedVoiceLanguage, string> = {
  en: 'en-IN',
  ta: 'ta-IN',
  hi: 'hi-IN',
  tanglish: 'ta-IN',
  hinglish: 'hi-IN',
};

const SARVAM_TIMEOUT_MS = 6000;

export class SarvamTtsError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function isSarvamConfigured(): boolean {
  return Boolean(process.env.SARVAM_API_KEY?.trim());
}

export async function synthesizeWithSarvamAi(
  lang: SupportedVoiceLanguage,
  text: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ wavBuffer: Buffer; sampleRate: number; durationSeconds: number; model: string }> {
  const apiKey = process.env.SARVAM_API_KEY?.trim();
  if (!apiKey) {
    throw new SarvamTtsError('SARVAM_API_KEY is not configured.', 424);
  }

  const model = process.env.SARVAM_TTS_MODEL?.trim() || 'bulbul:v3';
  const speaker = process.env.SARVAM_TTS_SPEAKER?.trim() || 'shubh';
  const targetLang = SARVAM_LANG_MAP[lang];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SARVAM_TIMEOUT_MS);

  try {
    const res = await fetchImpl('https://api.sarvam.ai/text-to-speech', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': apiKey,
      },
      body: JSON.stringify({
        inputs: [text],
        target_language_code: targetLang,
        model,
        speaker,
        speech_sample_rate: 22050,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new SarvamTtsError(`Sarvam AI TTS HTTP ${res.status}`, res.status >= 500 ? 502 : res.status);
    }

    const payload = (await res.json()) as { audios?: string[] };
    const b64 = payload.audios?.[0];
    if (!b64) {
      throw new SarvamTtsError('Sarvam AI TTS returned no audio payload.', 502);
    }

    const raw = Buffer.from(b64, 'base64');
    const { wavBuffer, meta } = finalizeAndInspectWav(raw);
    return {
      wavBuffer,
      sampleRate: meta.sampleRate,
      durationSeconds: meta.durationSeconds,
      model,
    };
  } finally {
    clearTimeout(timer);
  }
}
