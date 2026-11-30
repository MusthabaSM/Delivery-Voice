import type { VoiceCommandIntent, CommandClassificationContext } from '@/lib/voice/command-intent';

export type ConfidenceBand = 'HIGH' | 'MEDIUM' | 'LOW';

export type CommandContextTag =
  | 'PRE_DELIVERY'
  | 'NAVIGATING'
  | 'ARRIVED'
  | 'PARKED'
  | 'TRAFFIC_MODE'
  | 'CONFIRM_PENDING'
  | 'GLOBAL';

export interface CommandVocabEntry {
  id: string;
  intent: VoiceCommandIntent;
  humanLabel: string;
  phrases: string[];
  contexts: CommandContextTag[];
  /** Critical actions require stricter confidence & reject medium auto-execution */
  safetyCritical?: boolean;
  /** Confirmative phrases ("yes", "save hit", "yas") only valid when confirmation/parking dialog is pending */
  requiresPendingDialog?: boolean;
  /** Commands suppressed when negative phrasing ("don't", "not") is present */
  respectsNegation?: boolean;
  /** Polarity group keys used to avoid confusing opposite meanings (e.g. START vs PAUSE, LEFT vs RIGHT) */
  exclusiveDirectionTokens?: string[];
}

export interface RecognitionCandidate {
  transcript: string;
  confidence?: number;
}

export interface CommandEvaluationResult {
  chosenTranscript: string;
  alternativesConsidered: RecognitionCandidate[];
  normalizedTranscript: string;
  intent: VoiceCommandIntent;
  confidenceBand: ConfidenceBand;
  similarityScore: number;
  closestCommandId: string | null;
  closestCommandLabel: string | null;
  clarificationQuestion: string | null;
  rejectionReason: string | null;
}

const COMPOUND_REPAIRS = new Map<string, string>([
  ['land mark', 'landmark'],
  ['land marks', 'landmarks'],
  ['name board', 'nameboard'],
  ['side walk', 'sidewalk'],
  ['under pass', 'underpass'],
  ['over bridge', 'overbridge'],
  ['cross road', 'crossroad'],
  ['deliver y', 'delivery'],
  ['startdelivery', 'start delivery'],
  ['parkhere', 'park here'],
  ['pausegps', 'pause gps'],
  ['resumejourney', 'resume journey'],
  ['trafficclear', 'traffic clear'],
  ['addlandmark', 'add landmark'],
  ['saveit', 'save it'],
]);

const FILLER_TOKENS = new Set([
  'um',
  'uh',
  'ah',
  'er',
  'erm',
  'hmm',
  'hey',
  'hi',
  'hello',
  'please',
  'kindly',
  'just',
  'actually',
  'basically',
  'literally',
  'assistant',
  'voice',
  'system',
  'can',
  'could',
  'would',
  'will',
  'you',
  'the',
  'a',
  'an',
  'to',
  'of',
  'for',
  'my',
  'me',
  'now',
  'then',
  'so',
  'well',
  'bro',
  'boss',
  'sir',
  'ji',
]);

const NON_LATIN_SCRIPT_RE = /[\u0B80-\u0BFF\u0900-\u097F]/;

export function normalizeCommandText(raw: string): string {
  let text = raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[.,!?;:/\\()[\]{}"“”–—-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  for (const [splitForm, merged] of COMPOUND_REPAIRS.entries()) {
    if (text.includes(splitForm)) {
      text = text.replaceAll(splitForm, merged);
    }
  }
  return text.replace(/\s+/g, ' ').trim();
}

export function extractComparisonTokens(norm: string): string[] {
  const tokens = norm.split(/\s+/).filter(Boolean);
  const filtered = tokens.filter((t) => !FILLER_TOKENS.has(t));
  // Preserve tokens if filler stripping removed everything (e.g. "hey")
  return filtered.length > 0 ? filtered : tokens;
}

/**
 * Lightweight English phonetic key inspired by Metaphone/Soundex for ASCII words >= 2 chars.
 * Never invoked for Tamil/Devanagari non-Latin scripts.
 */
export function englishPhoneticKey(word: string): string {
  if (!word || NON_LATIN_SCRIPT_RE.test(word) || !/^[a-z]+$/.test(word)) {
    return word;
  }

  let w = word;
  // Common ASR phonetic confusions: "yas"~"yes", "livery"~"delivery", silent initial h ("hit"~"it")
  w = w.replace(/^(kn|gn|pn|wr)/, (m) => m.slice(1));
  w = w.replace(/^h(?=[aeiou])/, '');
  w = w.replace(/ph/g, 'f');
  w = w.replace(/gh(?=[aeiou]|$)/g, '');
  w = w.replace(/ear/g, 'er');
  w = w.replace(/ere/g, 'er');
  w = w.replace(/ee|ea|ie|ei/g, 'i');
  w = w.replace(/ck|q/g, 'k');
  w = w.replace(/c(?=[eiy])/g, 's');
  w = w.replace(/c/g, 'k');
  w = w.replace(/z/g, 's');
  w = w.replace(/v|w/g, 'v');
  w = w.replace(/ing$/, 'n');
  w = w.replace(/ed$/, 'd');
  w = w.replace(/(.)\1+/g, '$1');

  if (w.length <= 2) return w;
  const first = w[0];
  const restConsonants = w
    .slice(1)
    .replace(/[aeiouy]+/g, '')
    .replace(/h+/g, '');
  return `${first}${restConsonants}`.slice(0, 6) || w;
}

export function damerauLevenshteinDistance(a: string, b: string): number {
  const al = a.length;
  const bl = b.length;
  if (al === 0) return bl;
  if (bl === 0) return al;

  const dp: number[][] = Array.from({ length: al + 1 }, () => Array<number>(bl + 1).fill(0));
  for (let i = 0; i <= al; i += 1) dp[i][0] = i;
  for (let j = 0; j <= bl; j += 1) dp[0][j] = j;

  for (let i = 1; i <= al; i += 1) {
    for (let j = 1; j <= bl; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + cost);
      }
      dp[i][j] = val;
    }
  }
  return dp[al][bl];
}

export function scoreSingleTokenPair(spokenTok: string, targetTok: string): number {
  if (spokenTok === targetTok) return 1;
  if (!spokenTok || !targetTok) return 0;

  const spokenNonLatin = NON_LATIN_SCRIPT_RE.test(spokenTok);
  const targetNonLatin = NON_LATIN_SCRIPT_RE.test(targetTok);
  if (spokenNonLatin || targetNonLatin) {
    if (spokenNonLatin !== targetNonLatin) return 0;
    const maxLen = Math.max(spokenTok.length, targetTok.length);
    if (maxLen < 3) return 0;
    const dist = damerauLevenshteinDistance(spokenTok, targetTok);
    return dist <= Math.floor(maxLen * 0.28) ? Math.max(0, 1 - dist / maxLen) : 0;
  }

  // Morphologically related words ("moving" vs "move", "cleared" vs "clear")
  if (
    spokenTok.length >= 4 &&
    targetTok.length >= 4 &&
    (targetTok.startsWith(spokenTok) || spokenTok.startsWith(targetTok))
  ) {
    return 0.9;
  }

  // Syllable/suffix truncation from noisy ASR (e.g. "livery" from "delivery")
  if (
    spokenTok.length >= 5 &&
    targetTok.length >= 6 &&
    (targetTok.endsWith(spokenTok) || spokenTok.endsWith(targetTok))
  ) {
    return 0.84;
  }

  const maxLen = Math.max(spokenTok.length, targetTok.length);
  const editDist = damerauLevenshteinDistance(spokenTok, targetTok);
  const editSim = 1 - editDist / maxLen;

  const phA = englishPhoneticKey(spokenTok);
  const phB = englishPhoneticKey(targetTok);
  if (phA && phB && phA === phB && (spokenTok[0] === targetTok[0] || editSim >= 0.5)) {
    return Math.max(0.86, editSim);
  }

  // Phonetic skeleton close match ("movie"~mv vs "moving"~mvn, "livery"~lvr vs "delivery"~dlvr)
  if (phA.length >= 2 && phB.length >= 2) {
    const phDist = damerauLevenshteinDistance(phA, phB);
    const phMax = Math.max(phA.length, phB.length);
    const phSim = 1 - phDist / phMax;
    if (phSim >= 0.72 && editSim >= 0.55) {
      return Math.min(0.88, editSim * 0.5 + phSim * 0.5);
    }
  }

  // Shared 4-char stem with <= 2 edits (e.g. "movie" <-> "moving")
  if (
    spokenTok.length >= 5 &&
    targetTok.length >= 5 &&
    spokenTok.slice(0, 4) === targetTok.slice(0, 4) &&
    editDist <= 2
  ) {
    return 0.78;
  }

  return editDist <= (maxLen >= 7 ? 2 : 1) && editSim >= 0.65 ? editSim : 0;
}

export const COMMAND_VOCABULARY: CommandVocabEntry[] = [
  {
    id: 'START_DELIVERY',
    intent: { type: 'START_DELIVERY' },
    humanLabel: 'start delivery',
    contexts: ['PRE_DELIVERY'],
    respectsNegation: true,
    phrases: [
      'start delivery',
      'delivery start',
      'delivery begin',
      'begin delivery',
      'launch delivery',
      'activate delivery',
      'start trip',
      'start journey',
      'start order',
      'delivery shuru karo',
      'delivery aarambikkalam',
      'delivery aarambam',
      'டெலிவரி தொடங்கு',
      'डिलीवरी शुरू करो',
    ],
  },
  {
    id: 'START_MOVING',
    intent: { type: 'START_MOVING' },
    humanLabel: 'start moving',
    contexts: ['PRE_DELIVERY', 'NAVIGATING'],
    respectsNegation: true,
    phrases: ['start moving', 'begin moving', 'moving start', 'start navigation', 'start simulation'],
  },
  {
    id: 'RESUME_NAVIGATION',
    intent: { type: 'RESUME_NAVIGATION' },
    humanLabel: 'resume navigation',
    contexts: ['NAVIGATING', 'TRAFFIC_MODE'],
    respectsNegation: true,
    phrases: [
      'resume navigation',
      'resume',
      'continue driving',
      'keep going',
      'keep moving',
      'carry on',
      'lets go',
      'move forward',
      'aage badho',
      'vandi edunga',
    ],
  },
  {
    id: 'PAUSE_NAVIGATION',
    intent: { type: 'PAUSE_NAVIGATION' },
    humanLabel: 'pause navigation',
    contexts: ['NAVIGATING', 'TRAFFIC_MODE'],
    respectsNegation: true,
    phrases: [
      'pause navigation',
      'pause',
      'stop moving',
      'stop navigation',
      'hold on',
      'wait a moment',
      'halt',
      'ruko',
      'niruththu',
    ],
  },
  {
    id: 'SLOW_DOWN',
    intent: { type: 'SLOW_DOWN' },
    humanLabel: 'slow down',
    contexts: ['NAVIGATING'],
    respectsNegation: true,
    phrases: ['slow down', 'go slower', 'reduce speed', 'decrease speed', 'medhuva', 'dheere'],
  },
  {
    id: 'SPEED_UP',
    intent: { type: 'SPEED_UP' },
    humanLabel: 'speed up',
    contexts: ['NAVIGATING'],
    respectsNegation: true,
    phrases: ['speed up', 'go faster', 'increase speed', 'vegama', 'tez chalo'],
  },
  {
    id: 'PARK_VEHICLE',
    intent: { type: 'PARK_VEHICLE' },
    humanLabel: 'park vehicle safely',
    contexts: ['NAVIGATING', 'ARRIVED'],
    respectsNegation: true,
    phrases: ['park here', 'park now', 'park vehicle', 'park safely', 'pull over', 'want to park'],
  },
  {
    id: 'CONFIRM_PARKED',
    intent: { type: 'CONFIRM_PARKED' },
    humanLabel: 'confirm safe parking',
    contexts: ['NAVIGATING', 'ARRIVED', 'CONFIRM_PENDING'],
    safetyCritical: true,
    respectsNegation: true,
    phrases: ['i am safely parked', 'safely parked', 'parked safely', 'i have parked', 'mark parked'],
  },
  {
    id: 'TRAFFIC_CLEAR',
    intent: { type: 'TRAFFIC_CLEAR' },
    humanLabel: 'traffic cleared',
    contexts: ['TRAFFIC_MODE', 'NAVIGATING'],
    respectsNegation: false,
    phrases: ['traffic cleared', 'traffic clear', 'no more traffic', 'out of traffic', 'traffic over'],
  },
  {
    id: 'TRAFFIC_AHEAD',
    intent: { type: 'TRAFFIC_AHEAD' },
    humanLabel: 'report traffic ahead',
    contexts: ['NAVIGATING'],
    phrases: ['traffic ahead', 'heavy traffic ahead', 'traffic coming up'],
  },
  {
    id: 'TRAFFIC_STOP',
    intent: { type: 'TRAFFIC_STOP' },
    humanLabel: 'stopped in traffic',
    contexts: ['NAVIGATING'],
    phrases: ['stuck in traffic', 'heavy traffic', 'traffic jam', 'stopped in traffic'],
  },
  {
    id: 'REPEAT_INSTRUCTION',
    intent: { type: 'REPEAT_INSTRUCTION' },
    humanLabel: 'repeat current guidance',
    contexts: ['GLOBAL', 'NAVIGATING', 'CONFIRM_PENDING'],
    phrases: ['repeat', 'repeat instruction', 'repeat that', 'say again', 'pardon', 'come again'],
  },
  {
    id: 'WHERE_TO_TURN',
    intent: { type: 'WHERE_TO_TURN' },
    humanLabel: 'ask next turn',
    contexts: ['NAVIGATING'],
    phrases: ['where should i turn', 'which turn', 'next turn', 'which way', 'next instruction'],
  },
  {
    id: 'NEXT_LANDMARK',
    intent: { type: 'NEXT_LANDMARK' },
    humanLabel: 'ask next landmark',
    contexts: ['NAVIGATING'],
    phrases: ['next landmark', 'upcoming landmark', 'any landmark ahead'],
  },
  {
    id: 'HOW_FAR',
    intent: { type: 'HOW_FAR' },
    humanLabel: 'ask remaining distance',
    contexts: ['NAVIGATING'],
    phrases: ['how far', 'remaining distance', 'distance left'],
  },
  {
    id: 'WHICH_SIDE_ENTRANCE',
    intent: { type: 'WHICH_SIDE_ENTRANCE' },
    humanLabel: 'ask entrance side details',
    contexts: ['NAVIGATING', 'ARRIVED'],
    phrases: ['which side entrance', 'where is entrance', 'entrance details', 'house details'],
  },
  {
    id: 'AM_I_ON_ROUTE',
    intent: { type: 'AM_I_ON_ROUTE' },
    humanLabel: 'check route status',
    contexts: ['NAVIGATING'],
    phrases: ['am i on route', 'am i on correct route', 'am i off route'],
  },
  {
    id: 'WHAT_NEXT',
    intent: { type: 'WHAT_NEXT' },
    humanLabel: 'ask what to do next',
    contexts: ['GLOBAL', 'NAVIGATING', 'ARRIVED', 'PARKED'],
    phrases: ['what next', 'whats next', 'what should i do next'],
  },
  {
    id: 'START_LANDMARK_CONTRIBUTION',
    intent: { type: 'START_LANDMARK_CONTRIBUTION' },
    humanLabel: 'add a landmark',
    contexts: ['PARKED', 'ARRIVED'],
    phrases: ['add landmark', 'mark landmark', 'remember landmark', 'save landmark', 'remember place'],
  },
  {
    id: 'START_ENTRANCE_CONTRIBUTION',
    intent: { type: 'START_ENTRANCE_CONTRIBUTION' },
    humanLabel: 'describe destination entrance',
    contexts: ['PARKED', 'ARRIVED'],
    phrases: [
      'remember house',
      'describe destination',
      'remember entrance',
      'save entrance',
      'describe house',
      'save building',
    ],
  },
  {
    id: 'CALL_CUSTOMER',
    intent: { type: 'CALL_CUSTOMER' },
    humanLabel: 'call customer',
    contexts: ['PARKED', 'ARRIVED'],
    phrases: ['call customer', 'phone customer', 'dial customer', 'ring customer'],
  },
  {
    id: 'ARRIVED_PICKUP',
    intent: { type: 'ARRIVED_PICKUP' },
    humanLabel: 'mark arrived at pickup',
    contexts: ['PRE_DELIVERY'],
    respectsNegation: true,
    phrases: ['arrived at pickup', 'reached pickup', 'at pickup'],
  },
  {
    id: 'COLLECT_ITEM',
    intent: { type: 'COLLECT_ITEM' },
    humanLabel: 'confirm item collected',
    contexts: ['PRE_DELIVERY'],
    respectsNegation: true,
    phrases: ['collected order', 'picked up order', 'item collected'],
  },
  {
    id: 'ARRIVED_DESTINATION',
    intent: { type: 'ARRIVED_DESTINATION' },
    humanLabel: 'mark arrived at destination',
    contexts: ['NAVIGATING'],
    respectsNegation: true,
    phrases: ['arrived at destination', 'reached destination', 'at destination', 'i arrived'],
  },
  {
    id: 'COMPLETE_DELIVERY',
    intent: { type: 'COMPLETE_DELIVERY' },
    humanLabel: 'complete delivery',
    contexts: ['ARRIVED'],
    safetyCritical: true,
    respectsNegation: true,
    phrases: ['complete delivery', 'delivery completed', 'finish delivery', 'mark delivered'],
  },
  {
    id: 'CONFIRM_YES',
    intent: { type: 'CONFIRM_YES' },
    humanLabel: 'confirm yes',
    contexts: ['CONFIRM_PENDING'],
    requiresPendingDialog: true,
    phrases: ['yes', 'yeah', 'yep', 'save it', 'confirm', 'go ahead', 'do it', 'okay', 'haan ji', 'seri'],
  },
  {
    id: 'CONFIRM_NO',
    intent: { type: 'CONFIRM_NO' },
    humanLabel: 'decline no',
    contexts: ['CONFIRM_PENDING'],
    requiresPendingDialog: true,
    phrases: ['no', 'nope', 'not yet', 'dont save', 'wrong', 'nahi', 'illa', 'vendam'],
  },
  {
    id: 'UNDO_LAST_CONTRIBUTION',
    intent: { type: 'UNDO_LAST_CONTRIBUTION' },
    humanLabel: 'undo last saved contribution',
    contexts: ['PARKED', 'ARRIVED', 'GLOBAL'],
    phrases: [
      'undo',
      'undo last',
      'undo last contribution',
      'undo save',
      'undo landmark',
      'undo destination',
      'remove last contribution',
      'delete last save',
    ],
  },
  {
    id: 'CANCEL',
    intent: { type: 'CANCEL' },
    humanLabel: 'cancel current prompt',
    contexts: ['GLOBAL', 'CONFIRM_PENDING'],
    phrases: ['cancel', 'never mind', 'abort', 'forget it'],
  },
  {
    id: 'END_CALL',
    intent: { type: 'END_CALL' },
    humanLabel: 'end customer call',
    contexts: ['GLOBAL'],
    phrases: ['end call', 'hang up', 'disconnect call'],
  },
  {
    id: 'STOP_LISTENING',
    intent: { type: 'STOP_LISTENING' },
    humanLabel: 'stop voice listening',
    contexts: ['GLOBAL'],
    phrases: ['stop listening', 'turn off mic', 'mic off', 'mute microphone'],
  },
];

function computeContextFitBoost(entry: CommandVocabEntry, ctx?: CommandClassificationContext): number {
  const hasConfirmPending = Boolean(
    ctx?.pendingDialogKind &&
      ctx.pendingDialogKind !== 'AWAITING_LANDMARK_NAME' &&
      ctx.pendingDialogKind !== 'AWAITING_ENTRANCE_DESCRIPTION'
  );
  if (entry.requiresPendingDialog && !hasConfirmPending) {
    return -1; // Never trigger pending-only confirmation when no dialog is pending
  }
  if (!ctx) return 0;
  let boost = 0;

  if (hasConfirmPending) {
    if (entry.contexts.includes('CONFIRM_PENDING')) boost += 0.08;
  }

  if (ctx.trafficMode && entry.id === 'TRAFFIC_CLEAR') {
    boost += 0.08;
  }

  if (ctx.safetyState === 'SAFELY_PARKED' && entry.contexts.includes('PARKED')) {
    boost += 0.06;
  }

  if (ctx.orderStatus === 'ASSIGNED' || ctx.orderStatus === 'ITEM_COLLECTED') {
    if (entry.contexts.includes('PRE_DELIVERY')) boost += 0.06;
    if (entry.id === 'COMPLETE_DELIVERY') boost -= 0.08;
  } else if (ctx.orderStatus === 'STOP_ACTIVATED') {
    if (entry.contexts.includes('NAVIGATING')) boost += 0.05;
    if (entry.id === 'START_DELIVERY') boost -= 0.05;
  } else if (ctx.orderStatus === 'DESTINATION_ARRIVED') {
    if (entry.contexts.includes('ARRIVED')) boost += 0.06;
  }

  return boost;
}

export function scoreFuzzyVocabularyCandidate(params: {
  rawTranscript: string;
  context?: CommandClassificationContext;
  hasNegation: boolean;
}): {
  bestEntry: CommandVocabEntry | null;
  bestScore: number;
  runnerUpScore: number;
  matchedPhrase: string | null;
} {
  const norm = normalizeCommandText(params.rawTranscript);
  if (!norm) {
    return { bestEntry: null, bestScore: 0, runnerUpScore: 0, matchedPhrase: null };
  }

  const spokenTokens = extractComparisonTokens(norm);
  if (spokenTokens.length === 0) {
    return { bestEntry: null, bestScore: 0, runnerUpScore: 0, matchedPhrase: null };
  }

  let bestEntry: CommandVocabEntry | null = null;
  let bestScore = 0;
  let runnerUpScore = 0;
  let matchedPhrase: string | null = null;

  for (const entry of COMMAND_VOCABULARY) {
    if (params.hasNegation && entry.respectsNegation) {
      continue;
    }

    const ctxBoost = computeContextFitBoost(entry, params.context);
    if (ctxBoost < -0.5) continue;

    // Guard against matching long unrelated narrative sentences as short single-word commands
    const maxAllowedSpokenRatio = entry.requiresPendingDialog ? 3 : 6;

    let entryBest = 0;
    let entryPhrase: string | null = null;

    for (const phrase of entry.phrases) {
      const targetTokens = extractComparisonTokens(normalizeCommandText(phrase));
      if (targetTokens.length === 0) continue;
      if (spokenTokens.length > targetTokens.length + maxAllowedSpokenRatio) continue;

      let matchedSum = 0;
      let strongCount = 0;
      const usedSpoken = new Set<number>();

      for (const tt of targetTokens) {
        let bestTokScore = 0;
        let bestIdx = -1;
        for (let i = 0; i < spokenTokens.length; i += 1) {
          if (usedSpoken.has(i)) continue;
          const s = scoreSingleTokenPair(spokenTokens[i], tt);
          if (s > bestTokScore) {
            bestTokScore = s;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0 && bestTokScore > 0) {
          usedSpoken.add(bestIdx);
          matchedSum += bestTokScore;
          if (bestTokScore >= 0.72) strongCount += 1;
        }
      }

      if (strongCount === 0) continue;
      const targetCoverage = matchedSum / targetTokens.length;
      const precision = matchedSum / spokenTokens.length;
      // Reward high target coverage while penalizing extra unrelated words smoothly
      const rawSim = targetCoverage * 0.72 + precision * 0.28;
      // Prevent matching only 1 token of a 2+ token command ("start") at high confidence
      const multiTokenPenalty =
        targetTokens.length >= 2 && strongCount < Math.min(2, targetTokens.length) ? 0.28 : 0;

      const finalScore = Math.max(0, Math.min(0.99, rawSim - multiTokenPenalty + ctxBoost));
      if (finalScore > entryBest) {
        entryBest = finalScore;
        entryPhrase = phrase;
      }
    }

    if (entryBest > bestScore) {
      runnerUpScore = bestScore;
      bestScore = entryBest;
      bestEntry = entry;
      matchedPhrase = entryPhrase;
    } else if (entryBest > runnerUpScore) {
      runnerUpScore = entryBest;
    }
  }

  return {
    bestEntry,
    bestScore: Number(bestScore.toFixed(3)),
    runnerUpScore: Number(runnerUpScore.toFixed(3)),
    matchedPhrase,
  };
}
