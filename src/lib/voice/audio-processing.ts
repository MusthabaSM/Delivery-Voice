import {
  mapAudioSetLabelToFamily,
  type RawAudioCategory,
} from '@/lib/voice/traffic-noise-engine';

export const TARGET_SAMPLE_RATE = 16000;
/**
 * YAMNet processes 0.975s frames (15,600 samples @ 16 kHz). Using an exact 15,600-sample
 * window avoids generating a trailing 25ms zero-padded tail chunk on every 1 Hz classify() call.
 */
export const YAMNET_WINDOW_SAMPLES = 15600;

export interface ClassifierChunkLike {
  classifications?: Array<{
    categories?: Array<{
      categoryName: string;
      score: number;
    }>;
  }>;
}

export interface PcmAmplitudeStats {
  rms: number;
  peak: number;
  micLevelPct: number;
}

export function computePcmStats(samples: Float32Array): PcmAmplitudeStats {
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    const abs = v < 0 ? -v : v;
    if (abs > peak) peak = abs;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, samples.length));
  const micLevelPct = Math.min(100, Math.round(Math.sqrt(rms) * 220));
  return { rms, peak, micLevelPct };
}

/**
 * Downsamples mono PCM samples to 16 kHz into a circular buffer using boxcar averaging
 * when decimating (`inputRate > 16 kHz`) to avoid high-frequency aliasing at integer ratios
 * such as 48 kHz -> 16 kHz, and linear interpolation if upsampling.
 */
export function writeDownsampledIntoRing(
  input: Float32Array,
  inputRate: number,
  ring: Float32Array,
  writePosRef: { current: number }
): number {
  if (input.length === 0) return 0;

  if (inputRate <= TARGET_SAMPLE_RATE + 100 && inputRate >= TARGET_SAMPLE_RATE - 100) {
    for (let i = 0; i < input.length; i++) {
      ring[writePosRef.current] = input[i];
      writePosRef.current = (writePosRef.current + 1) % ring.length;
    }
    return input.length;
  }

  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outCount = Math.floor(input.length / ratio);
  if (outCount <= 0) return 0;

  if (ratio > 1) {
    for (let j = 0; j < outCount; j++) {
      const start = Math.floor(j * ratio);
      const end = Math.min(input.length, Math.max(start + 1, Math.floor((j + 1) * ratio)));
      let sum = 0;
      for (let k = start; k < end; k++) {
        sum += input[k];
      }
      ring[writePosRef.current] = sum / (end - start);
      writePosRef.current = (writePosRef.current + 1) % ring.length;
    }
    return outCount;
  }

  for (let j = 0; j < outCount; j++) {
    const srcPos = j * ratio;
    const i0 = Math.floor(srcPos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = srcPos - i0;
    ring[writePosRef.current] = input[i0] * (1 - frac) + input[i1] * frac;
    writePosRef.current = (writePosRef.current + 1) % ring.length;
  }
  return outCount;
}

/**
 * Produces a contiguous 16 kHz mono Float32Array from any decoded sample rate.
 */
export function downsampleMonoTo16kHz(input: Float32Array, inputRate: number): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  if (inputRate <= TARGET_SAMPLE_RATE + 100 && inputRate >= TARGET_SAMPLE_RATE - 100) {
    return input;
  }
  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outCount = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outCount);
  const posRef = { current: 0 };
  writeDownsampledIntoRing(input, inputRate, out, posRef);
  return out;
}

/**
 * Merges raw YAMNet predictions across all returned sub-windows/heads without threshold filtering,
 * keeping the peak score for each AudioSet label sorted descending.
 */
export function extractCategoriesFromClassifierResults(
  results: ClassifierChunkLike[] | null | undefined
): RawAudioCategory[] {
  const mergedScores = new Map<string, number>();

  for (const chunk of results ?? []) {
    for (const head of chunk.classifications ?? []) {
      for (const cat of head.categories ?? []) {
        if (!cat.categoryName) continue;
        const prev = mergedScores.get(cat.categoryName) ?? 0;
        if (cat.score > prev) {
          mergedScores.set(cat.categoryName, cat.score);
        }
      }
    }
  }

  return Array.from(mergedScores.entries())
    .map(([categoryName, score]) => ({ categoryName, score }))
    .sort((a, b) => b.score - a.score);
}

export function extractTrafficCandidatesBelowThreshold(
  categories: RawAudioCategory[],
  minConfidence: number
): Array<{ label: string; score: number }> {
  return categories
    .filter((c) => c.score >= 0.02 && c.score < minConfidence && mapAudioSetLabelToFamily(c.categoryName) !== null)
    .slice(0, 4)
    .map((c) => ({ label: c.categoryName, score: c.score }));
}

/**
 * Formats Errors, browser script/resource Events, or unknown rejections into readable diagnostics.
 */
export function formatUnknownErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  if (err && typeof err === 'object') {
    const maybeEvent = err as { type?: unknown; message?: unknown; target?: { src?: unknown } };
    if (typeof maybeEvent.message === 'string' && maybeEvent.message.trim()) {
      return maybeEvent.message.trim();
    }
    if (typeof maybeEvent.type === 'string') {
      const src =
        maybeEvent.target && typeof maybeEvent.target.src === 'string'
          ? ` (${maybeEvent.target.src})`
          : '';
      return `Resource load event "${maybeEvent.type}"${src}`;
    }
  }
  return fallback;
}
