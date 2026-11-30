export interface RecentSpokenUtterance {
  norm: string;
  at: number;
}

export const ECHO_WINDOW_MS = 6500;
export const POST_TTS_GRACE_MS = 950;

const SHORT_CONFIRMATION_OR_CONTROL_TOKENS = new Set([
  'yes',
  'yeah',
  'yep',
  'yup',
  'yas',
  'yah',
  'sure',
  'no',
  'nope',
  'nah',
  'cancel',
  'repeat',
  'pardon',
  'stop',
  'wait',
  'pause',
  'park',
  'parked',
  'traffic',
  'clear',
  'cleared',
  'resume',
  'resuming',
  'move',
  'moving',
  'continue',
  'undo',
  'left',
  'right',
  'front',
  'back',
  'save',
  'correct',
  'ok',
  'okay',
  'haan',
  'hanji',
  'theek',
  'thik',
  'sahi',
  'nahi',
  'seri',
  'illa',
  'aama',
  'aamam',
  'ஆமா',
  'ஆம்',
  'சரி',
  'இல்லை',
  'வேண்டாம்',
  'हाँ',
  'हां',
  'ठीक',
  'सही',
  'नहीं',
]);

const FILLER_ONLY_WORDS = new Set([
  'uh',
  'um',
  'umm',
  'er',
  'erm',
  'ah',
  'oh',
  'hmm',
  'hm',
  'mhm',
  'huh',
  'like',
  'so',
  'well',
]);

export function normalizeEchoToken(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTokenEditOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  if (i < a.length || j < b.length) edits += 1;
  return edits <= 1;
}

/**
 * Returns true if the speech input is empty, punctuation-only, or pure conversational filler ("um", "hmm")
 * that should be ignored silently without interrupting or triggering spoken error messages.
 */
export function isNoiseOrIncompleteUtterance(rawTranscript: string): boolean {
  const norm = normalizeEchoToken(rawTranscript);
  if (!norm) return true;
  const tokens = norm.split(' ').filter(Boolean);
  if (tokens.length === 0) return true;
  if (tokens.every((t) => FILLER_ONLY_WORDS.has(t))) return true;
  // Single non-command character noise ("a", "s", "k")
  if (tokens.length === 1 && tokens[0].length <= 1) return true;
  return false;
}

/**
 * Determines whether a recognized speech transcript is likely acoustic self-echo from
 * the assistant's own recent TTS output, while never suppressing genuine crisp rider replies
 * ("yes", "no", "yes save it", "repeat", "left side").
 */
export function isAssistantSelfEcho(params: {
  transcript: string;
  recentSpoken: readonly RecentSpokenUtterance[];
  nowMs: number;
  ttsActive: boolean;
  ttsEndedAtMs: number;
}): boolean {
  const { transcript, recentSpoken, nowMs, ttsActive, ttsEndedAtMs } = params;
  if (ttsActive) return true;

  const norm = normalizeEchoToken(transcript);
  if (!norm) return true;

  const activeSpoken = recentSpoken.filter((r) => nowMs - r.at <= ECHO_WINDOW_MS && r.norm);
  if (activeSpoken.length === 0) return false;

  const candTokens = norm.split(' ').filter(Boolean);
  if (candTokens.length === 0) return true;

  const withinGrace = ttsEndedAtMs > 0 && nowMs - ttsEndedAtMs <= POST_TTS_GRACE_MS;

  // Never block crisp standalone/2-word rider controls unless they literally repeat multi-word prompt verbatim
  const isCrispControlOrConfirm =
    candTokens.length <= 2 && candTokens.every((t) => SHORT_CONFIRMATION_OR_CONTROL_TOKENS.has(t));

  for (const spoken of activeSpoken) {
    if (norm === spoken.norm && norm.length >= 6) {
      return true;
    }
    if (norm.length >= 10 && spoken.norm.includes(norm) && !isCrispControlOrConfirm && (withinGrace || candTokens.length >= 3)) {
      return true;
    }
    if (spoken.norm.length >= 12 && norm.includes(spoken.norm)) {
      return true;
    }

    const spokenTokens = spoken.norm.split(' ').filter(Boolean);
    if (candTokens.length >= 2 && spokenTokens.length >= 2 && !isCrispControlOrConfirm) {
      let overlap = 0;
      for (const ct of candTokens) {
        if (spokenTokens.some((st) => st === ct || isTokenEditOne(ct, st))) {
          overlap += 1;
        }
      }
      const containment = overlap / candTokens.length;
      if (containment >= 0.65 && (candTokens.length >= 3 || (withinGrace && overlap >= 2))) {
        return true;
      }
    }

    // Within tight speaker decay grace (<550ms after TTS ends), block single long echo words
    // (e.g. "navigation", "recognized", "delivery") that do not belong to confirmation/control whitelist
    if (
      withinGrace &&
      candTokens.length === 1 &&
      !isCrispControlOrConfirm &&
      candTokens[0].length >= 6 &&
      spokenTokens.some((st) => st === candTokens[0] || isTokenEditOne(candTokens[0], st))
    ) {
      return true;
    }
  }

  return false;
}

export interface BargeInEvaluationParams {
  transcript: string;
  isFinal: boolean;
  confidence?: number;
  recentSpoken: readonly RecentSpokenUtterance[];
  activeSpokenText: string | null;
  nowMs: number;
  ttsStartedAtMs: number;
  pendingDialogKind?: string | null;
  isHighConfidenceCommand: boolean;
  isDirectConfirmOrControl: boolean;
}

export interface BargeInEvaluationResult {
  allow: boolean;
  reason: string;
}

/**
 * Evaluates speech recognized WHILE the assistant is speaking to distinguish
 * genuine rider barge-in from speaker feedback echo and ambient noise.
 */
export function evaluateBargeInCandidate(params: BargeInEvaluationParams): BargeInEvaluationResult {
  const {
    transcript,
    isFinal,
    confidence,
    recentSpoken,
    activeSpokenText,
    nowMs,
    ttsStartedAtMs,
    pendingDialogKind,
    isHighConfidenceCommand,
    isDirectConfirmOrControl,
  } = params;

  if (isNoiseOrIncompleteUtterance(transcript)) {
    return { allow: false, reason: 'Ignored noise or incomplete utterance during playback' };
  }

  const norm = normalizeEchoToken(transcript);
  if (!norm) {
    return { allow: false, reason: 'Empty normalized utterance' };
  }
  const candTokens = norm.split(' ').filter(Boolean);
  const isCrispControl =
    candTokens.length <= 2 && candTokens.every((t) => SHORT_CONFIRMATION_OR_CONTROL_TOKENS.has(t));

  // Build corpus of active/recent TTS output so speaker feedback cannot interrupt itself
  const activeNorm = activeSpokenText ? normalizeEchoToken(activeSpokenText) : '';
  const spokenCorpus: string[] = [];
  if (activeNorm) spokenCorpus.push(activeNorm);
  for (const r of recentSpoken) {
    if (nowMs - r.at <= ECHO_WINDOW_MS && r.norm && r.norm !== activeNorm) {
      spokenCorpus.push(r.norm);
    }
  }

  for (const spokenNorm of spokenCorpus) {
    if (!spokenNorm) continue;
    const spokenTokens = spokenNorm.split(' ').filter(Boolean);

    // Identical or near-verbatim repeat of assistant prompt
    if (norm === spokenNorm || (norm.length >= 6 && spokenNorm.includes(norm) && !isCrispControl)) {
      return { allow: false, reason: 'Blocked assistant TTS self-echo match' };
    }
    if (spokenNorm.length >= 10 && norm.includes(spokenNorm)) {
      return { allow: false, reason: 'Blocked compound assistant TTS self-echo' };
    }

    if (candTokens.length >= 2 && spokenTokens.length >= 2 && !isCrispControl) {
      let overlap = 0;
      for (const ct of candTokens) {
        if (spokenTokens.some((st) => st === ct || isTokenEditOne(ct, st))) {
          overlap += 1;
        }
      }
      const containment = overlap / candTokens.length;
      if (containment >= 0.45) {
        return { allow: false, reason: 'Blocked overlapping TTS speaker leakage' };
      }
    }

    // Single non-command token overlapping active TTS words is likely speaker leakage
    if (
      candTokens.length === 1 &&
      !isCrispControl &&
      !isDirectConfirmOrControl &&
      spokenTokens.some((st) => st === candTokens[0] || isTokenEditOne(candTokens[0], st))
    ) {
      return { allow: false, reason: 'Blocked single echo word from active TTS' };
    }
  }

  // Require real command confidence or active free-text capture before cancelling assistant speech
  const inCaptureDialog =
    pendingDialogKind === 'AWAITING_LANDMARK_NAME' ||
    pendingDialogKind === 'AWAITING_LANDMARK_DIRECTIONS' ||
    pendingDialogKind === 'AWAITING_ENTRANCE_DESCRIPTION';

  if (isDirectConfirmOrControl || isHighConfidenceCommand) {
    // Wait a tiny initial window if this is an unfinalized interim echo risk inside the first 280ms
    if (!isFinal && ttsStartedAtMs > 0 && nowMs - ttsStartedAtMs < 280 && activeNorm.includes(norm)) {
      return { allow: false, reason: 'Waiting for echo stabilization on early interim' };
    }
    return { allow: true, reason: 'Genuine rider command barge-in' };
  }

  if (
    inCaptureDialog &&
    isFinal &&
    candTokens.length >= 2 &&
    (confidence === undefined || confidence >= 0.55)
  ) {
    return { allow: true, reason: 'Genuine capture description barge-in' };
  }

  return {
    allow: false,
    reason: isFinal ? 'Non-command speech ignored while speaking' : 'Low-confidence interim ignored while speaking',
  };
}
