import { z } from 'zod';
import { interpretDeterministic } from '@/lib/voice/nlu/deterministic-nlu';
import {
  SemanticObservationSchema,
  verifyGroundedInTranscript,
  type VoiceInterpretationResult,
} from '@/lib/voice/semantic-contract';

const GeminiRawPayloadSchema = z.object({
  detectedLanguage: z.enum(['en', 'ta', 'hi', 'tanglish', 'hinglish', 'mixed']),
  confidence: z.number().min(0).max(1),
  observations: z.array(SemanticObservationSchema).min(1),
});

export interface ActiveRouteContextHint {
  activeSegments: string[];
  upcomingJunctions: string[];
  resolvedAddressLabel?: string | null;
}

export type NluModeOption = 'auto' | 'deterministic' | 'gemini';

const GEMINI_TIMEOUT_MS = 6000;

export async function interpretWithGeminiOnly(
  rawTranscript: string,
  routeHint?: ActiveRouteContextHint,
  fetchImpl: typeof fetch = fetch
): Promise<VoiceInterpretationResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured.');
  }
  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';

  const systemPrompt = [
    'You extract structured geographical delivery observations from rider speech transcripts (English, Tamil, Hindi, Tanglish, Hinglish).',
    'STRICT ANTI-HALLUCINATION RULES:',
    '1. Every landmarkName, evidenceSpan, colour, or unit must come verbatim or by direct transliteration from the transcript.',
    '2. NEVER invent road names, landmark names, or directions not stated by the rider.',
    '3. Negated directions (e.g., "Don\'t turn right; turn left") must ONLY emit the positive turn ("TURN_LEFT").',
    '4. Distinguish PROXIMAL_LANDMARK (rider is here now) vs REMOTE_LANDMARK (ahead / two streets away / at next junction).',
    '5. Compound utterances (e.g., proximal landmark + future turn) must emit multiple observations.',
    'Return ONLY JSON matching: { detectedLanguage, confidence, observations: [...] }.',
  ].join('\n');

  const userPrompt = JSON.stringify({
    transcript: rawTranscript,
    activeRouteContext: routeHint ?? null,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;

    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Gemini API HTTP ${res.status}`);
    }

    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      throw new Error('Gemini API returned empty candidate text.');
    }

    const parsedJson = JSON.parse(rawText) as unknown;
    const validated = GeminiRawPayloadSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw new Error(`Gemini output failed Zod schema: ${validated.error.message}`);
    }

    const result: VoiceInterpretationResult = {
      rawTranscript,
      detectedLanguage: validated.data.detectedLanguage,
      nluProvider: 'gemini',
      fallbackUsed: false,
      fallbackReason: null,
      confidence: validated.data.confidence,
      observations: validated.data.observations,
    };

    const grounding = verifyGroundedInTranscript(rawTranscript, result);
    if (!grounding.valid) {
      throw new Error(`Gemini grounding check failed: ${grounding.reason}`);
    }

    return result;
  } finally {
    clearTimeout(timer);
  }
}

export async function interpretVoiceTranscript(params: {
  transcript: string;
  mode?: NluModeOption;
  routeHint?: ActiveRouteContextHint;
  fetchImpl?: typeof fetch;
}): Promise<VoiceInterpretationResult> {
  const mode = params.mode ?? 'auto';
  const hasKey = Boolean(process.env.GEMINI_API_KEY?.trim());

  if (mode === 'deterministic' || (mode === 'auto' && !hasKey)) {
    return interpretDeterministic(params.transcript);
  }

  try {
    return await interpretWithGeminiOnly(
      params.transcript,
      params.routeHint,
      params.fetchImpl
    );
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Gemini interpretation error';
    const fallback = interpretDeterministic(params.transcript);
    return {
      ...fallback,
      nluProvider: 'gemini_fallback_deterministic',
      fallbackUsed: true,
      fallbackReason: reason,
    };
  }
}
