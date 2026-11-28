import { describe, expect, it } from 'vitest';
import {
  evaluateDatabaseSandboxSentinel,
  evaluateRuntimeDemoFlags,
} from '../../src/lib/demo/reset-guard';
import {
  EspeakInputError,
  finalizeAndInspectWav,
  validateEspeakRequest,
} from '../../src/lib/speech/tts-espeak';
import { getServerCapabilities } from '../../src/lib/config/capabilities';

function buildSyntheticWav(opts: {
  payloadBytes: number;
  sampleRate?: number;
  channels?: number;
  bitsPerSample?: number;
  riffSizeOverride?: number;
  dataSizeOverride?: number;
}): Buffer {
  const sampleRate = opts.sampleRate ?? 22050;
  const channels = opts.channels ?? 1;
  const bitsPerSample = opts.bitsPerSample ?? 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);

  const buf = Buffer.alloc(44 + opts.payloadBytes, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(opts.riffSizeOverride ?? 36 + opts.payloadBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(opts.dataSizeOverride ?? opts.payloadBytes, 40);
  return buf;
}

describe('Phase 1 Security Guards', () => {
  it('blocks demo reset when runtime flags are missing or not demo', () => {
    expect(evaluateRuntimeDemoFlags({}).allowed).toBe(false);
    expect(
      evaluateRuntimeDemoFlags({ APP_ENV: 'production', ALLOW_DEMO_RESET: 'true' }).allowed
    ).toBe(false);
    expect(
      evaluateRuntimeDemoFlags({ APP_ENV: 'demo', ALLOW_DEMO_RESET: 'false' }).allowed
    ).toBe(false);
    expect(
      evaluateRuntimeDemoFlags({ APP_ENV: 'demo', ALLOW_DEMO_RESET: 'true' }).allowed
    ).toBe(true);
  });

  it('blocks demo reset when DB sentinel is absent, mismatched, or external TLS', () => {
    expect(
      evaluateDatabaseSandboxSentinel({
        isExternalTls: true,
        metadataRows: [
          { key: 'demo_sandbox', value: 'true' },
          { key: 'demo_sandbox_db', value: 'deliveryvoice' },
        ],
        currentDatabase: 'deliveryvoice',
      }).allowed
    ).toBe(false);

    expect(
      evaluateDatabaseSandboxSentinel({
        isExternalTls: false,
        metadataRows: [],
        currentDatabase: 'deliveryvoice',
      }).allowed
    ).toBe(false);

    expect(
      evaluateDatabaseSandboxSentinel({
        isExternalTls: false,
        metadataRows: [
          { key: 'demo_sandbox', value: 'true' },
          { key: 'demo_sandbox_db', value: 'other_db' },
        ],
        currentDatabase: 'deliveryvoice',
      }).allowed
    ).toBe(false);

    expect(
      evaluateDatabaseSandboxSentinel({
        isExternalTls: false,
        metadataRows: [
          { key: 'demo_sandbox', value: 'true' },
          { key: 'demo_sandbox_db', value: 'deliveryvoice' },
        ],
        currentDatabase: 'deliveryvoice',
      }).allowed
    ).toBe(true);
  });
});

describe('eSpeak NG Input Validation & Option Injection Protection', () => {
  it('accepts valid en, ta, hi payloads and strips control chars', () => {
    const res = validateEspeakRequest('ta', 'வணக்கம்\x00 உலகம்');
    expect(res.voice).toBe('ta');
    expect(res.safeText).toBe('வணக்கம் உலகம்');
  });

  it('protects against leading hyphen CLI flag injection', () => {
    const res = validateEspeakRequest('en', '--version');
    expect(res.safeText.startsWith(' ')).toBe(true);
  });

  it('rejects unsupported language and oversized input', () => {
    expect(() => validateEspeakRequest('fr', 'hello')).toThrow(EspeakInputError);
    expect(() => validateEspeakRequest('en', '')).toThrow(EspeakInputError);
    expect(() => validateEspeakRequest('hi', 'अ'.repeat(301))).toThrow(EspeakInputError);
  });
});

describe('WAV Header Finalization & Duration Sanity', () => {
  it('repairs espeak-ng --stdout streaming placeholder sizes (0x7ffff000) to match actual payload bytes', () => {
    // Exact payload observed from Phase 1 English utterance (193,452 total bytes = 44 header + 193,408 PCM)
    const brokenStdoutWav = buildSyntheticWav({
      payloadBytes: 193408,
      sampleRate: 22050,
      riffSizeOverride: 0x7ffff024,
      dataSizeOverride: 0x7ffff000,
    });

    const { wavBuffer, meta } = finalizeAndInspectWav(brokenStdoutWav);
    expect(wavBuffer.readUInt32LE(4)).toBe(wavBuffer.length - 8);
    expect(wavBuffer.readUInt32LE(40)).toBe(wavBuffer.length - 44);
    expect(meta.declaredDataBytes).toBe(meta.actualDataBytes);
    expect(meta.actualDataBytes).toBe(193408);
    expect(meta.durationSeconds).toBeCloseTo(4.386, 2);
    expect(meta.durationSeconds).toBeLessThan(10);
  });

  it('accepts a properly finalized -w WAV buffer with matching RIFF/data sizes and reasonable duration', () => {
    const finalizedWav = buildSyntheticWav({ payloadBytes: 88200, sampleRate: 22050 });
    const { wavBuffer, meta } = finalizeAndInspectWav(finalizedWav);

    expect(wavBuffer.readUInt32LE(4)).toBe(88236);
    expect(wavBuffer.readUInt32LE(40)).toBe(88200);
    expect(meta.declaredDataBytes).toBe(meta.actualDataBytes);
    expect(meta.durationSeconds).toBeCloseTo(2.0, 3);
  });

  it('rejects truncated or empty-audio WAV buffers', () => {
    expect(() => finalizeAndInspectWav(Buffer.from('RIFF1234WAVE'))).toThrow(EspeakInputError);
    const emptyDataWav = buildSyntheticWav({ payloadBytes: 0 });
    expect(() => finalizeAndInspectWav(emptyDataWav)).toThrow(EspeakInputError);
  });
});

describe('Capability Detection', () => {
  it('defaults cleanly to Keyless Evaluation Mode without hardcoding Wispr runtime verified', () => {
    const caps = getServerCapabilities(true);
    expect(caps.operationalModeLabel).toBe('Keyless Evaluation Mode');
    expect(caps.nlu.provider).toBe('deterministic');
    expect(caps.speechInput.wisprFlow.osDictationSupported).toBe(true);
    expect(caps.speechInput.wisprFlow.runtimeVerified).toBe(false);
    expect(caps.speechOutput.espeakNgFallbackAvailable).toBe(true);
  });
});
