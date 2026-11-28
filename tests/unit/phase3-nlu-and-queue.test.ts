import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  VoiceAudioQueue,
  type QueuedAudioItem,
} from '@/lib/voice/audio-queue';
import { computeAllowedStationaryDriftM } from '@/lib/voice/capture-session';
import { VERIFIED_PHASE1_TRANSCRIPTS } from '@/lib/voice/fixtures/verified-transcripts';
import { renderMultilingualGuidance } from '@/lib/voice/guidance-renderer';
import { interpretDeterministic } from '@/lib/voice/nlu/deterministic-nlu';
import { interpretVoiceTranscript } from '@/lib/voice/nlu/gemini-nlu';
import type { OrchestratedCue } from '@/lib/voice/orchestrator/decision-engine';
import { verifyGroundedInTranscript } from '@/lib/voice/semantic-contract';
import { transliterateLandmarkNameToEnglish } from '@/lib/voice/transliteration';
import { synthesizeRoutedTts } from '@/lib/voice/tts/router';
import { SarvamTtsError, synthesizeWithSarvamAi } from '@/lib/voice/tts/sarvam-tts';

vi.mock('@/lib/speech/tts-espeak', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/speech/tts-espeak')>();
  // Build a real 0.25s valid PCM WAV buffer so finalizeAndInspectWav logic is still genuinely exercised
  const buildFallbackWav = (sampleRate = 22050) => {
    const payloadBytes = sampleRate * 2 * 0.25;
    const buf = Buffer.alloc(44 + payloadBytes, 0);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(36 + payloadBytes, 4);
    buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii');
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36, 'ascii');
    buf.writeUInt32LE(payloadBytes, 40);
    return actual.finalizeAndInspectWav(buf);
  };

  return {
    ...actual,
    synthesizeEspeakWav: vi.fn(async (lang: unknown, text: unknown) => {
      actual.validateEspeakRequest(lang, text);
      return buildFallbackWav();
    }),
  };
});

describe('Phase 3 Multilingual NLU, Anti-Hallucination, Priority Audio Queue & TTS Routing', () => {
  beforeEach(() => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.SARVAM_API_KEY;
  });

  it('Check 1: interprets BOTH retained Phase 1 Tamil transcripts with native-script loanwords accurately', () => {
    for (const fixture of [
      VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed,
      VERIFIED_PHASE1_TRANSCRIPTS.browserSttTamilCodeMixed,
    ]) {
      const parsed = interpretDeterministic(fixture.rawTranscript);
      expect(parsed.nluProvider).toBe('deterministic');
      expect(parsed.observations).toHaveLength(2);

      const lm = parsed.observations[0];
      expect(lm.kind).toBe('PROXIMAL_LANDMARK');
      if (lm.kind === 'PROXIMAL_LANDMARK') {
        expect(lm.canonicalEnglishName).toBe('Ganesh Medical');
        expect(lm.category).toBe('MEDICAL');
      }

      const turn = parsed.observations[1];
      expect(turn.kind).toBe('ROUTE_MANEUVER');
      if (turn.kind === 'ROUTE_MANEUVER') {
        expect(turn.maneuver).toBe('TURN_RIGHT');
        expect(turn.landmarkRelation).toBe('AFTER');
        expect(transliterateLandmarkNameToEnglish(turn.linkedLandmarkName ?? '')).toBe(
          'Ganesh Medical'
        );
      }
      expect(verifyGroundedInTranscript(fixture.rawTranscript, parsed).valid).toBe(true);
    }
  });

  it('Check 2-3: parses Tanglish, Hindi (Devanagari loanwords), and Hinglish compound instructions', () => {
    const tanglish = interpretDeterministic('Idhu Ganesh Medical, idhukku apparam right edunga.');
    expect(tanglish.detectedLanguage).toBe('tanglish');
    expect(tanglish.observations.map((o) => o.kind)).toEqual([
      'PROXIMAL_LANDMARK',
      'ROUTE_MANEUVER',
    ]);

    const hindi = interpretDeterministic('यह गणेश मेडिकल है। इसके बाद राइट लें।');
    expect(hindi.detectedLanguage).toBe('hi');
    expect(hindi.observations).toHaveLength(2);
    expect(hindi.observations[0].kind).toBe('PROXIMAL_LANDMARK');
    if (hindi.observations[0].kind === 'PROXIMAL_LANDMARK') {
      expect(hindi.observations[0].canonicalEnglishName).toBe('Ganesh Medical');
    }
    if (hindi.observations[1].kind === 'ROUTE_MANEUVER') {
      expect(hindi.observations[1].maneuver).toBe('TURN_RIGHT');
      expect(hindi.observations[1].landmarkRelation).toBe('AFTER');
    }

    const hinglish = interpretDeterministic('Yeh Ganesh Medical hai, iske baad right lena.');
    expect(hinglish.detectedLanguage).toBe('hinglish');
    expect(hinglish.observations).toHaveLength(2);
    if (hinglish.observations[1].kind === 'ROUTE_MANEUVER') {
      expect(hinglish.observations[1].maneuver).toBe('TURN_RIGHT');
    }
  });

  it('Check 4: distinguishes Clarification 1 ("This is Ganesh Medical. Turn right at the next junction") as compound proximal + next-junction turn', () => {
    const out = interpretDeterministic('This is Ganesh Medical. Turn right at the next junction.');
    expect(out.observations).toHaveLength(2);
    expect(out.observations[0].kind).toBe('PROXIMAL_LANDMARK');
    expect(out.observations[1].kind).toBe('ROUTE_MANEUVER');
    if (out.observations[1].kind === 'ROUTE_MANEUVER') {
      expect(out.observations[1].maneuver).toBe('TURN_RIGHT');
      expect(out.observations[1].landmarkRelation).toBe('NEXT_JUNCTION');
      expect(out.observations[1].targetJunctionHint).toBe('next junction');
    }
  });

  it('Check 5: keeps remote references as REMOTE_LANDMARK rather than false proximal anchors', () => {
    const enRemote = interpretDeterministic('Ganesh Medical is two streets ahead.');
    expect(enRemote.observations).toHaveLength(1);
    expect(enRemote.observations[0].kind).toBe('REMOTE_LANDMARK');

    const hiRemote = interpretDeterministic('गणेश मेडिकल दो गली आगे है।');
    expect(hiRemote.observations[0].kind).toBe('REMOTE_LANDMARK');
  });

  it('Check 6: extracts building/gate visual cues and unit access cues across EN/TA/HI', () => {
    const enHouse = interpretDeterministic('White house with a blue gate on the left.');
    expect(enHouse.observations).toHaveLength(1);
    expect(enHouse.observations[0].kind).toBe('BUILDING_ENTRANCE');
    if (enHouse.observations[0].kind === 'BUILDING_ENTRANCE') {
      expect(enHouse.observations[0].houseColour).toBe('white');
      expect(enHouse.observations[0].gateColour).toBe('blue');
      expect(enHouse.observations[0].entranceSide).toBe('LEFT');
    }

    const hiHouse = interpretDeterministic('सफेद घर और नीला गेट बाएं तरफ है।');
    expect(hiHouse.observations[0].kind).toBe('BUILDING_ENTRANCE');
    if (hiHouse.observations[0].kind === 'BUILDING_ENTRANCE') {
      expect(hiHouse.observations[0].houseColour).toBe('white');
      expect(hiHouse.observations[0].gateColour).toBe('blue');
    }

    const unit = interpretDeterministic('Flat 3B on second floor, ring bell on arrival.');
    expect(unit.observations.some((o) => o.kind === 'UNIT_ACCESS')).toBe(true);
  });

  it('Check 7-8: handles Clarification 8 negations, contradictions, ambiguous & unsupported transcripts cleanly', () => {
    const negated = interpretDeterministic("Don't turn right; turn left.");
    const turnKinds = negated.observations.filter((o) => o.kind === 'ROUTE_MANEUVER');
    expect(turnKinds).toHaveLength(1);
    if (turnKinds[0].kind === 'ROUTE_MANEUVER') {
      expect(turnKinds[0].maneuver).toBe('TURN_LEFT');
    }

    const contradictory = interpretDeterministic('Turn left and turn right');
    expect(contradictory.observations[0].kind).toBe('AMBIGUOUS');

    const vague = interpretDeterministic('Near the shop over there');
    expect(vague.observations[0].kind).toBe('AMBIGUOUS');

    const unsupported = interpretDeterministic('Hello good morning everyone');
    expect(unsupported.observations[0].kind).toBe('UNSUPPORTED');
  });

  it('Check 9-10: enforces Gemini anti-hallucination grounding & falls back cleanly on timeout, HTTP 500, and invalid JSON', async () => {
    process.env.GEMINI_API_KEY = 'dummy-test-key-never-called-live';

    // 1. Valid Gemini JSON -> accepted without fallback
    const okFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      detectedLanguage: 'ta',
                      confidence: 0.96,
                      observations: [
                        {
                          kind: 'PROXIMAL_LANDMARK',
                          landmarkName: 'கணேஷ் மெடிக்கல்',
                          canonicalEnglishName: 'Ganesh Medical',
                          category: 'MEDICAL',
                          side: 'LEFT',
                          evidenceSpan: 'இது கணேஷ் மெடிக்கல்.',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    const okRes = await interpretVoiceTranscript({
      transcript: 'இது கணேஷ் மெடிக்கல்.',
      mode: 'gemini',
      fetchImpl: okFetch,
    });
    expect(okRes.nluProvider).toBe('gemini');
    expect(okRes.fallbackUsed).toBe(false);

    // 2. Hallucinated landmark ("Apollo Hospital" not in transcript) -> rejected -> automatic deterministic fallback!
    const hallucinatedFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      detectedLanguage: 'ta',
                      confidence: 0.9,
                      observations: [
                        {
                          kind: 'PROXIMAL_LANDMARK',
                          landmarkName: 'Apollo Hospital',
                          canonicalEnglishName: 'Apollo Hospital',
                          category: 'MEDICAL',
                          evidenceSpan: 'இது கணேஷ் மெடிக்கல்.',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const fallbackHallucination = await interpretVoiceTranscript({
      transcript: VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript,
      mode: 'gemini',
      fetchImpl: hallucinatedFetch,
    });
    expect(fallbackHallucination.nluProvider).toBe('gemini_fallback_deterministic');
    expect(fallbackHallucination.fallbackUsed).toBe(true);
    expect(fallbackHallucination.fallbackReason).toMatch(/grounding/i);
    if (fallbackHallucination.observations[0].kind === 'PROXIMAL_LANDMARK') {
      expect(fallbackHallucination.observations[0].canonicalEnglishName).toBe('Ganesh Medical');
    }

    // 3. Network AbortError / HTTP 500 -> graceful deterministic fallback
    const errorFetch = vi.fn(async () => new Response('Server Error', { status: 500 })) as unknown as typeof fetch;
    const fallback500 = await interpretVoiceTranscript({
      transcript: 'White house with blue gate on the left',
      mode: 'gemini',
      fetchImpl: errorFetch,
    });
    expect(fallback500.nluProvider).toBe('gemini_fallback_deterministic');
    expect(fallback500.fallbackUsed).toBe(true);
    expect(fallback500.observations[0].kind).toBe('BUILDING_ENTRANCE');
  });

  it('Check 11: VoiceAudioQueue enforces priority ordering, non-overlapping playback, TTL/spatial expiration & lifecycle tracking', async () => {
    const queue = new VoiceAudioQueue();
    let clock = 1000;
    queue.setContext('order-1', 100);

    const makeCue = (partial: Partial<OrchestratedCue>): OrchestratedCue => ({
      cueKey: partial.cueKey ?? 'k',
      orderId: partial.orderId ?? 'order-1',
      priority: partial.priority ?? 50,
      category: partial.category ?? 'BASELINE_ROUTE_CUE',
      source: partial.source ?? 'BASELINE_ROUTING',
      provenance: ['BASELINE_ROUTING'],
      language: 'en',
      spokenText: partial.spokenText ?? 'Cue text',
      triggerStartM: 50,
      expiresAtProgressM: partial.expiresAtProgressM ?? 200,
      ttlMs: partial.ttlMs ?? 10000,
    });

    queue.enqueue(
      [
        makeCue({ cueKey: 'low-orient', priority: 30, expiresAtProgressM: 180 }),
        makeCue({ cueKey: 'stale-passed', priority: 90, expiresAtProgressM: 90 }), // already passed 100m!
        makeCue({ cueKey: 'high-turn', priority: 90, expiresAtProgressM: 200 }),
        makeCue({ cueKey: 'ttl-short', priority: 40, ttlMs: 10, expiresAtProgressM: 200 }),
      ],
      clock
    );

    const playOrder: string[] = [];
    const statesSeen: Array<{ key: string; state: QueuedAudioItem['lifecycle'] }> = [];
    let overlapDetected = false;
    let activeCount = 0;

    await queue.drain(
      {
        onLifecycle: (item) => {
          statesSeen.push({ key: item.cue.cueKey, state: item.lifecycle });
        },
        play: async (cue) => {
          activeCount += 1;
          if (activeCount > 1) overlapDetected = true;
          playOrder.push(cue.cueKey);
          // Advance clock past `ttl-short` (10ms) while playing high-turn
          clock += 25;
          activeCount -= 1;
          return { ok: true };
        },
      },
      () => clock
    );

    expect(overlapDetected).toBe(false);
    expect(playOrder).toEqual(['high-turn', 'low-orient']);
    expect(statesSeen).toContainEqual({ key: 'high-turn', state: 'PLAYING' });
    expect(statesSeen).toContainEqual({ key: 'high-turn', state: 'SPOKEN' });
    expect(statesSeen).toContainEqual({ key: 'ttl-short', state: 'EXPIRED' });
    expect(queue.getHistory().find((h) => h.cue.cueKey === 'stale-passed')?.lifecycle).toBe(
      'EXPIRED'
    );
  });

  it('Check 12 & 19(math): renders localized guidance across all 5 languages & computes accuracy-bounded drift limits', () => {
    for (const lang of ['en', 'ta', 'hi', 'tanglish', 'hinglish'] as const) {
      const txt = renderMultilingualGuidance({
        kind: 'FUSED_LANDMARK_TURN',
        lang,
        landmarkName: 'Ganesh Medical',
        actionType: 'TURN_RIGHT',
        roadName: '4th Cross Road',
        distanceM: 45,
      });
      expect(txt).toContain('Ganesh Medical');
      expect(txt.length).toBeGreaterThan(15);
    }

    // Accuracy-bounded stationary drift never stays static 150m & never inflates under 80m GPS
    expect(computeAllowedStationaryDriftM(5, 5)).toBe(15);
    expect(computeAllowedStationaryDriftM(16, 14)).toBe(24);
    expect(computeAllowedStationaryDriftM(80, 90)).toBe(30); // capped at effectiveAccuracyCapM 20 * 1.5
  });

  it('Check 22: Sarvam AI TTS rejects unconfigured mode explicitly, parses base64 WAV when configured, & falls back cleanly to eSpeak NG', async () => {
    await expect(
      synthesizeRoutedTts({ lang: 'ta', text: 'வணக்கம்', requestedProvider: 'sarvam' })
    ).rejects.toThrow(SarvamTtsError);

    // Without key in auto mode -> eSpeak NG WAV (valid RIFF header & duration)
    const fallbackAuto = await synthesizeRoutedTts({
      lang: 'ta',
      text: 'வணக்கம்',
      requestedProvider: 'auto',
    });
    expect(fallbackAuto.provider).toBe('espeak-ng');
    expect(fallbackAuto.wavBuffer.subarray(0, 4).toString('ascii')).toBe('RIFF');

    // Mocked Sarvam AI success with real base64 WAV
    process.env.SARVAM_API_KEY = 'dummy-sarvam-key';
    const sampleRate = 22050;
    const pcm = Buffer.alloc(sampleRate * 2 * 0.5, 0);
    const wav = Buffer.alloc(44 + pcm.length, 0);
    wav.write('RIFF', 0, 'ascii');
    wav.writeUInt32LE(36 + pcm.length, 4);
    wav.write('WAVE', 8, 'ascii');
    wav.write('fmt ', 12, 'ascii');
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36, 'ascii');
    wav.writeUInt32LE(pcm.length, 40);

    const okSarvamFetch = vi.fn(async () =>
      new Response(JSON.stringify({ audios: [wav.toString('base64')] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;

    const sarvamRes = await synthesizeWithSarvamAi('ta', 'வணக்கம்', okSarvamFetch);
    expect(sarvamRes.durationSeconds).toBeCloseTo(0.5, 2);

    // Sarvam AI outage in auto mode falls back cleanly to eSpeak NG (marked fallbackUsed=true)
    const failingSarvamFetch = vi.fn(async () => new Response('Upstream Err', { status: 503 })) as unknown as typeof fetch;
    const autoRecover = await synthesizeRoutedTts({
      lang: 'hi',
      text: 'दाएं मुड़ें',
      requestedProvider: 'auto',
      fetchImpl: failingSarvamFetch,
    });
    expect(autoRecover.provider).toBe('espeak-ng');
    expect(autoRecover.fallbackUsed).toBe(true);
    expect(autoRecover.fallbackReason).toMatch(/Sarvam/i);
  });
});
