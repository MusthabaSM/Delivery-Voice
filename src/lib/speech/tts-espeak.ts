import { execFile } from 'node:child_process';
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

let activeProcesses = 0;

export class EspeakInputError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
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

export async function synthesizeEspeakWav(lang: unknown, text: unknown): Promise<Buffer> {
  const { voice, safeText } = validateEspeakRequest(lang, text);

  if (activeProcesses >= MAX_CONCURRENT_PROCESSES) {
    throw new EspeakInputError('TTS synthesizer busy; too many concurrent requests.', 429);
  }

  activeProcesses += 1;
  try {
    const { stdout } = await execFileAsync(
      'espeak-ng',
      ['-v', voice, '-s', '150', '--stdout', '--', safeText],
      {
        encoding: 'buffer',
        timeout: EXEC_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
      }
    );

    if (!Buffer.isBuffer(stdout) || stdout.length < 44) {
      throw new EspeakInputError('eSpeak NG returned an invalid WAV buffer.', 500);
    }

    const riff = stdout.subarray(0, 4).toString('ascii');
    const wave = stdout.subarray(8, 12).toString('ascii');
    if (riff !== 'RIFF' || wave !== 'WAVE') {
      throw new EspeakInputError('eSpeak NG output did not contain valid RIFF/WAVE headers.', 500);
    }

    return stdout;
  } finally {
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
