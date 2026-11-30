/**
 * Pure traffic sound classification mapping and temporal hysteresis state machine.
 * Designed for bounded local YAMNet inference results (no browser/audio globals)
 * so thresholds, overlapping-label grouping, distractor suppression, and state
 * transitions are deterministic and unit-testable.
 */

export type TrafficEnvironmentState =
  | 'NORMAL'
  | 'POSSIBLE_TRAFFIC'
  | 'TRAFFIC_NOISE_MODE'
  | 'RECOVERING';

export type TrafficSoundFamily =
  | 'HORN'
  | 'TWO_WHEELER_REV'
  | 'VEHICLE_ACCELERATION'
  | 'IDLING_ENGINE'
  | 'PASSING_VEHICLE'
  | 'HEAVY_VEHICLE_ENGINE'
  | 'BRAKE_TYRE'
  | 'ROADWAY_AMBIENCE';

export type TrafficActivationSource = 'NONE' | 'ACOUSTIC' | 'MANUAL_STUCK' | 'MANUAL_AHEAD';

/**
 * Automatic environmental YAMNet acoustic traffic activation is disabled by default for
 * Round 2 manual traffic demonstration. Set NEXT_PUBLIC_ENABLE_AUTO_TRAFFIC_DETECTION=true
 * or toggle experimental monitoring inside Environmental Audio Diagnostics to re-enable.
 */
export const AUTO_ACOUSTIC_TRAFFIC_ENABLED_BY_DEFAULT =
  typeof process !== 'undefined' &&
  process.env?.NEXT_PUBLIC_ENABLE_AUTO_TRAFFIC_DETECTION === 'true';

export type TrafficSensitivityLevel = 'HIGH' | 'BALANCED' | 'LOW';

export interface TrafficDetectionConfig {
  rollingWindowMs: number;
  minDistinctFamilies: number;
  minConfidence: number;
  minSustainedSeconds: number;
  recoveryQuietMs: number;
  recoveryHysteresisMs: number;
  notificationCooldownMs: number;
}

export const TRAFFIC_SENSITIVITY_PRESETS: Record<
  TrafficSensitivityLevel,
  Pick<TrafficDetectionConfig, 'minConfidence' | 'rollingWindowMs' | 'minSustainedSeconds' | 'minDistinctFamilies'>
> = {
  HIGH: {
    minConfidence: 0.25,
    rollingWindowMs: 3000,
    minSustainedSeconds: 2,
    minDistinctFamilies: 1,
  },
  BALANCED: {
    minConfidence: 0.35,
    rollingWindowMs: 4000,
    minSustainedSeconds: 3,
    minDistinctFamilies: 1,
  },
  LOW: {
    minConfidence: 0.55,
    rollingWindowMs: 6000,
    minSustainedSeconds: 4,
    minDistinctFamilies: 1,
  },
};

export const DEFAULT_TRAFFIC_DETECTION_CONFIG: TrafficDetectionConfig = {
  ...TRAFFIC_SENSITIVITY_PRESETS.BALANCED,
  recoveryQuietMs: 5000,
  recoveryHysteresisMs: 1500,
  notificationCooldownMs: 30000,
};

export interface RawAudioCategory {
  categoryName: string;
  score: number;
}

export interface SliceTrafficEvaluation {
  accepted: boolean;
  /** Independent traffic sound families in this slice (overlapping engine/vehicle labels collapsed). */
  families: TrafficSoundFamily[];
  /** Human-readable label tags for UI diagnostics. */
  matchedLabels: string[];
  topConfidence: number;
  suppressedByDistractor: string | null;
}

export interface TrafficEngineSnapshot {
  state: TrafficEnvironmentState;
  activationSource: TrafficActivationSource;
  activeFamilies: TrafficSoundFamily[];
  activeSecondsInWindow: number;
  windowSeconds: number;
  requiredSustainedSeconds: number;
  latestConfidence: number;
  episodeId: number;
  shouldAnnounceEpisode: boolean;
  recoveryRemainingMs: number;
}

const DISTRACTOR_PATTERN =
  /\b(speech|conversation|narration|monologue|babbling|whispering|screaming|shout|laughter|giggle|chuckle|crying|cough|sneeze|singing|music|musical instrument|guitar|piano|drum|violin|flute|brass instrument|french horn|wind|rustling leaves|rain|thunder|television|radio|applause|cheering|clapping|bark|cat|bird|silence)\b/i;

const PROPULSION_FAMILIES = new Set<TrafficSoundFamily>([
  'TWO_WHEELER_REV',
  'VEHICLE_ACCELERATION',
  'IDLING_ENGINE',
  'PASSING_VEHICLE',
  'HEAVY_VEHICLE_ENGINE',
]);

export function formatSoundFamilyLabel(family: TrafficSoundFamily): string {
  switch (family) {
    case 'HORN':
      return 'Horn';
    case 'TWO_WHEELER_REV':
      return 'Scooter/Bike Rev';
    case 'VEHICLE_ACCELERATION':
      return 'Acceleration';
    case 'IDLING_ENGINE':
      return 'Idling Engine';
    case 'PASSING_VEHICLE':
      return 'Passing Vehicle';
    case 'HEAVY_VEHICLE_ENGINE':
      return 'Heavy Engine';
    case 'BRAKE_TYRE':
      return 'Braking/Tyres';
    case 'ROADWAY_AMBIENCE':
      return 'Roadway Ambience';
  }
}

/**
 * Maps an AudioSet / YAMNet category label to one canonical traffic sound family,
 * or null if non-traffic or ambiguous.
 */
export function mapAudioSetLabelToFamily(rawLabel: string): TrafficSoundFamily | null {
  const label = rawLabel.trim().toLowerCase();
  if (!label) return null;

  // Reject musical horns / non-road transport before checking vehicle terms
  if (
    /\b(french horn|brass|train|railroad|subway|aircraft|airplane|jet engine|helicopter|boat|ship|skateboard|bicycle)\b/.test(
      label
    )
  ) {
    return null;
  }

  if (
    /\b(vehicle horn|car horn|honking|honk|air horn|truck horn|car alarm|toot|klaxon|reversing beeps)\b/.test(
      label
    )
  ) {
    return 'HORN';
  }
  if (/\b(tire squeal|tyre squeal|skidding|air brake)\b/.test(label)) {
    return 'BRAKE_TYRE';
  }
  if (/\b(traffic noise|roadway noise)\b/.test(label)) {
    return 'ROADWAY_AMBIENCE';
  }
  if (/\b(motorcycle|moped|scooter)\b/.test(label)) {
    return 'TWO_WHEELER_REV';
  }
  if (/\b(accelerating|revving|vroom)\b/.test(label)) {
    return 'VEHICLE_ACCELERATION';
  }
  if (/\bidling\b/.test(label)) {
    return 'IDLING_ENGINE';
  }
  if (/\b(truck|bus|heavy engine|diesel engine|medium engine|light engine|engine)\b/.test(label)) {
    return 'HEAVY_VEHICLE_ENGINE';
  }
  if (
    /\b(motor vehicle \(road\)|car passing by|car|vehicle|emergency vehicle|police car|ambulance|fire engine|fire truck|siren)\b/.test(
      label
    )
  ) {
    return 'PASSING_VEHICLE';
  }

  return null;
}

export function isNonTrafficDistractorLabel(rawLabel: string): boolean {
  return DISTRACTOR_PATTERN.test(rawLabel.trim().toLowerCase());
}

/**
 * Evaluates a single classification slice:
 * - Suppresses human speech, music, wind, and unrelated disturbances.
 * - Collapses overlapping engine/motor-vehicle/revving labels from the same sound
 *   into one independent propulsion family so a single vehicle cannot look like multi-source traffic.
 */
export function evaluateAudioCategories(
  categories: RawAudioCategory[],
  minConfidence = DEFAULT_TRAFFIC_DETECTION_CONFIG.minConfidence
): SliceTrafficEvaluation {
  if (!categories.length) {
    return {
      accepted: false,
      families: [],
      matchedLabels: [],
      topConfidence: 0,
      suppressedByDistractor: null,
    };
  }

  let topDistractor: { label: string; score: number } | null = null;
  const trafficMatches: Array<{ family: TrafficSoundFamily; label: string; score: number }> = [];

  for (const cat of categories) {
    if (isNonTrafficDistractorLabel(cat.categoryName)) {
      if (!topDistractor || cat.score > topDistractor.score) {
        topDistractor = { label: cat.categoryName, score: cat.score };
      }
      continue;
    }

    const family = mapAudioSetLabelToFamily(cat.categoryName);
    if (family && cat.score >= minConfidence) {
      trafficMatches.push({ family, label: cat.categoryName, score: cat.score });
    }
  }

  const topTrafficScore =
    trafficMatches.length > 0 ? Math.max(...trafficMatches.map((m) => m.score)) : 0;

  // Reject only when a distractor is genuinely strong (>= 0.55) AND clearly dominates traffic
  // (weak background speech, wind, or music must not suppress valid traffic predictions).
  if (
    topDistractor &&
    topDistractor.score >= 0.55 &&
    (topTrafficScore === 0 || topDistractor.score >= topTrafficScore * 1.15)
  ) {
    return {
      accepted: false,
      families: [],
      matchedLabels: [],
      topConfidence: topTrafficScore,
      suppressedByDistractor: topDistractor.label,
    };
  }

  if (trafficMatches.length === 0) {
    return {
      accepted: false,
      families: [],
      matchedLabels: [],
      topConfidence: 0,
      suppressedByDistractor: null,
    };
  }

  // Sort strongest confidence first
  trafficMatches.sort((a, b) => b.score - a.score);

  const selectedFamilies: TrafficSoundFamily[] = [];
  const selectedLabels: string[] = [];
  let propulsionAdded = false;

  for (const match of trafficMatches) {
    if (PROPULSION_FAMILIES.has(match.family)) {
      // Collapse overlapping engine / rev / motorcycle / vehicle labels within one slice
      if (propulsionAdded) continue;
      propulsionAdded = true;
    }
    if (!selectedFamilies.includes(match.family)) {
      selectedFamilies.push(match.family);
      selectedLabels.push(match.label);
    }
  }

  return {
    accepted: selectedFamilies.length > 0,
    families: selectedFamilies,
    matchedLabels: selectedLabels,
    topConfidence: trafficMatches[0].score,
    suppressedByDistractor: null,
  };
}

interface TrafficSampleEntry {
  bucketSec: number;
  atMs: number;
  families: TrafficSoundFamily[];
  topConfidence: number;
}

/**
 * Stateful hysteresis & temporal aggregation engine managing:
 * NORMAL -> POSSIBLE_TRAFFIC -> TRAFFIC_NOISE_MODE -> RECOVERING -> NORMAL
 */
export class EnvironmentalTrafficEngine {
  private config: TrafficDetectionConfig;
  private state: TrafficEnvironmentState = 'NORMAL';
  private activationSource: TrafficActivationSource = 'NONE';
  private samples: TrafficSampleEntry[] = [];
  private lastTrafficEvidenceAt = 0;
  private lastAnnouncementAt = -Infinity;
  private episodeId = 0;
  private episodeAnnounced = false;
  private latestConfidence = 0;
  private acousticSeenDuringManual = false;

  constructor(config: Partial<TrafficDetectionConfig> = {}) {
    this.config = { ...DEFAULT_TRAFFIC_DETECTION_CONFIG, ...config };
  }

  getConfig(): TrafficDetectionConfig {
    return { ...this.config };
  }

  updateConfig(partial: Partial<TrafficDetectionConfig>): void {
    this.config = { ...this.config, ...partial };
  }

  setSensitivity(level: TrafficSensitivityLevel): void {
    this.updateConfig(TRAFFIC_SENSITIVITY_PRESETS[level]);
  }

  getState(): TrafficEnvironmentState {
    return this.state;
  }

  /**
   * Manually activates TRAFFIC_NOISE_MODE from a spoken command or button press.
   * Respects once-per-episode announcement tracking and 30s cooldown.
   */
  activateManual(mode: 'STUCK' | 'AHEAD', nowMs = Date.now()): TrafficEngineSnapshot {
    const entering = this.state !== 'TRAFFIC_NOISE_MODE';
    if (entering) {
      this.episodeId += 1;
      this.episodeAnnounced = false;
    }
    this.state = 'TRAFFIC_NOISE_MODE';
    this.activationSource = mode === 'STUCK' ? 'MANUAL_STUCK' : 'MANUAL_AHEAD';
    this.lastTrafficEvidenceAt = nowMs;
    this.acousticSeenDuringManual = false;
    return this.buildSnapshot(nowMs);
  }

  /**
   * Verbally or manually clears traffic mode back to NORMAL immediately.
   */
  clearManual(nowMs = Date.now()): TrafficEngineSnapshot {
    this.state = 'NORMAL';
    this.activationSource = 'NONE';
    this.samples = [];
    this.latestConfidence = 0;
    this.acousticSeenDuringManual = false;
    this.episodeAnnounced = false;
    return this.buildSnapshot(nowMs);
  }

  /**
   * Marks the current episode's notification as delivered and updates cooldown timestamp.
   */
  markEpisodeAnnounced(nowMs = Date.now()): void {
    this.episodeAnnounced = true;
    this.lastAnnouncementAt = nowMs;
  }

  /**
   * Processes a 1Hz classifier evaluation and updates hysteresis state.
   */
  ingestEvaluation(evaluation: SliceTrafficEvaluation, nowMs = Date.now()): TrafficEngineSnapshot {
    const pruneCutoff = nowMs - this.config.rollingWindowMs - 1000;
    this.samples = this.samples.filter((s) => s.atMs >= pruneCutoff);

    if (evaluation.accepted && evaluation.families.length > 0) {
      const bucketSec = Math.floor(nowMs / 1000);
      const existingIdx = this.samples.findIndex((s) => s.bucketSec === bucketSec);
      const entry: TrafficSampleEntry = {
        bucketSec,
        atMs: nowMs,
        families: evaluation.families,
        topConfidence: evaluation.topConfidence,
      };
      if (existingIdx >= 0) {
        this.samples[existingIdx] = entry;
      } else {
        this.samples.push(entry);
      }

      this.lastTrafficEvidenceAt = nowMs;
      this.latestConfidence = evaluation.topConfidence;
      if (this.activationSource === 'MANUAL_STUCK' || this.activationSource === 'MANUAL_AHEAD') {
        this.acousticSeenDuringManual = true;
      }
    } else {
      this.latestConfidence = evaluation.topConfidence;
    }

    this.evaluateTransitions(nowMs);
    return this.buildSnapshot(nowMs);
  }

  /**
   * Advances time when audio frames remain quiet without new classifier detections.
   */
  tickQuiet(nowMs = Date.now()): TrafficEngineSnapshot {
    return this.ingestEvaluation(
      {
        accepted: false,
        families: [],
        matchedLabels: [],
        topConfidence: 0,
        suppressedByDistractor: null,
      },
      nowMs
    );
  }

  private evaluateTransitions(nowMs: number): void {
    const winStart = nowMs - this.config.rollingWindowMs;
    const samplesInWindow = this.samples.filter((s) => s.atMs >= winStart);

    const distinctBuckets = new Set(samplesInWindow.map((s) => s.bucketSec)).size;
    const distinctFamilies = new Set<TrafficSoundFamily>();
    for (const s of samplesInWindow) {
      for (const f of s.families) distinctFamilies.add(f);
    }

    const meetsSustainedThreshold =
      distinctFamilies.size >= this.config.minDistinctFamilies &&
      distinctBuckets >= this.config.minSustainedSeconds;

    const quietDurationMs =
      this.lastTrafficEvidenceAt > 0 ? Math.max(0, nowMs - this.lastTrafficEvidenceAt) : Infinity;

    if (this.state === 'NORMAL') {
      if (meetsSustainedThreshold) {
        this.enterAcousticTrafficMode();
      } else if (samplesInWindow.length > 0) {
        this.state = 'POSSIBLE_TRAFFIC';
      }
      return;
    }

    if (this.state === 'POSSIBLE_TRAFFIC') {
      if (meetsSustainedThreshold) {
        this.enterAcousticTrafficMode();
      } else if (samplesInWindow.length === 0) {
        this.state = 'NORMAL';
        this.activationSource = 'NONE';
      }
      return;
    }

    if (this.state === 'TRAFFIC_NOISE_MODE') {
      const isManualWithoutRealNoise =
        (this.activationSource === 'MANUAL_STUCK' || this.activationSource === 'MANUAL_AHEAD') &&
        !this.acousticSeenDuringManual;

      if (!isManualWithoutRealNoise && quietDurationMs >= this.config.recoveryHysteresisMs) {
        this.state = 'RECOVERING';
      }
      return;
    }

    if (this.state === 'RECOVERING') {
      if (
        samplesInWindow.some((s) => s.atMs > nowMs - 1200) ||
        meetsSustainedThreshold
      ) {
        // Resumed noisy traffic inside same episode; stay silent until episode ends
        this.state = 'TRAFFIC_NOISE_MODE';
        return;
      }

      if (quietDurationMs >= this.config.recoveryQuietMs) {
        this.state = 'NORMAL';
        this.activationSource = 'NONE';
        this.samples = [];
        this.acousticSeenDuringManual = false;
      }
    }
  }

  private enterAcousticTrafficMode(): void {
    if (this.state !== 'TRAFFIC_NOISE_MODE') {
      this.episodeId += 1;
      this.episodeAnnounced = false;
    }
    this.state = 'TRAFFIC_NOISE_MODE';
    this.activationSource = 'ACOUSTIC';
  }

  private buildSnapshot(nowMs: number): TrafficEngineSnapshot {
    const winStart = nowMs - this.config.rollingWindowMs;
    const samplesInWindow = this.samples.filter((s) => s.atMs >= winStart);

    const famSet = new Set<TrafficSoundFamily>();
    for (const s of samplesInWindow) {
      for (const f of s.families) famSet.add(f);
    }

    const activeSecondsInWindow = new Set(samplesInWindow.map((s) => s.bucketSec)).size;

    const cooldownPassed = nowMs - this.lastAnnouncementAt >= this.config.notificationCooldownMs;
    const shouldAnnounceEpisode =
      this.state === 'TRAFFIC_NOISE_MODE' && !this.episodeAnnounced && cooldownPassed;

    const quietDurationMs =
      this.lastTrafficEvidenceAt > 0 ? Math.max(0, nowMs - this.lastTrafficEvidenceAt) : 0;
    const recoveryRemainingMs =
      this.state === 'RECOVERING'
        ? Math.max(0, this.config.recoveryQuietMs - quietDurationMs)
        : 0;

    return {
      state: this.state,
      activationSource: this.activationSource,
      activeFamilies: Array.from(famSet),
      activeSecondsInWindow,
      windowSeconds: Math.round(this.config.rollingWindowMs / 1000),
      requiredSustainedSeconds: this.config.minSustainedSeconds,
      latestConfidence: this.latestConfidence,
      episodeId: this.episodeId,
      shouldAnnounceEpisode,
      recoveryRemainingMs,
    };
  }
}
