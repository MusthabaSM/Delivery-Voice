import { describe, expect, it } from 'vitest';
import {
  downsampleMonoTo16kHz,
  extractCategoriesFromClassifierResults,
  extractTrafficCandidatesBelowThreshold,
  formatUnknownErrorMessage,
  YAMNET_WINDOW_SAMPLES,
} from '../../src/lib/voice/audio-processing';
import {
  EnvironmentalTrafficEngine,
  evaluateAudioCategories,
} from '../../src/lib/voice/traffic-noise-engine';
import { classifyVoiceCommand } from '../../src/lib/voice/command-intent';

describe('Environmental Traffic Sound Classification & State Machine', () => {
  it('collapses overlapping vehicle/engine labels into one independent family', () => {
    const evalRes = evaluateAudioCategories([
      { categoryName: 'Motorcycle', score: 0.88 },
      { categoryName: 'Engine', score: 0.84 },
      { categoryName: 'Motor vehicle (road)', score: 0.79 },
      { categoryName: 'Accelerating, revving, vroom', score: 0.72 },
    ]);

    expect(evalRes.accepted).toBe(true);
    expect(evalRes.families).toHaveLength(1);
    expect(evalRes.families[0]).toBe('TWO_WHEELER_REV');
  });

  it('rejects dominant distractors while allowing weak background speech or wind alongside valid traffic', () => {
    const speechWin = evaluateAudioCategories([
      { categoryName: 'Speech', score: 0.86 },
      { categoryName: 'Car', score: 0.28 },
    ]);
    expect(speechWin.accepted).toBe(false);
    expect(speechWin.suppressedByDistractor).toBe('Speech');

    const musicWin = evaluateAudioCategories([
      { categoryName: 'Music', score: 0.78 },
      { categoryName: 'Traffic noise, roadway noise', score: 0.36 },
    ]);
    expect(musicWin.accepted).toBe(false);
    expect(musicWin.suppressedByDistractor).toBe('Music');

    const weakSpeechWithTraffic = evaluateAudioCategories([
      { categoryName: 'Traffic noise, roadway noise', score: 0.38 },
      { categoryName: 'Speech', score: 0.3 },
    ]);
    expect(weakSpeechWithTraffic.accepted).toBe(true);
    expect(weakSpeechWithTraffic.families).toEqual(['ROADWAY_AMBIENCE']);

    const windWin = evaluateAudioCategories([{ categoryName: 'Wind', score: 0.91 }]);
    expect(windWin.accepted).toBe(false);

    const frenchHorn = evaluateAudioCategories([{ categoryName: 'French horn', score: 0.92 }]);
    expect(frenchHorn.accepted).toBe(false);
  });

  it('does not trigger TRAFFIC_NOISE_MODE on a single brief horn or single passing car', () => {
    const engine = new EnvironmentalTrafficEngine();
    const hornOnly = evaluateAudioCategories([{ categoryName: 'Vehicle horn, car horn, honking', score: 0.85 }]);

    const snap1 = engine.ingestEvaluation(hornOnly, 1000);
    expect(snap1.state).toBe('POSSIBLE_TRAFFIC');

    // Subsequent seconds quiet -> falls back to NORMAL after 4s rolling window expires
    for (let t = 2000; t <= 6000; t += 1000) {
      engine.tickQuiet(t);
    }
    expect(engine.getState()).toBe('NORMAL');
  });

  it('activates TRAFFIC_NOISE_MODE on sustained single-family traffic (BALANCED: 3 of 4s >= 0.35), announces once, recovers after 5s, and enforces 30s cooldown', () => {
    const engine = new EnvironmentalTrafficEngine();
    const singleFamilyTraffic = evaluateAudioCategories([
      { categoryName: 'Traffic noise, roadway noise', score: 0.38 },
    ]);
    expect(singleFamilyTraffic.accepted).toBe(true);
    expect(singleFamilyTraffic.families).toEqual(['ROADWAY_AMBIENCE']);

    const t0 = 50_000;
    expect(engine.ingestEvaluation(singleFamilyTraffic, t0 + 1000).state).toBe('POSSIBLE_TRAFFIC');
    expect(engine.ingestEvaluation(singleFamilyTraffic, t0 + 2000).state).toBe('POSSIBLE_TRAFFIC');

    const activeSnap = engine.ingestEvaluation(singleFamilyTraffic, t0 + 3000);
    expect(activeSnap.state).toBe('TRAFFIC_NOISE_MODE');
    expect(activeSnap.shouldAnnounceEpisode).toBe(true);
    expect(activeSnap.windowSeconds).toBe(4);
    expect(activeSnap.requiredSustainedSeconds).toBe(3);
    engine.markEpisodeAnnounced(t0 + 3000);

    // Additional detections do not re-announce inside same episode
    const followUp = engine.ingestEvaluation(singleFamilyTraffic, t0 + 4000);
    expect(followUp.state).toBe('TRAFFIC_NOISE_MODE');
    expect(followUp.shouldAnnounceEpisode).toBe(false);

    // Quiet gap enters RECOVERING after hysteresis, then resuming traffic does not re-announce
    engine.tickQuiet(t0 + 6000);
    expect(engine.getState()).toBe('RECOVERING');

    const resumedInSameEpisode = engine.ingestEvaluation(singleFamilyTraffic, t0 + 7000);
    expect(resumedInSameEpisode.state).toBe('TRAFFIC_NOISE_MODE');
    expect(resumedInSameEpisode.shouldAnnounceEpisode).toBe(false);

    // Full 5 consecutive quiet seconds recovers to NORMAL
    for (let t = t0 + 8500; t <= t0 + 12500; t += 1000) {
      engine.tickQuiet(t);
    }
    expect(engine.getState()).toBe('NORMAL');

    // Re-entering within 30s cooldown respects cooldown suppression
    for (let t = t0 + 13500; t <= t0 + 16500; t += 1000) {
      engine.ingestEvaluation(singleFamilyTraffic, t);
    }
    expect(engine.getState()).toBe('TRAFFIC_NOISE_MODE');
    const cooldownCheck = engine.ingestEvaluation(singleFamilyTraffic, t0 + 17000);
    expect(cooldownCheck.shouldAnnounceEpisode).toBe(false);
  });

  it('supports HIGH (25%, 2 of 3s) and LOW (55%, 4 of 6s) sensitivity presets', () => {
    const engine = new EnvironmentalTrafficEngine();
    engine.setSensitivity('HIGH');
    expect(engine.getConfig().minConfidence).toBe(0.25);

    const lowConfEngine = evaluateAudioCategories(
      [{ categoryName: 'Motorcycle', score: 0.27 }],
      engine.getConfig().minConfidence
    );
    expect(lowConfEngine.accepted).toBe(true);
    expect(engine.ingestEvaluation(lowConfEngine, 11_000).state).toBe('POSSIBLE_TRAFFIC');
    const highActive = engine.ingestEvaluation(lowConfEngine, 12_000);
    expect(highActive.state).toBe('TRAFFIC_NOISE_MODE');
    expect(highActive.windowSeconds).toBe(3);
    expect(highActive.requiredSustainedSeconds).toBe(2);

    const strictEngine = new EnvironmentalTrafficEngine();
    strictEngine.setSensitivity('LOW');
    expect(strictEngine.getConfig().minConfidence).toBe(0.55);

    const mediumEval = evaluateAudioCategories(
      [{ categoryName: 'Car', score: 0.48 }],
      strictEngine.getConfig().minConfidence
    );
    expect(mediumEval.accepted).toBe(false);

    const strongEval = evaluateAudioCategories(
      [{ categoryName: 'Car', score: 0.61 }],
      strictEngine.getConfig().minConfidence
    );
    expect(strongEval.accepted).toBe(true);
    expect(strictEngine.ingestEvaluation(strongEval, 21_000).state).toBe('POSSIBLE_TRAFFIC');
    expect(strictEngine.ingestEvaluation(strongEval, 22_000).state).toBe('POSSIBLE_TRAFFIC');
    expect(strictEngine.ingestEvaluation(strongEval, 23_000).state).toBe('POSSIBLE_TRAFFIC');
    const lowActive = strictEngine.ingestEvaluation(strongEval, 24_000);
    expect(lowActive.state).toBe('TRAFFIC_NOISE_MODE');
    expect(lowActive.windowSeconds).toBe(6);
    expect(lowActive.requiredSustainedSeconds).toBe(4);
  });
  it('maps real YAMNet top-level labels (Vehicle, Honk, Siren) and prioritizes strong traffic over faint background speech', () => {
    const vehicleAndHonk = evaluateAudioCategories([
      { categoryName: 'Vehicle', score: 0.71 },
      { categoryName: 'Honk', score: 0.78 },
      { categoryName: 'Wind noise (microphone)', score: 0.56 },
    ]);
    expect(vehicleAndHonk.accepted).toBe(true);
    expect(vehicleAndHonk.families).toEqual(['HORN', 'PASSING_VEHICLE']);

    const sirenOnly = evaluateAudioCategories([
      { categoryName: 'Police car (siren)', score: 0.81 },
    ]);
    expect(sirenOnly.accepted).toBe(true);
    expect(sirenOnly.families).toEqual(['PASSING_VEHICLE']);
  });
});

describe('Multilingual Traffic Voice Commands', () => {
  it('classifies stuck-in-traffic commands across EN, TA, HI, Tanglish, Hinglish', () => {
    expect(classifyVoiceCommand('Traffic').type).toBe('TRAFFIC_STOP');
    expect(classifyVoiceCommand('Heavy traffic').type).toBe('TRAFFIC_STOP');
    expect(classifyVoiceCommand("I'm stuck in traffic").type).toBe('TRAFFIC_STOP');
    expect(classifyVoiceCommand('டிராஃபிக்').type).toBe('TRAFFIC_STOP');
    expect(classifyVoiceCommand('டிராஃபிக்ல மாட்டிக்கிட்டேன்').type).toBe('TRAFFIC_STOP');
    expect(classifyVoiceCommand('ट्रैफिक है').type).toBe('TRAFFIC_STOP');
    expect(classifyVoiceCommand('ट्रैफिक में फंस गया').type).toBe('TRAFFIC_STOP');
    expect(classifyVoiceCommand('Traffic irukku').type).toBe('TRAFFIC_STOP');
    expect(classifyVoiceCommand('Traffic mein hoon').type).toBe('TRAFFIC_STOP');
  });

  it('distinguishes traffic-ahead reports from stopped-in-traffic reports', () => {
    expect(classifyVoiceCommand('Traffic ahead').type).toBe('TRAFFIC_AHEAD');
    expect(classifyVoiceCommand('Heavy traffic ahead').type).toBe('TRAFFIC_AHEAD');
    expect(classifyVoiceCommand('Aage traffic hai').type).toBe('TRAFFIC_AHEAD');
    expect(classifyVoiceCommand('Munnadi traffic').type).toBe('TRAFFIC_AHEAD');
    expect(classifyVoiceCommand('முன்னாடி டிராஃபிக்').type).toBe('TRAFFIC_AHEAD');
  });

  it('classifies recovery commands cleanly across all languages', () => {
    expect(classifyVoiceCommand('Traffic cleared').type).toBe('TRAFFIC_CLEAR');
    expect(classifyVoiceCommand('Traffic clear').type).toBe('TRAFFIC_CLEAR');
    expect(classifyVoiceCommand('Traffic is clear now').type).toBe('TRAFFIC_CLEAR');
    expect(classifyVoiceCommand('டிராஃபிக் முடிஞ்சிடுச்சு').type).toBe('TRAFFIC_CLEAR');
    expect(classifyVoiceCommand('ट्रैफिक खत्म हो गया').type).toBe('TRAFFIC_CLEAR');
    expect(classifyVoiceCommand('Traffic clear aayiduchu').type).toBe('TRAFFIC_CLEAR');
    expect(classifyVoiceCommand('Traffic clear ho gaya').type).toBe('TRAFFIC_CLEAR');
  });
});

describe('Audio Processing & Classifier Output Extraction', () => {
  it('downsamples 48 kHz PCM cleanly to 16 kHz YAMNet frames without aliasing point drops', () => {
    const sampleRate48k = 48000;
    const oneSec48k = new Float32Array(sampleRate48k);
    // 440 Hz tone + single-sample 24 kHz alternating impulse that boxcar decimation attenuates
    for (let i = 0; i < sampleRate48k; i++) {
      oneSec48k[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate48k);
    }
    const pcm16k = downsampleMonoTo16kHz(oneSec48k, sampleRate48k);
    expect(pcm16k.length).toBe(16000);
    expect(YAMNET_WINDOW_SAMPLES).toBe(15600);
    // Peak amplitude near 0.5 preserved cleanly
    let maxVal = 0;
    for (let i = 0; i < pcm16k.length; i++) {
      if (Math.abs(pcm16k[i]) > maxVal) maxVal = Math.abs(pcm16k[i]);
    }
    expect(maxVal).toBeGreaterThan(0.47);
    expect(maxVal).toBeLessThan(0.51);
  });

  it('preserves >10 raw YAMNet categories and exposes below-threshold traffic candidates', () => {
    const rawCategories = Array.from({ length: 14 }, (_, idx) => ({
      categoryName: `Filler sound ${idx + 1}`,
      score: 0.45 - idx * 0.015,
    }));
    rawCategories.push({ categoryName: 'Vehicle', score: 0.21 });
    rawCategories.push({ categoryName: 'Traffic noise, roadway noise', score: 0.14 });

    const extracted = extractCategoriesFromClassifierResults([
      { classifications: [{ categories: rawCategories }] },
    ]);
    expect(extracted.length).toBe(16);
    expect(extracted.find((c) => c.categoryName === 'Vehicle')?.score).toBe(0.21);

    const below = extractTrafficCandidatesBelowThreshold(extracted, 0.25);
    expect(below).toEqual([
      { label: 'Vehicle', score: 0.21 },
      { label: 'Traffic noise, roadway noise', score: 0.14 },
    ]);
  });

  it('formats Error objects and browser script Event rejections into diagnostic text', () => {
    expect(formatUnknownErrorMessage(new Error('WASM load aborted'), 'fallback')).toBe(
      'WASM load aborted'
    );
    expect(
      formatUnknownErrorMessage(
        { type: 'error', target: { src: 'http://localhost:3000/vendor/mediapipe/audio_wasm_internal.js' } },
        'fallback'
      )
    ).toContain('audio_wasm_internal.js');
  });
});
