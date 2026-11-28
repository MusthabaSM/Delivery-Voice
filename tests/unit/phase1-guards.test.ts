import { describe, expect, it } from 'vitest';
import {
  evaluateDatabaseSandboxSentinel,
  evaluateRuntimeDemoFlags,
} from '../../src/lib/demo/reset-guard';
import { EspeakInputError, validateEspeakRequest } from '../../src/lib/speech/tts-espeak';
import { getServerCapabilities } from '../../src/lib/config/capabilities';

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
