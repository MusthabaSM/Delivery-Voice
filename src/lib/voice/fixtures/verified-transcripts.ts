/**
 * Verified Phase 1 transcripts retained verbatim for Phase 3 NLU parser tests.
 * Do not mutate these strings; they reflect real Windows Wispr Flow and Browser STT captures.
 */
export const VERIFIED_PHASE1_TRANSCRIPTS = {
  wisprFlowTamilCodeMixed: {
    provider: 'WISPR_FLOW_DICTATION' as const,
    language: 'ta' as const,
    rawTranscript: 'இது கணேஷ் மெடிக்கல். இதுக்கப்புறம் ரைட் எடுங்க.',
    verifiedAtPhase: 1,
  },
  browserSttTamilCodeMixed: {
    provider: 'WEB_SPEECH_API' as const,
    language: 'ta' as const,
    rawTranscript: 'இது கணேஷ் மெடிக்கல் இதுக்கு அப்புறம் ரைட் எடுங்க',
    verifiedAtPhase: 1,
  },
} as const;
