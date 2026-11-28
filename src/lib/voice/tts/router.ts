import { synthesizeEspeakWav, type EspeakLang } from '@/lib/speech/tts-espeak';
import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';
import {
  isSarvamConfigured,
  SarvamTtsError,
  synthesizeWithSarvamAi,
} from '@/lib/voice/tts/sarvam-tts';

export type RequestedTtsProvider = 'auto' | 'sarvam' | 'espeak';

function mapToStrictEspeakLang(lang: SupportedVoiceLanguage): EspeakLang | null {
  // Never silently substitute an unrelated language (e.g. never serve English for Tamil script).
  if (lang === 'en') return 'en';
  if (lang === 'ta') return 'ta';
  if (lang === 'hi') return 'hi';
  // Tanglish/Hinglish are Romanized Indian English phonetics
  if (lang === 'tanglish' || lang === 'hinglish') return 'en';
  return null;
}

export interface RoutedTtsResult {
  wavBuffer: Buffer;
  provider: 'sarvam-ai' | 'espeak-ng';
  fallbackUsed: boolean;
  fallbackReason: string | null;
  sampleRate: number;
  durationSeconds: number;
  language: SupportedVoiceLanguage;
}

export async function synthesizeRoutedTts(params: {
  lang: SupportedVoiceLanguage;
  text: string;
  requestedProvider?: RequestedTtsProvider;
  fetchImpl?: typeof fetch;
}): Promise<RoutedTtsResult> {
  const provider = params.requestedProvider ?? 'auto';

  if (provider === 'sarvam') {
    const out = await synthesizeWithSarvamAi(params.lang, params.text, params.fetchImpl);
    return {
      wavBuffer: out.wavBuffer,
      provider: 'sarvam-ai',
      fallbackUsed: false,
      fallbackReason: null,
      sampleRate: out.sampleRate,
      durationSeconds: out.durationSeconds,
      language: params.lang,
    };
  }

  let fallbackReason: string | null = null;
  if (provider === 'auto' && isSarvamConfigured()) {
    try {
      const out = await synthesizeWithSarvamAi(params.lang, params.text, params.fetchImpl);
      return {
        wavBuffer: out.wavBuffer,
        provider: 'sarvam-ai',
        fallbackUsed: false,
        fallbackReason: null,
        sampleRate: out.sampleRate,
        durationSeconds: out.durationSeconds,
        language: params.lang,
      };
    } catch (err) {
      fallbackReason = err instanceof SarvamTtsError ? err.message : 'Sarvam AI TTS failed; fell back to eSpeak NG.';
    }
  } else if (provider === 'auto') {
    fallbackReason = 'SARVAM_API_KEY unconfigured (Keyless Evaluation Mode)';
  }

  const espeakLang = mapToStrictEspeakLang(params.lang);
  if (!espeakLang) {
    throw new SarvamTtsError(`No TTS voice mapping available for "${params.lang}".`, 422);
  }

  const { wavBuffer, meta } = await synthesizeEspeakWav(espeakLang, params.text);
  return {
    wavBuffer,
    provider: 'espeak-ng',
    fallbackUsed: provider === 'auto' && isSarvamConfigured(),
    fallbackReason,
    sampleRate: meta.sampleRate,
    durationSeconds: meta.durationSeconds,
    language: params.lang,
  };
}
