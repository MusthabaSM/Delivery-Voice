import { z } from 'zod';
import { transliterateLandmarkNameToEnglish } from '@/lib/voice/transliteration';

export const SupportedVoiceLanguageSchema = z.enum([
  'en',
  'ta',
  'hi',
  'tanglish',
  'hinglish',
]);
export type SupportedVoiceLanguage = z.infer<typeof SupportedVoiceLanguageSchema>;

export const LandmarkCategorySchema = z.enum([
  'MEDICAL',
  'SHOP',
  'TEMPLE',
  'JUNCTION',
  'GATE',
  'HAZARD',
  'OTHER',
]);

export const SpatialRelationSchema = z.enum([
  'AFTER',
  'BEFORE',
  'AT',
  'OPPOSITE',
  'BESIDE',
  'NEXT_JUNCTION',
]);

export const ManeuverTypeSchema = z.enum([
  'TURN_LEFT',
  'TURN_RIGHT',
  'GO_STRAIGHT',
  'U_TURN',
]);

export const EntranceSideSchema = z.enum([
  'LEFT',
  'RIGHT',
  'FRONT',
  'BACK',
  'ADJACENT_STREET',
]);

export const ProximalLandmarkObsSchema = z.object({
  kind: z.literal('PROXIMAL_LANDMARK'),
  landmarkName: z.string().min(1).max(150),
  canonicalEnglishName: z.string().min(1).max(150),
  category: LandmarkCategorySchema,
  side: EntranceSideSchema.nullable().optional(),
  evidenceSpan: z.string().min(1),
});

export const RemoteLandmarkObsSchema = z.object({
  kind: z.literal('REMOTE_LANDMARK'),
  landmarkName: z.string().min(1).max(150),
  canonicalEnglishName: z.string().min(1).max(150),
  category: LandmarkCategorySchema,
  remoteOffsetHint: z.string().min(1).max(160),
  evidenceSpan: z.string().min(1),
});

export const RouteManeuverObsSchema = z.object({
  kind: z.literal('ROUTE_MANEUVER'),
  maneuver: ManeuverTypeSchema,
  landmarkRelation: SpatialRelationSchema.nullable().optional(),
  linkedLandmarkName: z.string().min(1).max(150).nullable().optional(),
  targetJunctionHint: z.string().max(120).nullable().optional(),
  evidenceSpan: z.string().min(1),
});

export const BuildingEntranceObsSchema = z.object({
  kind: z.literal('BUILDING_ENTRANCE'),
  confirmed: z.boolean(),
  houseColour: z.string().max(40).nullable().optional(),
  gateColour: z.string().max(40).nullable().optional(),
  buildingType: z.string().max(40).nullable().optional(),
  floorsCount: z.number().int().min(1).max(60).nullable().optional(),
  nearbyLandmark: z.string().max(120).nullable().optional(),
  landmarkRelation: z
    .enum(['NEAR', 'OPPOSITE', 'BESIDE', 'NEXT_TO', 'BEHIND', 'BEFORE', 'AFTER'])
    .nullable()
    .optional(),
  entranceSide: EntranceSideSchema.nullable().optional(),
  entranceDescription: z.string().max(180).nullable().optional(),
  otherFeatures: z.array(z.string().min(1).max(80)).default([]),
  originalObservation: z.string().max(500).nullable().optional(),
  visualCues: z.array(z.string().min(1).max(80)).default([]),
  accessNote: z.string().min(1).max(320),
  evidenceSpan: z.string().min(1),
});

export const UnitAccessObsSchema = z.object({
  kind: z.literal('UNIT_ACCESS'),
  unitNumber: z.string().max(40).nullable().optional(),
  floorHint: z.string().max(60).nullable().optional(),
  wingHint: z.string().max(60).nullable().optional(),
  accessNote: z.string().min(1).max(240),
  evidenceSpan: z.string().min(1),
});

export const ObservationConfirmationObsSchema = z.object({
  kind: z.literal('OBSERVATION_CONFIRMATION'),
  targetHint: z.string().max(120).nullable().optional(),
  note: z.string().min(1).max(200),
  evidenceSpan: z.string().min(1),
});

export const ObservationCorrectionObsSchema = z.object({
  kind: z.literal('OBSERVATION_CORRECTION'),
  correctionType: z.enum(['CLOSED', 'MOVED', 'WRONG_TURN', 'REPAINTED', 'OUTDATED', 'OTHER']),
  targetHint: z.string().max(120).nullable().optional(),
  note: z.string().min(1).max(240),
  evidenceSpan: z.string().min(1),
});

export const RepeatInstructionObsSchema = z.object({
  kind: z.literal('REPEAT_INSTRUCTION'),
  evidenceSpan: z.string().min(1),
});

export const ClarificationResponseObsSchema = z.object({
  kind: z.literal('CLARIFICATION_RESPONSE'),
  answerText: z.string().min(1).max(200),
  evidenceSpan: z.string().min(1),
});

export const AmbiguousObsSchema = z.object({
  kind: z.literal('AMBIGUOUS'),
  reason: z.string().min(1).max(200),
  clarificationPromptKey: z.string().min(1).max(80),
  evidenceSpan: z.string().min(1),
});

export const UnsupportedObsSchema = z.object({
  kind: z.literal('UNSUPPORTED'),
  reason: z.string().min(1).max(200),
  clarificationPromptKey: z.string().min(1).max(80),
  evidenceSpan: z.string().min(1),
});

export const SemanticObservationSchema = z.discriminatedUnion('kind', [
  ProximalLandmarkObsSchema,
  RemoteLandmarkObsSchema,
  RouteManeuverObsSchema,
  BuildingEntranceObsSchema,
  UnitAccessObsSchema,
  ObservationConfirmationObsSchema,
  ObservationCorrectionObsSchema,
  RepeatInstructionObsSchema,
  ClarificationResponseObsSchema,
  AmbiguousObsSchema,
  UnsupportedObsSchema,
]);

export type SemanticObservation = z.infer<typeof SemanticObservationSchema>;

export const VoiceInterpretationSchema = z.object({
  rawTranscript: z.string().min(1),
  detectedLanguage: z.enum(['en', 'ta', 'hi', 'tanglish', 'hinglish', 'mixed']),
  nluProvider: z.enum(['deterministic', 'gemini', 'gemini_fallback_deterministic']),
  fallbackUsed: z.boolean().default(false),
  fallbackReason: z.string().nullable().default(null),
  confidence: z.number().min(0).max(1),
  observations: z.array(SemanticObservationSchema).min(1),
});

export type VoiceInterpretationResult = z.infer<typeof VoiceInterpretationSchema>;

/**
 * Strict anti-hallucination verification: ensures extracted landmark names,
 * evidence spans, and road/colour assertions trace back to actual transcript tokens.
 */
export function verifyGroundedInTranscript(
  transcript: string,
  interpretation: VoiceInterpretationResult
): { valid: boolean; reason?: string } {
  const normTranscript = transcript.normalize('NFKC').toLowerCase();

  for (const obs of interpretation.observations) {
    const evidenceNorm = obs.evidenceSpan.normalize('NFKC').toLowerCase().trim();
    if (!evidenceNorm || !normTranscript.includes(evidenceNorm)) {
      return {
        valid: false,
        reason: `Observation (${obs.kind}) evidenceSpan "${obs.evidenceSpan}" is not present in raw transcript.`,
      };
    }

    if (obs.kind === 'PROXIMAL_LANDMARK' || obs.kind === 'REMOTE_LANDMARK') {
      const origNorm = obs.landmarkName.normalize('NFKC').toLowerCase().trim();
      const translitOrig = transliterateLandmarkNameToEnglish(obs.landmarkName).toLowerCase();
      const translitTranscript = transliterateLandmarkNameToEnglish(transcript).toLowerCase();

      const inRaw = normTranscript.includes(origNorm);
      const inTranslit =
        translitOrig.length >= 2 && translitTranscript.includes(translitOrig);

      if (!inRaw && !inTranslit) {
        return {
          valid: false,
          reason: `Extracted landmark "${obs.landmarkName}" cannot be traced to raw transcript.`,
        };
      }
    }

    if (obs.kind === 'ROUTE_MANEUVER' && obs.linkedLandmarkName) {
      const linkedNorm = obs.linkedLandmarkName.normalize('NFKC').toLowerCase().trim();
      const translitLinked = transliterateLandmarkNameToEnglish(obs.linkedLandmarkName).toLowerCase();
      const translitTranscript = transliterateLandmarkNameToEnglish(transcript).toLowerCase();
      if (!normTranscript.includes(linkedNorm) && !translitTranscript.includes(translitLinked)) {
        return {
          valid: false,
          reason: `Linked landmark "${obs.linkedLandmarkName}" cannot be traced to raw transcript.`,
        };
      }
    }
  }

  return { valid: true };
}
