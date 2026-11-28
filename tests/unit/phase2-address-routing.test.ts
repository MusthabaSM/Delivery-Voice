import { describe, expect, it } from 'vitest';
import { normalizeAddress } from '@/lib/address/normalizer';
import {
  angularDeltaDeg,
  signedTurnAngleDeg,
} from '@/lib/geo/routing/provider';
import { VERIFIED_PHASE1_TRANSCRIPTS } from '@/lib/voice/fixtures/verified-transcripts';

describe('Phase 2 Address Normalization & Separator Preservation', () => {
  it('preserves meaningful house-number separators (12/4, 12-A, 12A/2)', () => {
    const a = normalizeAddress('No. 12/4, Lotus Residency, 10th Mn Rd, Indiranagar 560038');
    const b = normalizeAddress('No. 12/5, Lotus Residency, 10th Mn Rd, Indiranagar 560038');
    const c = normalizeAddress('12-A, 8th Main Rd, Indiranagar 560038');
    const d = normalizeAddress('12-B, 8th Main Rd, Indiranagar 560038');
    const e = normalizeAddress('No. 12A/2, 8th Main Rd, Indiranagar 560038');

    expect(a.houseNumber).toBe('12/4');
    expect(b.houseNumber).toBe('12/5');
    expect(a.houseNumber).not.toBe(b.houseNumber);
    expect(c.houseNumber).toBe('12-a');
    expect(d.houseNumber).toBe('12-b');
    expect(e.houseNumber).toBe('12a/2');
  });

  it('extracts typo street/building tokens and separates flat/unit numbers', () => {
    const res = normalizeAddress(
      '42 Lotus Residenzy, 10th Mn Rd, Indiranagar 560038',
      'Flat 3B'
    );
    expect(res.houseNumber).toBe('42');
    expect(res.unitNumber).toBe('3b');
    expect(res.pincode).toBe('560038');
    expect(res.streetName).toBe('10th main road');
    expect(res.locality).toBe('indiranagar');
    expect(res.normalizedText).toContain('42 lotus residenzy 10th main road indiranagar 560038');
  });

  it('returns null houseNumber when absent instead of misparsing street ordinals', () => {
    const res = normalizeAddress('Lotus Residency, 10th Main Road, Indiranagar 560038');
    expect(res.houseNumber).toBeNull();
    expect(res.streetName).toBe('10th main road');
  });
});

describe('Phase 2 Bearing & Turn Geometry Math', () => {
  it('distinguishes right turns, left turns, and opposite bearings accurately', () => {
    expect(angularDeltaDeg(88.5, 92.0)).toBeCloseTo(3.5, 1);
    expect(angularDeltaDeg(358.0, 2.0)).toBeCloseTo(4.0, 1);
    expect(angularDeltaDeg(88.5, 268.5)).toBeCloseTo(180.0, 1);

    // Eastbound (88.5°) -> Southbound (178.2°) is right turn (~+89.7°)
    const rightAngle = signedTurnAngleDeg(88.5, 178.2);
    expect(rightAngle).toBeGreaterThan(30);
    expect(rightAngle).toBeLessThan(150);

    // Eastbound (88.5°) -> Northbound (358.1°) is left turn (~-90.4°)
    const leftAngle = signedTurnAngleDeg(88.5, 358.1);
    expect(leftAngle).toBeLessThan(-30);
    expect(leftAngle).toBeGreaterThan(-150);
  });
});

describe('Retained Phase 1 Verified Voice Fixtures', () => {
  it('retains verified Wispr Flow and Browser STT Tamil/code-mixed transcripts for Phase 3', () => {
    expect(VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript).toBe(
      'இது கணேஷ் மெடிக்கல். இதுக்கப்புறம் ரைட் எடுங்க.'
    );
    expect(VERIFIED_PHASE1_TRANSCRIPTS.browserSttTamilCodeMixed.rawTranscript).toBe(
      'இது கணேஷ் மெடிக்கல் இதுக்கு அப்புறம் ரைட் எடுங்க'
    );
  });
});
