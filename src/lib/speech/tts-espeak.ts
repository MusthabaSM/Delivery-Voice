import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type EspeakLang = 'en' | 'ta' | 'hi';

const ESPEAK_VOICE_MAP: Record<EspeakLang, string> = {
  en: 'en',
  ta: 'ta',
  hi: 'hi',
};

const MAX_TEXT_LENGTH = 300;
const EXEC_TIMEOUT_MS = 5000;
const MAX_CONCURRENT_PROCESSES = 3;
const MAX_REASONABLE_DURATION_SECONDS = 120;

let activeProcesses = 0;

export class EspeakInputError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface WavMetadata {
  totalBytes: number;
  riffChunkSize: number;
  fmtChunkSize: number;
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  bitsPerSample: number;
  dataChunkOffset: number;
  declaredDataBytes: number;
  actualDataBytes: number;
  durationSeconds: number;
}

export function validateEspeakRequest(lang: unknown, text: unknown): { voice: string; safeText: string } {
  if (typeof lang !== 'string' || !(lang in ESPEAK_VOICE_MAP)) {
    throw new EspeakInputError('Unsupported language. Allowed values: en, ta, hi.', 400);
  }
  if (typeof text !== 'string') {
    throw new EspeakInputError('Text must be a string.', 400);
  }

  // Strip ASCII control characters and collapse whitespace
  const cleaned = text.replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    throw new EspeakInputError('Text must not be empty.', 400);
  }
  if (cleaned.length > MAX_TEXT_LENGTH) {
    throw new EspeakInputError(`Text exceeds max length of ${MAX_TEXT_LENGTH} characters.`, 400);
  }

  // Defense-in-depth against CLI flag interpretation even with `--`
  const safeText = cleaned.startsWith('-') ? ` ${cleaned}` : cleaned;

  return {
    voice: ESPEAK_VOICE_MAP[lang as EspeakLang],
    safeText,
  };
}

/**
 * Inspects a RIFF/WAVE buffer, repairs streaming placeholder chunk sizes (e.g., 0x7ffff000)
 * so RIFF and data chunk sizes match actual payload bytes, and verifies reasonable duration.
 */
export function finalizeAndInspectWav(rawBuffer: Buffer): { wavBuffer: Buffer; meta: WavMetadata } {
  if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length < 44) {
    throw new EspeakInputError('eSpeak NG returned a truncated WAV buffer.', 500);
  }

  const riff = rawBuffer.subarray(0, 4).toString('ascii');
  const wave = rawBuffer.subarray(8, 12).toString('ascii');
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    throw new EspeakInputError('eSpeak NG output did not contain valid RIFF/WAVE headers.', 500);
  }

  let offset = 12;
  let fmtOffset = -1;
  let fmtChunkSize = 0;
  let dataOffset = -1;

  while (offset + 8 <= rawBuffer.length) {
    const chunkId = rawBuffer.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = rawBuffer.readUInt32LE(offset + 4);

    if (chunkId === 'fmt ') {
      fmtOffset = offset;
      fmtChunkSize = chunkSize;
      if (offset + 8 + chunkSize > rawBuffer.length || chunkSize < 16) {
        throw new EspeakInputError('Invalid WAV fmt chunk.', 500);
      }
      offset += 8 + chunkSize + (chunkSize % 2);
      continue;
    }

    if (chunkId === 'data') {
      dataOffset = offset;
      break;
    }

    if (offset + 8 + chunkSize > rawBuffer.length) {
      throw new EspeakInputError(`Malformed WAV chunk "${chunkId}".`, 500);
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (fmtOffset === -1 || dataOffset === -1) {
    throw new EspeakInputError('WAV buffer is missing required fmt or data chunks.', 500);
  }

  const audioFormat = rawBuffer.readUInt16LE(fmtOffset + 8);
  const channels = rawBuffer.readUInt16LE(fmtOffset + 10);
  const sampleRate = rawBuffer.readUInt32LE(fmtOffset + 12);
  const byteRate = rawBuffer.readUInt32LE(fmtOffset + 16);
  const bitsPerSample = rawBuffer.readUInt16LE(fmtOffset + 22);

  if (sampleRate <= 0 || byteRate <= 0 || channels <= 0) {
    throw new EspeakInputError('Invalid WAV audio format metadata.', 500);
  }

  const actualDataBytes = rawBuffer.length - (dataOffset + 8);
  if (actualDataBytes <= 0) {
    throw new EspeakInputError('WAV buffer contains empty audio payload.', 500);
  }

  const expectedRiffSize = rawBuffer.length - 8;
  const currentRiffSize = rawBuffer.readUInt32LE(4);
  const currentDataSize = rawBuffer.readUInt32LE(dataOffset + 4);

  const wavBuffer = Buffer.from(rawBuffer);
  if (currentRiffSize !== expectedRiffSize) {
    wavBuffer.writeUInt32LE(expectedRiffSize, 4);
  }
  if (currentDataSize !== actualDataBytes) {
    wavBuffer.writeUInt32LE(actualDataBytes, dataOffset + 4);
  }

  const durationSeconds = actualDataBytes / byteRate;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > MAX_REASONABLE_DURATION_SECONDS) {
    throw new EspeakInputError(
      `Synthesized WAV duration (${durationSeconds.toFixed(2)}s) is outside reasonable bounds.`,
      500
    );
  }

  return {
    wavBuffer,
    meta: {
      totalBytes: wavBuffer.length,
      riffChunkSize: wavBuffer.readUInt32LE(4),
      fmtChunkSize,
      audioFormat,
      channels,
      sampleRate,
      byteRate,
      bitsPerSample,
      dataChunkOffset: dataOffset,
      declaredDataBytes: wavBuffer.readUInt32LE(dataOffset + 4),
      actualDataBytes,
      durationSeconds,
    },
  };
}

export async function synthesizeEspeakWav(
  lang: unknown,
  text: unknown
): Promise<{ wavBuffer: Buffer; meta: WavMetadata }> {
  const { voice, safeText } = validateEspeakRequest(lang, text);

  if (activeProcesses >= MAX_CONCURRENT_PROCESSES) {
    throw new EspeakInputError('TTS synthesizer busy; too many concurrent requests.', 429);
  }

  activeProcesses += 1;
  let tmpDir: string | null = null;
  try {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dv-espeak-'));
    const outPath = path.join(tmpDir, 'speech.wav');

    await execFileAsync(
      'espeak-ng',
      ['-v', voice, '-s', '150', '-w', outPath, '--', safeText],
      {
        encoding: 'utf8',
        timeout: EXEC_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
      }
    ).catch((err: unknown) => {
      const code = (err as { code?: string })?.code;
      if (code === 'ENOENT') {
        throw new EspeakInputError('eSpeak NG binary is unavailable in this environment.', 503);
      }
      throw err;
    });

    const rawWav = await fs.readFile(outPath);
    return finalizeAndInspectWav(rawWav);
  } finally {
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
    activeProcesses = Math.max(0, activeProcesses - 1);
  }
}

export async function probeEspeakAvailability(): Promise<{ available: boolean; version: string | null }> {
  try {
    const { stdout } = await execFileAsync('espeak-ng', ['--version'], {
      encoding: 'utf8',
      timeout: 2000,
    });
    return { available: true, version: stdout.trim().split('\n')[0] || 'espeak-ng' };
  } catch {
    return { available: false, version: null };
  }
}
