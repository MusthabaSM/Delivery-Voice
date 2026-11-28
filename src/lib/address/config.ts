/**
 * Parameterized engineering configuration for deterministic address resolution.
 * All weights and thresholds are testable engineering parameters subject to validation
 * against real delivery datasets—not guaranteed accuracy bounds.
 */
export interface AddressResolutionConfig {
  candidateRadiusM: number;
  minTrigramRetrievalSimilarity: number;
  autoMatchMinScore: number;
  autoMatchMinTrigram: number;
  autoMatchMaxDistanceM: number;
  autoMatchMinMargin: number;
  autoMatchExactUnpinnedMinTrigram: number;
  needsConfirmationMinScore: number;
  weights: {
    trigram: number;
    proximity: number;
    houseNumber: number;
    postalCode: number;
  };
}

export const ADDRESS_RESOLUTION_CONFIG: AddressResolutionConfig = {
  candidateRadiusM: 250,
  minTrigramRetrievalSimilarity: 0.22,
  autoMatchMinScore: 0.72,
  autoMatchMinTrigram: 0.45,
  autoMatchMaxDistanceM: 120,
  autoMatchMinMargin: 0.12,
  autoMatchExactUnpinnedMinTrigram: 0.85,
  needsConfirmationMinScore: 0.45,
  weights: {
    trigram: 0.45,
    proximity: 0.25,
    houseNumber: 0.2,
    postalCode: 0.1,
  },
};
