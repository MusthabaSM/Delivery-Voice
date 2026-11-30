import type { SemanticObservation, SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';
import {
  extractComparisonTokens,
  normalizeCommandText,
  scoreFuzzyVocabularyCandidate,
  scoreSingleTokenPair,
  type CommandEvaluationResult,
  type RecognitionCandidate,
} from '@/lib/voice/command-vocabulary';

export type { CommandEvaluationResult, RecognitionCandidate };

export type WebNavigationTarget = 'TOP' | 'VOICE' | 'MAP' | 'LANDMARKS' | 'CONTROLS';

export type VoiceCommandIntent =
  | { type: 'STOP_LISTENING' }
  | { type: 'CANCEL' }
  | { type: 'END_CALL' }
  | { type: 'CONFIRM_YES' }
  | { type: 'CONFIRM_NO' }
  | {
      type: 'CORRECTION_REQUEST';
      field: 'NAME' | 'DIRECTIONS' | 'DESCRIPTION' | 'GENERAL';
      newValue?: string;
      attributeHint?: 'GATE_COLOUR' | 'HOUSE_COLOUR' | 'SIDE' | 'LANDMARK' | 'FEATURES';
      oldValue?: string;
    }
  | { type: 'NAVIGATE_WEB'; target: WebNavigationTarget; label: string }
  | { type: 'START_DELIVERY' }
  | { type: 'START_MOVING' }
  | { type: 'PAUSE_NAVIGATION' }
  | { type: 'RESUME_NAVIGATION' }
  | { type: 'SLOW_DOWN' }
  | { type: 'SPEED_UP' }
  | { type: 'PARK_VEHICLE' }
  | { type: 'CONFIRM_PARKED' }
  | { type: 'TRAFFIC_STOP' }
  | { type: 'TRAFFIC_AHEAD' }
  | { type: 'TRAFFIC_CLEAR' }
  | { type: 'ARRIVED_PICKUP' }
  | { type: 'COLLECT_ITEM' }
  | { type: 'WHERE_TO_TURN' }
  | { type: 'NEXT_LANDMARK' }
  | { type: 'HOW_FAR' }
  | { type: 'WHICH_SIDE_ENTRANCE' }
  | { type: 'AM_I_ON_ROUTE' }
  | { type: 'WHAT_NEXT' }
  | { type: 'REPEAT_INSTRUCTION' }
  | { type: 'START_LANDMARK_CONTRIBUTION'; initialName?: string; initialDescription?: string }
  | { type: 'START_ENTRANCE_CONTRIBUTION'; initialDescription?: string }
  | { type: 'UNDO_LAST_CONTRIBUTION' }
  | { type: 'CHANGE_LANGUAGE'; targetLanguage: SupportedVoiceLanguage; languageLabel: string }
  | { type: 'CALL_CUSTOMER' }
  | { type: 'ARRIVED_DESTINATION' }
  | { type: 'COMPLETE_DELIVERY' }
  | { type: 'UNRECOGNIZED_COMMAND'; transcript: string };

export interface CommandClassificationContext {
  pendingDialogKind?: string | null;
  orderStatus?: string | null;
  safetyState?: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED' | null;
  trafficMode?: boolean;
  isGpsPlaying?: boolean;
}

const FREE_TEXT_DIALOG_KINDS = new Set([
  'AWAITING_LANDMARK_NAME',
  'AWAITING_LANDMARK_DIRECTIONS',
  'AWAITING_ENTRANCE_DESCRIPTION',
]);

const CONFIRMATION_PENDING_KINDS = new Set([
  'CONFIRM_PARKING',
  'CONFIRM_COMPLETE_DELIVERY',
  'CONFIRM_CONTRIBUTION',
  'AWAITING_LANDMARK_DIRECTIONS',
  'AWAITING_ENTRANCE_SIDE',
  'AWAITING_COMMAND_CLARIFICATION',
]);

function normalizeSpeech(raw: string): string {
  return normalizeCommandText(raw);
}

function tokenizeNormalized(norm: string): string[] {
  return norm.split(/\s+/).filter(Boolean);
}

/**
 * Bounded 1-edit Damerau-Levenshtein similarity for tolerating minor STT typos
 * on ASCII words of length >= 5 (e.g. "delivry", "reppeat", "confrm", "landmrk").
 */
function isWithinEditOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length < 5 || b.length < 5) return false;
  if (!/^[a-z]+$/.test(a) || !/^[a-z]+$/.test(b)) return false;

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
    // Transposition check ("repaet" vs "repeat")
    if (i + 1 < a.length && j + 1 < b.length && a[i] === b[j + 1] && a[i + 1] === b[j]) {
      i += 2;
      j += 2;
      continue;
    }
    if (a.length > b.length) {
      i += 1;
    } else if (b.length > a.length) {
      j += 1;
    } else {
      i += 1;
      j += 1;
    }
  }
  if (i < a.length || j < b.length) edits += 1;
  return edits <= 1;
}

function hasAny(text: string, patterns: ReadonlyArray<string | RegExp>): boolean {
  return patterns.some((p) => (typeof p === 'string' ? text.includes(p) : p.test(text)));
}

function hasTokenFrom(tokens: string[], targets: readonly string[], allowFuzzy = true): boolean {
  for (const tok of tokens) {
    for (const target of targets) {
      if (tok === target) return true;
      if (allowFuzzy && isWithinEditOne(tok, target)) return true;
    }
  }
  return false;
}

function hasAllConceptGroups(
  tokens: string[],
  groups: ReadonlyArray<readonly string[]>,
  allowFuzzy = true
): boolean {
  return groups.every((g) => hasTokenFrom(tokens, g, allowFuzzy));
}

function cleanNamedEntity(rawSlice: string): string | undefined {
  const cleaned = rawSlice
    .replace(/^[.,:\s-]+|[.,:\s-]+$/g, '')
    .replace(/\b(here|there|please|now)\b$/i, '')
    .trim();
  if (!cleaned || cleaned.length < 2) return undefined;
  return cleaned;
}

/**
 * Checks whether an imperative command is negated ("don't start", "not delivered", "mat roko").
 */
function hasCommandNegation(norm: string): boolean {
  return /\b(dont|do not|never|didnt|havent|not yet|not going to|mat)\b|வேண்டாம்|பண்ணாதே|मत\s|नहीं\s/u.test(
    norm
  );
}

/**
 * Context-sensitive confirmation parser with strict negation priority:
 * "No, don't save it" or "Not parked yet" or "That's not right" NEVER evaluates as YES.
 */
export function parseConfirmationReply(rawTranscript: string): 'YES' | 'NO' | null {
  const norm = normalizeSpeech(rawTranscript);
  if (!norm) return null;
  const tokens = tokenizeNormalized(norm);

  // Explicit negative / refusal / not-ready cues MUST run before affirmative checks
  if (
    hasAny(norm, [
      /\b(no|nope|nah|nahi|illa|illai|vendam|venam|mat|cancel|never|incorrect|wrong|not yet|not ready|not right|thats wrong|that is wrong|dont save|do not save|dont confirm|havent parked|didnt park|not parked)\b/,
      /\b(no )?(directions|more|thanks)\b/,
      /\bnahi (abhi|badlo|save)\b/,
      /\billa (maathu|vendam)\b/,
      'இல்லை',
      'வேண்டாம்',
      'தவறு',
      'இல்ல',
      'नहीं',
      'नही',
      'गलत',
      'अभी नहीं',
    ])
  ) {
    return 'NO';
  }

  // Affirmative tokens / phrases (handles filler words, "haan ji", "theek hai", "seri", "yas", "save hit", etc.)
  if (
    hasAny(norm, [
      /\b(yes|yeah|yep|yup|yas|yah|sure|ok|okay|confirm|confirmed|correct|right|thats right|go ahead|do it|save it|save hit|please save|sounds good|of course|fine|alright|ready)\b/,
      /\b(ive|i have|im|i am)?\s*(safely )?parked( safely)?\b/,
      /\b(haan|ha|han|haan ji|hanji|theek hai|thik hai|sahi hai|kar do|save karo|aama|aamaam|seri|sari|pannu|pannungo)\b/,
      'ஆமா',
      'ஆம்',
      'ஆமாம்',
      'சரி',
      'சரிங்க',
      'हाँ',
      'हां',
      'हाँ जी',
      'ठीक है',
      'सही है',
    ]) ||
    hasTokenFrom(tokens, ['confirm', 'correct', 'alright', 'okay', 'parked']) ||
    (tokens.length === 1 && scoreSingleTokenPair(tokens[0], 'yes') >= 0.85)
  ) {
    // Do not treat conversational questions like "Is that right?" as a confirmation
    if (/^(is|are|was|were|what|which|where|how)\b/.test(norm)) {
      return null;
    }
    return 'YES';
  }

  return null;
}

/**
 * Extracts explicit correction phrases such as:
 * - "Actually, the gate is brown, not black"
 * - "Change the gate colour to white"
 * - "Wrong name, it is Apollo Pharmacy"
 */
function parseCorrectionIntent(rawTrimmed: string, norm: string): VoiceCommandIntent | null {
  const corrNameTo = rawTrimmed.match(
    /(?:correct|change|edit|fix|update)\s+(?:the\s+)?(?:landmark\s+)?name\s+(?:to|as)\s+(.+)$/i
  );
  if (corrNameTo?.[1]) {
    return { type: 'CORRECTION_REQUEST', field: 'NAME', newValue: cleanNamedEntity(corrNameTo[1]) };
  }

  const corrDirTo = rawTrimmed.match(
    /(?:correct|change|edit|fix|update)\s+(?:the\s+)?(?:directions?|turn|maneuver|instructions?)\s+(?:to|as)\s+(.+)$/i
  );
  if (corrDirTo?.[1]) {
    return { type: 'CORRECTION_REQUEST', field: 'DIRECTIONS', newValue: corrDirTo[1].trim() };
  }

  // Attribute-level natural corrections: "Actually, the gate is brown, not black" / "Gate colour is white, not blue"
  const attrNotPattern = rawTrimmed.match(
    /^(?:actually|sorry|no|wait)[,\s]+(?:the\s+)?(gate|door|house|building|home|side|entrance|landmark)\s+(?:colour\s+|color\s+)?(?:is\s+|was\s+)?([a-z\s-]{2,30}?)(?:,?\s+not\s+([a-z\s-]{2,25}))?[.!?]*$/i
  );
  if (attrNotPattern?.[1] && attrNotPattern?.[2]) {
    const noun = attrNotPattern[1].toLowerCase();
    const newVal = attrNotPattern[2].trim();
    const oldVal = attrNotPattern[3]?.trim();
    const attributeHint =
      noun === 'gate' || noun === 'door'
        ? 'GATE_COLOUR'
        : noun === 'house' || noun === 'building' || noun === 'home'
          ? 'HOUSE_COLOUR'
          : noun === 'side' || noun === 'entrance'
            ? 'SIDE'
            : 'FEATURES';
    return {
      type: 'CORRECTION_REQUEST',
      field: 'DESCRIPTION',
      newValue: `${noun} is ${newVal}`,
      attributeHint,
      oldValue: oldVal,
    };
  }

  const inlineNotPattern = rawTrimmed.match(
    /(?:the\s+)?(gate|door|house|building)\s+(?:colour\s+|color\s+)?(?:is|to)\s+([a-z]{3,16}),?\s+not\s+([a-z]{3,16})/i
  );
  if (inlineNotPattern?.[1] && inlineNotPattern?.[2]) {
    const noun = inlineNotPattern[1].toLowerCase();
    return {
      type: 'CORRECTION_REQUEST',
      field: 'DESCRIPTION',
      newValue: `${noun} is ${inlineNotPattern[2].trim()}`,
      attributeHint: noun === 'gate' || noun === 'door' ? 'GATE_COLOUR' : 'HOUSE_COLOUR',
      oldValue: inlineNotPattern[3]?.trim(),
    };
  }

  const corrDescTo = rawTrimmed.match(
    /(?:correct|change|edit|fix|update)\s+(?:the\s+)?(?:description|note|entrance|details?|house|building|gate(?:\s+colou?r)?|house\s+colou?r)\s+(?:to|as)\s+(.+)$/i
  );
  if (corrDescTo?.[1]) {
    const attrHint = /\bgate\b/i.test(rawTrimmed)
      ? 'GATE_COLOUR'
      : /\bhouse\b/i.test(rawTrimmed)
        ? 'HOUSE_COLOUR'
        : undefined;
    return {
      type: 'CORRECTION_REQUEST',
      field: 'DESCRIPTION',
      newValue: corrDescTo[1].trim(),
      attributeHint: attrHint,
    };
  }

  if (
    hasAny(norm, [
      /\b(correct|change|edit|fix|redo) (the )?name\b/,
      /\bwrong name\b/,
    ])
  ) {
    return { type: 'CORRECTION_REQUEST', field: 'NAME' };
  }

  if (
    hasAny(norm, [
      /\b(correct|change|edit|fix|redo) (the )?(directions|direction|turn)\b/,
    ])
  ) {
    return { type: 'CORRECTION_REQUEST', field: 'DIRECTIONS' };
  }

  if (
    hasAny(norm, [
      /\b(correct|change|edit|fix|redo) (that|it|this|description|entrance|category|details?|gate|house)\b/,
      /^(correct|change|edit|change that|fix that|update that)$/,
      /\bmaathu\b/,
      /\bbadlo\b/,
      'மாற்று',
      'बदलो',
    ])
  ) {
    return { type: 'CORRECTION_REQUEST', field: 'GENERAL' };
  }

  return null;
}

/**
 * Semantic, word-order-agnostic voice command classifier supporting natural phrasing across
 * English, Tamil, Hindi, Tanglish, and Hinglish, with optional dialog context awareness.
 */
export function classifyExactVoiceRules(
  rawTranscript: string,
  context?: CommandClassificationContext
): VoiceCommandIntent {
  const rawTrimmed = rawTranscript.normalize('NFKC').trim();
  const norm = normalizeSpeech(rawTranscript);
  if (!norm) {
    return { type: 'UNRECOGNIZED_COMMAND', transcript: rawTranscript };
  }
  const tokens = tokenizeNormalized(norm);
  const pendingKind = context?.pendingDialogKind ?? null;

  // 1. Recognition shutdown & active call teardown (highest priority)
  if (
    hasAny(norm, [
      /\bstop listening\b/,
      /\bturn off (the )?(mic|microphone|voice|assistant)\b/,
      /\bmute (the )?(mic|microphone)\b/,
      /\bmic off\b/,
      /\bgo to sleep\b/,
      /\bpause listening\b/,
      /\bmic band karo\b/,
      /\bsunna band\b/,
      /\bmic off pannu\b/,
      'மைக் ஆஃப்',
      'கேட்பதை நிறுத்து',
      'सुनना बंद',
      'माइक बंद',
    ])
  ) {
    return { type: 'STOP_LISTENING' };
  }

  if (
    hasAny(norm, [
      /\b(end|stop|disconnect|cut|hang up) (the )?call\b/,
      /\bhang up\b/,
      /\bcall (cut|end) (karo|pannu)\b/,
      'கால் கட்',
      'कॉल काटो',
      'कॉल बंद करो',
    ])
  ) {
    return { type: 'END_CALL' };
  }

  // 2. Explicit cancellation
  if (
    hasAny(norm, [
      /^(cancel|abort|never mind|nevermind|forget it|skip it|discard|stop that)$/,
      /\bcancel (this|it|that|capture|note|delivery command|everything)?\b/,
      /\bnever ?mind\b/,
      /\bforget (this|that|it)\b/,
      /\bcancel karo\b/,
      /\bcancel pannu\b/,
      /\bradd karo\b/,
      /\bchhod do\b/,
      'ரத்து செய்',
      'रद्द करो',
      'रहने दो',
    ])
  ) {
    return { type: 'CANCEL' };
  }

  // 2b. Undo / revert last contribution without affecting unrelated knowledge
  if (
    !hasCommandNegation(norm) &&
    hasAny(norm, [
      /^undo( that| it| please)?$/,
      /\bundo (the )?(last|previous|recent)? ?(contribution|save|landmark|destination|description|note|entry)\b/,
      /\b(remove|delete|revert) (the )?(last|previous) (contribution|save|landmark|destination|description|note|entry)\b/,
      /\bgalti se save\b/,
      /\bkadaisi save (cancel|undo|delete)\b/,
      'கடைசி பதிவை நீக்கு',
      'अंडू',
      'पिछला हटाओ',
    ])
  ) {
    return { type: 'UNDO_LAST_CONTRIBUTION' };
  }

  // 3. Language switching (token-group & direct phrasing)
  if (
    hasAny(norm, [
      /\b(change|switch|set|continue|speak|talk) (to |in )?(the )?(guidance |voice )?(language|tamil|hindi|english|tanglish|hinglish)\b/,
      /\b(tamil|hindi|english|tanglish|hinglish) (language|mode|please|mein|la)\b/,
      /\bbhasha badlo\b/,
      /\bmozhi maathu\b/,
      'தமிழில்',
      'तमिल में',
      'हिंदी में',
      'अंग्रेजी में',
    ])
  ) {
    if (hasAny(norm, [/\btanglish\b/])) {
      return { type: 'CHANGE_LANGUAGE', targetLanguage: 'tanglish', languageLabel: 'Tanglish' };
    }
    if (hasAny(norm, [/\bhinglish\b/])) {
      return { type: 'CHANGE_LANGUAGE', targetLanguage: 'hinglish', languageLabel: 'Hinglish' };
    }
    if (hasAny(norm, [/\btamil\b/, 'தமிழ்', 'தமிழில்', 'तमिल'])) {
      return { type: 'CHANGE_LANGUAGE', targetLanguage: 'ta', languageLabel: 'Tamil' };
    }
    if (hasAny(norm, [/\bhindi\b/, 'हिंदी', 'हिन्दी', 'இந்தி'])) {
      return { type: 'CHANGE_LANGUAGE', targetLanguage: 'hi', languageLabel: 'Hindi' };
    }
    if (hasAny(norm, [/\benglish\b/, 'ஆங்கிலம்', 'अंग्रेजी'])) {
      return { type: 'CHANGE_LANGUAGE', targetLanguage: 'en', languageLabel: 'English' };
    }
  }

  // 4. Environmental traffic alerts & recovery (global priority)
  if (
    hasAny(norm, [
      /\btraffic (is )?(now )?(cleared|clear|over|gone|moving)\b/,
      /\btraffic (is )?clear now\b/,
      /\bno more traffic\b/,
      /\bout of traffic\b/,
      /\btraffic clear (aayiduchu|ayiduchu|aachu)\b/,
      /\btraffic mudinjiduchu\b/,
      /\btraffic mudinjidichi\b/,
      /\btraffic clear ho gaya\b/,
      /\btraffic khatam\b/,
      'டிராஃபிக் முடிஞ்சிடுச்சு',
      'டிராபிக் முடிஞ்சிடுச்சு',
      'டிராஃபிக் கிளியர்',
      'ट्रैफिक खत्म हो गया',
      'ट्रैफिक क्लियर',
      'ट्रैफिक साफ है',
    ])
  ) {
    return { type: 'TRAFFIC_CLEAR' };
  }

  if (
    hasAny(norm, [
      /\b(heavy )?traffic ahead\b/,
      /\btraffic coming up\b/,
      /\bmunnadi (heavy )?traffic\b/,
      /\baage (heavy )?traffic( hai)?\b/,
      'முன்னாடி டிராஃபிக்',
      'முன்னாடி டிராபிக்',
      'आगे ट्रैफिक',
    ])
  ) {
    return { type: 'TRAFFIC_AHEAD' };
  }

  if (
    hasAny(norm, [
      /^(heavy )?traffic$/,
      /\b(theres|there is|in) (heavy )?traffic\b/,
      /\b(im|i am|ive|stuck|stopped|caught|waiting) (in )?(heavy )?traffic\b/,
      /\bheavy traffic\b/,
      /\btraffic (jam|stop|hold|slow)\b/,
      /\bstopped in traffic\b/,
      /\btraffic irukku\b/,
      /\btraffic la (irukken|mattikitten)\b/,
      /\btraffic mein (hoon|hun|phansa|phas gaya)\b/,
      'டிராஃபிக்ல மாட்டிக்கிட்டேன்',
      'டிராபிக்ல மாட்டிக்கிட்டேன்',
      'டிராஃபிக்',
      'டிராபிக்',
      'ट्रैफिक में फंस गया',
      'ट्रैफिक है',
      'ट्रैफिक',
    ])
  ) {
    return { type: 'TRAFFIC_STOP' };
  }

  // 5. Repeat instruction / question command (context-aware across all states)
  if (
    hasAny(norm, [
      /^(repeat|repeat that|repeat please|pardon|again|what|come again|sorry)$/,
      /\brepeat\b/,
      /\bsay (that |it )?again\b/,
      /\btell (me |that )?again\b/,
      /\bwhat did you say\b/,
      /\bwhat was (the |that )?(instruction|direction|turn|guidance|question)\b/,
      /\bdidnt hear( you| that)?\b/,
      /\bcouldnt hear( you| that)?\b/,
      /\bwhich way should i go again\b/,
      /\bcome again\b/,
      /\bthirumba soll(u|unga)\b/,
      /\bmarubadiyum soll(u|unga)\b/,
      /\bdobara (bolo|batao)\b/,
      /\bphir se (bolo|batao)\b/,
      'மறுபடியும் சொல்லு',
      'மீண்டும் சொல்லு',
      'फिर से बोलो',
      'फिर से बताओ',
      'दोबारा बोलो',
      'दोबारा बताओ',
    ]) ||
    hasTokenFrom(tokens, ['repeat', 'pardon'])
  ) {
    return { type: 'REPEAT_INSTRUCTION' };
  }

  // 6. Spoken corrections (prioritized ahead of generic confirmations so attribute edits work naturally)
  const corrIntent = parseCorrectionIntent(rawTrimmed, norm);
  if (corrIntent) {
    return corrIntent;
  }

  // 7. Context-aware confirmation mode: prioritize contextual yes/no BEFORE general commands
  if (pendingKind && CONFIRMATION_PENDING_KINDS.has(pendingKind)) {
    const reply = parseConfirmationReply(rawTranscript);
    if (reply === 'YES') return { type: 'CONFIRM_YES' };
    if (reply === 'NO') return { type: 'CONFIRM_NO' };
  }

  // 8. Destination & visual building entrance capture (both initiation AND direct visual contribution)
  // Guard: "Which side is the entrance?" is a query, NOT a contribution!
  const isEntranceQuestion = /\b(which|what|where|tell me|is the)\b.*\b(entrance|gate|door|side)\b/i.test(norm);
  if (!isEntranceQuestion) {
    const directHouseDescMatch = rawTrimmed.match(
      /^(?:remember|save|note|record|log|add)\s+(?:that\s+)?((?:this|the)\s+(?:house|building|home|apartment|entrance|gate|door)\s+(?:is|has|looks|with)\b.+)$/i
    );
    if (directHouseDescMatch?.[1]) {
      return {
        type: 'START_ENTRANCE_CONTRIBUTION',
        initialDescription: directHouseDescMatch[1].trim(),
      };
    }

    const colonHouseDesc = rawTrimmed.match(
      /^(?:remember|save|describe|note|record)\s+(?:this\s+)?(?:house|building|destination|entrance|gate)\s*[:,-]\s*(.+)$/i
    );
    if (colonHouseDesc?.[1] && colonHouseDesc[1].trim().length >= 5) {
      return {
        type: 'START_ENTRANCE_CONTRIBUTION',
        initialDescription: colonHouseDesc[1].trim(),
      };
    }

    if (
      hasAny(norm, [
        /\b(remember|save|add|record|note|log|mark|describe) (this |the |an )?(house|building|home|apartment|destination|entrance|gate|door)\b/,
        /\bsave how (the )?(house|building|destination|place) looks\b/,
        /\b(entrance|gate|door|building|house|destination) (note|guidance|tip|entry|contribution|description|details)\b/,
        /\bremember (where )?(the )?(gate|entrance|door)\b/,
        /\b(vasal|gate|veedu|building) (note|save|remember)\b/,
        /\b(entrance|gate|ghar|makaan|building) (save|yaad|note) (karo|rakho|rakhna|pannu)\b/,
        'வாசல்',
        'கேட் சேமி',
        'வீடு நினைவில்',
        'दरवाजा याद',
        'गेट सेव',
        'घर याद',
      ])
    ) {
      return { type: 'START_ENTRANCE_CONTRIBUTION' };
    }
  }

  // 9. Landmark contribution initiation (handles unnamed, pre-named, and full inline descriptions)
  const colonLandmarkDesc = rawTrimmed.match(
    /^(?:add|mark|save|record|note|remember|tag)\s+(?:a\s+|this\s+|the\s+)?(?:landmark|place|location|spot)\s*[:,-]\s*(.+)$/i
  );
  if (colonLandmarkDesc?.[1] && colonLandmarkDesc[1].trim().length >= 3) {
    return {
      type: 'START_LANDMARK_CONTRIBUTION',
      initialDescription: colonLandmarkDesc[1].trim(),
    };
  }
  const namedLandmarkMatch = rawTrimmed.match(
    /(?:mark|save|add|record|note|remember|tag)\s+(?:this\s+(?:place|location|spot|landmark|shop)|a\s+landmark)\s+(?:as|named|called)\s+(.+)$/i
  );
  if (namedLandmarkMatch?.[1]) {
    const cleaned = cleanNamedEntity(namedLandmarkMatch[1]);
    return {
      type: 'START_LANDMARK_CONTRIBUTION',
      initialName: cleaned,
      initialDescription: cleaned && cleaned.split(/\s+/).length >= 4 ? cleaned : undefined,
    };
  }
  const inlineTypedLandmark = rawTrimmed.match(
    /(?:add|mark|save|note|remember|tag)\s+(?:this\s+|a\s+|an\s+)(pharmacy|medical\s*shop|bakery|temple|shop|store|cafe|hotel|school|hospital|petrol\s*bunk|petrol\s*pump|atm)\s*(?:here)?$/i
  );
  if (inlineTypedLandmark?.[1]) {
    const word = inlineTypedLandmark[1].trim();
    const titled = word.replace(/\b\w/g, (c) => c.toUpperCase());
    return { type: 'START_LANDMARK_CONTRIBUTION', initialName: titled };
  }
  if (
    hasAny(norm, [
      /\b(remember|save|add|record|note|log|mark|tag) (this |the |a )?(landmark|place|location|spot|shop|store|point)\b/,
      /\blandmark (note|entry|contribution|save|add)\b/,
      /\bintha (landmark|idam|kadai)\b/,
      /\blandmark (save|add) (karo|pannu)\b/,
      'அடையாளம்',
      'लैंडमार्क',
    ]) ||
    hasAllConceptGroups(tokens, [
      ['remember', 'save', 'mark', 'add', 'note', 'record', 'tag'],
      ['landmark', 'place', 'location', 'spot'],
    ])
  ) {
    return { type: 'START_LANDMARK_CONTRIBUTION' };
  }

  // 10. Safety parking states ("I've parked safely" vs "I want to park" / "Park here")
  if (
    !hasCommandNegation(norm) &&
    hasAny(norm, [
      /\b(yes )?(i am|im|ive|vehicle|bike|scooter|we are) (is |are )?(safely )?parked( safely)?\b/,
      /\bsafely parked\b/,
      /\bparked safely\b/,
      /\bmark (me |us )?(as )?parked\b/,
      /\bpark pannitten\b/,
      /\bvandi niruthi\b/,
      /\bmaine park kar diya\b/,
      /\bgaadi (park|khadi|rok) (kar )?di\b/,
      'நிறுத்திட்டேன்',
      'पार्क कर दी',
      'खड़ी कर दी',
    ])
  ) {
    return { type: 'CONFIRM_PARKED' };
  }

  if (
    !hasCommandNegation(norm) &&
    hasAny(norm, [
      /\bpark (the |my )?(vehicle|bike|scooter)\b/,
      /\b(want to|need to|going to|let me|gonna|ill) park\b/,
      /\bpark (here|now|safely|please)\b/,
      /\bpull over\b/,
      /^(park|park now)$/,
      /\bvandi park pannu\b/,
      /\bgaadi park karo\b/,
      'வண்டியை நிறுத்து',
      'गाड़ी पार्क करो',
    ])
  ) {
    return { type: 'PARK_VEHICLE' };
  }

  // 11. Simulated customer call
  if (
    hasAny(norm, [
      /\b(call|phone|ring|dial) (the )?customer\b/,
      /\bcustomer (call|phone)\b/,
      /\bcustomer (ku|ko) (call|phone) (pannu|karo)\b/,
      'கஸ்டமருக்கு போன்',
      'कस्टमर को कॉल',
      'ग्राहक को कॉल',
    ])
  ) {
    return { type: 'CALL_CUSTOMER' };
  }

  // 12. Website-navigation waypoint commands
  if (
    hasAny(norm, [
      /\bgo back to (the )?(beginning|top|start)\b/,
      /\bback to (the )?(beginning|top|start)\b/,
      /\breturn to (the )?(beginning|start|top|hero)\b/,
      /\bscroll (all the way )?(to )?(the )?top\b/,
    ])
  ) {
    return { type: 'NAVIGATE_WEB', target: 'TOP', label: 'Beginning' };
  }

  if (
    hasAny(norm, [
      /\b(show|take|go|scroll|jump|open)( me)?( to)?( the)?( shared)? landmarks\b/,
      /\b(show|take|go|scroll|jump|open)( me)?( to)?( the)? shared (knowledge|memory)\b/,
      /\b(view|see) (the )?shared landmarks\b/,
    ])
  ) {
    return { type: 'NAVIGATE_WEB', target: 'LANDMARKS', label: 'Shared Landmarks' };
  }

  if (
    hasAny(norm, [
      /\b(show|take|go|scroll|jump|open)( me)?( to)?( the)? (delivery|demo|simulation|gps) controls\b/,
      /\btake me to controls\b/,
      /\bshow me controls\b/,
    ])
  ) {
    return { type: 'NAVIGATE_WEB', target: 'CONTROLS', label: 'Delivery Controls' };
  }

  if (
    hasAny(norm, [
      /\b(show|take|go|scroll|jump|open)( me)?( to)?( the)? (navigation|live|rider)? ?map\b/,
      /\b(show|take|go|scroll)( me)?( to)?( the)? (rider )?cockpit\b/,
    ])
  ) {
    return { type: 'NAVIGATE_WEB', target: 'MAP', label: 'Navigation Map' };
  }

  if (
    hasAny(norm, [
      /\b(show|take|go|focus)( me)?( on| to)?( the)? voice (companion|control|assistant)\b/,
    ])
  ) {
    return { type: 'NAVIGATE_WEB', target: 'VOICE', label: 'Voice Companion' };
  }

  // 13. Navigation Questions
  if (
    hasAny(norm, [
      /\bwhat is the next landmark\b/,
      /\bnext landmark\b/,
      /\bany landmarks?( ahead)?\b/,
      /\bupcoming landmark\b/,
      /\badutha landmark\b/,
      /\bagla landmark\b/,
      'அடுத்த அடையாளம்',
      'अगला लैंडमार्क',
    ])
  ) {
    return { type: 'NEXT_LANDMARK' };
  }

  if (
    hasAny(norm, [
      /\bwhich side (is )?(the )?(entrance|gate|door|house)\b/,
      /\btell me (the |about )?(entrance|building|house)( details?)?\b/,
      /\bwhere is (the )?(entrance|gate|door)\b/,
      /\b(entrance|house|building) (details|info|guidance|side|description)\b/,
      /\bgate (side|details|entha pakkam)\b/,
      /\bentrance (kahan|kidhar|enga)\b/,
      'வாசல் எந்த பக்கம்',
      'गेट किधर है',
    ])
  ) {
    return { type: 'WHICH_SIDE_ENTRANCE' };
  }

  if (
    hasAny(norm, [
      /\bam i on (the )?(right|correct|active)? ?route\b/,
      /\bam i off route\b/,
      /\bon the correct route\b/,
      /\bcorrect route\b/,
      /\bsahi raste\b/,
      /\bsariyana vazhi\b/,
      'சரியான வழி',
      'सही रास्ता',
    ])
  ) {
    return { type: 'AM_I_ON_ROUTE' };
  }

  if (
    hasAny(norm, [
      /\bwhat should i do next\b/,
      /\bwhats next\b/,
      /\bwhat next\b/,
      /\baduthu enna\b/,
      /\baage kya karna hai\b/,
      'அடுத்து என்ன',
      'आगे क्या करना है',
    ])
  ) {
    return { type: 'WHAT_NEXT' };
  }

  if (
    hasAny(norm, [
      /\bwhere (should|do) i turn\b/,
      /\bwhich (way|turn|direction)\b/,
      /\bnext (turn|maneuver|direction|instruction)\b/,
      /\btell me where to (turn|go)\b/,
      /\bwhat is the next (step|turn)\b/,
      /\benga thirumbanum\b/,
      /\bvazhi sollu\b/,
      /\bkahan mudna\b/,
      /\bkidhar (mudna|jaana|jana)\b/,
      'எங்கே திரும்ப',
      'வழி சொல்லு',
      'कहाँ मुड़ना',
      'किधर जाना',
    ])
  ) {
    return { type: 'WHERE_TO_TURN' };
  }

  if (
    hasAny(norm, [
      /\bhow far\b/,
      /\b(distance|metres|meters) (left|remaining|to destination)\b/,
      /\bremaining distance\b/,
      /\bhow much further\b/,
      /\bevvalavu dooram\b/,
      /\bethanai dooram\b/,
      /\bkitni door\b/,
      /\bkitna door\b/,
      'எவ்வளவு தூரம்',
      'कितनी दूर',
      'कितना दूर',
    ])
  ) {
    return { type: 'HOW_FAR' };
  }

  // 14. Delivery Lifecycle Initiation & Pickup/Arrival/Completion (negation-guarded & word-order-agnostic)
  if (!hasCommandNegation(norm)) {
    // Complete Delivery
    if (
      hasAny(norm, [
        /\b(complete|finish|close) (the )?(delivery|order|stop)\b/,
        /\bmark (as )?delivered\b/,
        /\bdelivery (completed|complete|done|finished)\b/,
        /\bive delivered\b/,
        /\bhanded over\b/,
        /\bdelivery mudinjiduchu\b/,
        /\bdelivery complete (karo|kar do)\b/,
        /\bdelivery ho gayi\b/,
        'டெலிவரி முடிந்தது',
        'डिलीवरी हो गई',
        'डिलीवरी पूरी',
      ]) ||
      hasAllConceptGroups(tokens, [
        ['complete', 'finish', 'close', 'delivered'],
        ['delivery', 'order', 'parcel', 'stop'],
      ])
    ) {
      return { type: 'COMPLETE_DELIVERY' };
    }

    // Arrived at Destination
    if (
      hasAny(norm, [
        /\b(ive|i have|i am|im) (reached|arrived at|at) (the )?(destination|customer|building|drop|house)\b/,
        /\breached (the )?(destination|building|customer)\b/,
        /\barrived at destination\b/,
        /\bdestination (arrived|reached)\b/,
        /\bdestination vandhuten\b/,
        /\bpahunch gaya\b/,
        /\bdestination pahunch\b/,
        'இடத்திற்கு வந்துட்டேன்',
        'पहुँच गया',
        'पहुंच गया',
      ])
    ) {
      return { type: 'ARRIVED_DESTINATION' };
    }

    // Collected Order
    if (
      hasAny(norm, [
        /\b(ive|i have|i) (collected|picked up|got) (the )?(order|item|parcel|package|food)\b/,
        /\b(item|order|parcel) (collected|picked up)\b/,
        /\border eduthutten\b/,
        /\bparcel vangitten\b/,
        /\border le liya\b/,
        /\bparsal le liya\b/,
        /\bparcel le liya\b/,
        'ஆர்டர் எடுத்துட்டேன்',
        'ऑर्डर ले लिया',
        'पार्सल ले लिया',
      ])
    ) {
      return { type: 'COLLECT_ITEM' };
    }

    // Arrived at Pickup
    if (
      hasAny(norm, [
        /\b(ive|i have|i am|im) (reached|arrived at|at) (the )?pickup( location| point| hub)?\b/,
        /\bpickup (arrived|reached)\b/,
        /\bpickup vandhuten\b/,
        /\bpickup pahunch gaya\b/,
        'பிக்கப் வந்துட்டேன்',
        'पिकअप पहुँच गया',
      ])
    ) {
      return { type: 'ARRIVED_PICKUP' };
    }

    // Start Delivery (bidirectional word order + synonyms: "Start delivery", "Delivery start", "Delivery begin", "Start the journey", etc.)
    if (
      hasAny(norm, [
        /\b(start|begin|activate|launch|initiate) (the )?(delivery|stop|route|journey|trip|order)\b/,
        /\b(delivery|stop|route|journey|trip|order) (start|begin|activate|shuru|thodangu|aarambi)\b/,
        /\blets start (the )?(delivery|journey|trip|route)\b/,
        /\bgo to customer\b/,
        /\bdelivery start pannu\b/,
        /\bdelivery shuru karo\b/,
        'டெலிவரி தொடங்கு',
        'டெலிவரி ஆரம்பி',
        'डिलीवरी शुरू',
      ]) ||
      hasAllConceptGroups(tokens, [
        ['start', 'begin', 'activate', 'launch', 'shuru', 'aarambi', 'aarambikkalam', 'thodangu'],
        ['delivery', 'journey', 'trip', 'stop'],
      ])
    ) {
      return { type: 'START_DELIVERY' };
    }
  }

  // 15. Simulator Speed & Movement Controls (word-order-agnostic, negation-guarded)
  if (!hasCommandNegation(norm)) {
    if (
      hasAny(norm, [
        /\bslow down\b/,
        /\bgo slower\b/,
        /\b(reduce|decrease|lower) (the )?speed\b/,
        /\bmedhuva\b/,
        /\bdheere\b/,
        'மெதுவா',
        'धीरे चलो',
      ])
    ) {
      return { type: 'SLOW_DOWN' };
    }

    if (
      hasAny(norm, [
        /\bspeed up\b/,
        /\bgo faster\b/,
        /\b(increase|raise) (the )?speed\b/,
        /\bvegama\b/,
        /\btez chalo\b/,
        'வேகமா',
        'तेज़ चलो',
      ])
    ) {
      return { type: 'SPEED_UP' };
    }

    if (
      hasAny(norm, [
        /^(stop|wait|hold on|pause|halt|wait a second|wait a moment|hold)$/,
        /\bwait (a )?(second|moment|bit)\b/,
        /\bpause( for a moment| now| for now)?\b/,
        /\b(pause|stop|halt) (the )?(navigation|gps|route|movement|simulation|delivery|moving)\b/,
        /\bstop (the )?(vehicle|bike|scooter)\b/,
        /\bhold on\b/,
        /\bniruththu\b/,
        /\b(roko|ruko)\b/,
        /\bruk jao\b/,
        'நிறுத்து',
        'रोको',
      ])
    ) {
      return { type: 'PAUSE_NAVIGATION' };
    }

    if (
      hasAny(norm, [
        /^(resume|continue|carry on|proceed|lets go|move|move forward|keep going|keep moving|go ahead)$/,
        /\bresume (the )?(navigation|gps|delivery|route|movement|moving)?\b/,
        /\bcontinue (the )?(delivery|navigation|route|moving|driving|riding|journey)?\b/,
        /\bcarry on\b/,
        /\bkeep (going|moving|driving|riding)\b/,
        /\bmove forward\b/,
        /\bget moving\b/,
        /\bvandi edunga\b/,
        /\bchalte hain\b/,
        /\bthodar\b/,
        /\baage badho\b/,
        /\bchalo\b/,
        'தொடரு',
        'आगे बढ़ो',
      ])
    ) {
      return { type: 'RESUME_NAVIGATION' };
    }

    if (
      hasAny(norm, [
        /\b(start|begin) (the )?(moving|gps|movement|simulation|driving|navigation)\b/,
        /\bmoving start\b/,
        /\blets (move|start moving)\b/,
      ]) ||
      hasAllConceptGroups(tokens, [
        ['start', 'begin'],
        ['moving', 'movement', 'navigation', 'driving'],
      ])
    ) {
      return { type: 'START_MOVING' };
    }
  }

  // 16. Standalone confirmation / rejection fallback (only emitted when a dialog is pending)
  if (pendingKind) {
    const standaloneConfirm = parseConfirmationReply(rawTranscript);
    if (standaloneConfirm === 'YES') return { type: 'CONFIRM_YES' };
    if (standaloneConfirm === 'NO') return { type: 'CONFIRM_NO' };
  }

  return { type: 'UNRECOGNIZED_COMMAND', transcript: rawTranscript };
}

function classifySingleCandidate(
  rawTranscript: string,
  context?: CommandClassificationContext
): {
  intent: VoiceCommandIntent;
  normalizedTranscript: string;
  similarityScore: number;
  confidenceBand: 'HIGH' | 'MEDIUM' | 'LOW';
  closestCommandId: string | null;
  closestCommandLabel: string | null;
  clarificationQuestion: string | null;
  rejectionReason: string | null;
} {
  const normalizedTranscript = normalizeSpeech(rawTranscript);
  const exactIntent = classifyExactVoiceRules(rawTranscript, context);

  if (exactIntent.type !== 'UNRECOGNIZED_COMMAND') {
    return {
      intent: exactIntent,
      normalizedTranscript,
      similarityScore: 0.98,
      confidenceBand: 'HIGH',
      closestCommandId: exactIntent.type,
      closestCommandLabel: exactIntent.type.toLowerCase().replace(/_/g, ' '),
      clarificationQuestion: null,
      rejectionReason: null,
    };
  }

  const pendingKind = context?.pendingDialogKind ?? null;
  // Never force free-form landmark names or house/entrance descriptions into fuzzy commands
  if (pendingKind && FREE_TEXT_DIALOG_KINDS.has(pendingKind)) {
    return {
      intent: { type: 'UNRECOGNIZED_COMMAND', transcript: rawTranscript },
      normalizedTranscript,
      similarityScore: 0,
      confidenceBand: 'LOW',
      closestCommandId: null,
      closestCommandLabel: null,
      clarificationQuestion: null,
      rejectionReason: 'Preserved free-form descriptive text during open capture dialog',
    };
  }

  // Also preserve rich descriptive sentences (house colour / gate / floor / landmark / left-right turns)
  if (
    /\b(colour|color|storey|story|floor|gate|nameboard|yellow|white|black|brown|blue|red|green)\b/.test(
      normalizedTranscript
    ) &&
    extractComparisonTokens(normalizedTranscript).length >= 5
  ) {
    return {
      intent: { type: 'UNRECOGNIZED_COMMAND', transcript: rawTranscript },
      normalizedTranscript,
      similarityScore: 0.25,
      confidenceBand: 'LOW',
      closestCommandId: null,
      closestCommandLabel: null,
      clarificationQuestion: null,
      rejectionReason: 'Preserved multi-word visual description instead of forcing fuzzy command',
    };
  }

  const hasNegation = hasCommandNegation(normalizedTranscript);
  const fuzzy = scoreFuzzyVocabularyCandidate({
    rawTranscript,
    context,
    hasNegation,
  });

  if (!fuzzy.bestEntry) {
    return {
      intent: { type: 'UNRECOGNIZED_COMMAND', transcript: rawTranscript },
      normalizedTranscript,
      similarityScore: fuzzy.bestScore,
      confidenceBand: 'LOW',
      closestCommandId: null,
      closestCommandLabel: null,
      clarificationQuestion: null,
      rejectionReason: hasNegation ? 'Blocked by command negation' : 'No supported command reached threshold',
    };
  }

  const highThreshold = fuzzy.bestEntry.safetyCritical ? 0.87 : 0.81;
  const mediumThreshold = 0.68;
  const margin = fuzzy.bestScore - fuzzy.runnerUpScore;

  // High confidence match (and unambiguous over runner-up for safety-critical actions)
  if (fuzzy.bestScore >= highThreshold && (!fuzzy.bestEntry.safetyCritical || margin >= 0.06)) {
    return {
      intent: fuzzy.bestEntry.intent,
      normalizedTranscript,
      similarityScore: fuzzy.bestScore,
      confidenceBand: 'HIGH',
      closestCommandId: fuzzy.bestEntry.id,
      closestCommandLabel: fuzzy.bestEntry.humanLabel,
      clarificationQuestion: null,
      rejectionReason: null,
    };
  }

  // Medium confidence: ask short clarifying question instead of guessing or silently ignoring
  if (fuzzy.bestScore >= mediumThreshold) {
    return {
      intent: fuzzy.bestEntry.intent,
      normalizedTranscript,
      similarityScore: fuzzy.bestScore,
      confidenceBand: 'MEDIUM',
      closestCommandId: fuzzy.bestEntry.id,
      closestCommandLabel: fuzzy.bestEntry.humanLabel,
      clarificationQuestion: `Did you mean ${fuzzy.bestEntry.humanLabel}?`,
      rejectionReason: fuzzy.bestEntry.safetyCritical
        ? 'Safety-critical command requires clearer confirmation'
        : `Medium confidence match (${Math.round(fuzzy.bestScore * 100)}%)`,
    };
  }

  return {
    intent: { type: 'UNRECOGNIZED_COMMAND', transcript: rawTranscript },
    normalizedTranscript,
    similarityScore: fuzzy.bestScore,
    confidenceBand: 'LOW',
    closestCommandId: fuzzy.bestEntry.id,
    closestCommandLabel: fuzzy.bestEntry.humanLabel,
    clarificationQuestion: null,
    rejectionReason: `Low similarity (${Math.round(fuzzy.bestScore * 100)}%) below threshold`,
  };
}

/**
 * Evaluates multiple SpeechRecognition alternatives (or single typed/Wispr transcript) using
 * exact semantic rules + context-aware fuzzy command matching and confidence bands.
 */
export function classifyVoiceCandidates(
  candidates: RecognitionCandidate[],
  context?: CommandClassificationContext
): CommandEvaluationResult {
  const cleaned = candidates
    .map((c) => ({ transcript: c.transcript.trim(), confidence: c.confidence }))
    .filter((c) => c.transcript.length > 0);

  if (cleaned.length === 0) {
    return {
      chosenTranscript: '',
      alternativesConsidered: [],
      normalizedTranscript: '',
      intent: { type: 'UNRECOGNIZED_COMMAND', transcript: '' },
      confidenceBand: 'LOW',
      similarityScore: 0,
      closestCommandId: null,
      closestCommandLabel: null,
      clarificationQuestion: null,
      rejectionReason: 'Empty transcript',
    };
  }

  let bestEval = classifySingleCandidate(cleaned[0].transcript, context);
  let bestCandidate = cleaned[0];
  let bestRankScore =
    (bestEval.confidenceBand === 'HIGH' && bestEval.intent.type !== 'UNRECOGNIZED_COMMAND' ? 1.0 : bestEval.similarityScore) *
      0.85 +
    (bestCandidate.confidence ?? 0.72) * 0.15;

  for (let i = 1; i < cleaned.length; i += 1) {
    const cand = cleaned[i];
    const evalRes = classifySingleCandidate(cand.transcript, context);
    const baseScore =
      evalRes.confidenceBand === 'HIGH' && evalRes.intent.type !== 'UNRECOGNIZED_COMMAND'
        ? Math.max(0.92, evalRes.similarityScore)
        : evalRes.similarityScore;
    const rankScore = baseScore * 0.85 + (cand.confidence ?? 0.65) * 0.15;

    const currentIsUnrecognized = bestEval.intent.type === 'UNRECOGNIZED_COMMAND' || bestEval.confidenceBand === 'LOW';
    const altIsHigh = evalRes.confidenceBand === 'HIGH' && evalRes.intent.type !== 'UNRECOGNIZED_COMMAND';

    if ((currentIsUnrecognized && altIsHigh) || rankScore > bestRankScore + 0.03) {
      bestEval = evalRes;
      bestCandidate = cand;
      bestRankScore = rankScore;
    }
  }

  return {
    chosenTranscript: bestCandidate.transcript,
    alternativesConsidered: cleaned,
    normalizedTranscript: bestEval.normalizedTranscript,
    intent:
      bestEval.confidenceBand === 'HIGH' || bestEval.confidenceBand === 'MEDIUM'
        ? bestEval.intent
        : { type: 'UNRECOGNIZED_COMMAND', transcript: bestCandidate.transcript },
    confidenceBand: bestEval.confidenceBand,
    similarityScore: bestEval.similarityScore,
    closestCommandId: bestEval.closestCommandId,
    closestCommandLabel: bestEval.closestCommandLabel,
    clarificationQuestion: bestEval.clarificationQuestion,
    rejectionReason: bestEval.rejectionReason,
  };
}

/**
 * Backwards-compatible synchronous single-transcript command classifier:
 * returns resolved HIGH-confidence intent (exact or high-confidence fuzzy), else UNRECOGNIZED_COMMAND.
 */
export function classifyVoiceCommand(
  rawTranscript: string,
  context?: CommandClassificationContext
): VoiceCommandIntent {
  const res = classifySingleCandidate(rawTranscript, context);
  if (res.confidenceBand === 'HIGH') {
    return res.intent;
  }
  return { type: 'UNRECOGNIZED_COMMAND', transcript: rawTranscript };
}

/**
 * Formats extracted semantic observations into a concise confirmation prompt
 * before saving to shared geographical memory.
 */
export function summarizeObservationsForVoice(observations: SemanticObservation[]): {
  summary: string;
  hasPersistableContent: boolean;
} {
  const parts: string[] = [];

  for (const obs of observations) {
    if (obs.kind === 'PROXIMAL_LANDMARK' || obs.kind === 'REMOTE_LANDMARK') {
      parts.push(obs.canonicalEnglishName || obs.landmarkName);
    } else if (obs.kind === 'ROUTE_MANEUVER') {
      const action =
        obs.maneuver === 'TURN_RIGHT'
          ? 'a right-turn instruction'
          : obs.maneuver === 'TURN_LEFT'
            ? 'a left-turn instruction'
            : obs.maneuver === 'U_TURN'
              ? 'a U-turn instruction'
              : 'a go-straight instruction';
      parts.push(action);
    } else if (obs.kind === 'BUILDING_ENTRANCE') {
      const cues: string[] = [];
      if (obs.houseColour) cues.push(`${obs.houseColour}`);
      if (obs.floorsCount) {
        cues.push(`${obs.floorsCount}-storey`);
      }
      const bType = obs.buildingType || (cues.length > 0 ? 'house' : '');
      const headline = cues.length > 0 ? `${cues.join(' ')} ${bType}`.trim() : '';
      const detailBits: string[] = [];
      if (headline) detailBits.push(headline);
      if (obs.gateColour) detailBits.push(`${obs.gateColour} gate`);
      if (obs.otherFeatures && obs.otherFeatures.length > 0) {
        detailBits.push(obs.otherFeatures.join(', '));
      }
      if (obs.nearbyLandmark) {
        const rel = (obs.landmarkRelation || 'near').toLowerCase().replace('_', ' ');
        detailBits.push(`${rel} ${obs.nearbyLandmark}`);
      }
      if (obs.entranceSide) {
        detailBits.push(`on the ${obs.entranceSide.toLowerCase()} side`);
      }

      parts.push(
        detailBits.length > 0
          ? `${detailBits.join(', ')} as destination details`
          : `entrance guidance (${obs.accessNote})`
      );
    } else if (obs.kind === 'UNIT_ACCESS') {
      const unitDesc = obs.unitNumber ? `unit ${obs.unitNumber} access note` : `unit access (${obs.accessNote})`;
      parts.push(unitDesc);
    } else if (obs.kind === 'OBSERVATION_CONFIRMATION') {
      parts.push('a confirmation of existing directions');
    } else if (obs.kind === 'OBSERVATION_CORRECTION') {
      parts.push(`a correction (${obs.note})`);
    }
  }

  if (parts.length === 0) {
    return { summary: '', hasPersistableContent: false };
  }

  const joined =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(', ')} with ${parts[parts.length - 1]}`;

  return {
    summary: `Should I save ${joined}?`,
    hasPersistableContent: true,
  };
}
