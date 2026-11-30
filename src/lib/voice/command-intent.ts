import type { SemanticObservation, SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';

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
    }
  | { type: 'START_DELIVERY' }
  | { type: 'START_MOVING' }
  | { type: 'PAUSE_NAVIGATION' }
  | { type: 'RESUME_NAVIGATION' }
  | { type: 'SLOW_DOWN' }
  | { type: 'SPEED_UP' }
  | { type: 'PARK_VEHICLE' }
  | { type: 'CONFIRM_PARKED' }
  | { type: 'TRAFFIC_STOP' }
  | { type: 'ARRIVED_PICKUP' }
  | { type: 'COLLECT_ITEM' }
  | { type: 'WHERE_TO_TURN' }
  | { type: 'NEXT_LANDMARK' }
  | { type: 'HOW_FAR' }
  | { type: 'WHICH_SIDE_ENTRANCE' }
  | { type: 'AM_I_ON_ROUTE' }
  | { type: 'WHAT_NEXT' }
  | { type: 'REPEAT_INSTRUCTION' }
  | { type: 'START_LANDMARK_CONTRIBUTION'; initialName?: string }
  | { type: 'START_ENTRANCE_CONTRIBUTION' }
  | { type: 'CHANGE_LANGUAGE'; targetLanguage: SupportedVoiceLanguage; languageLabel: string }
  | { type: 'CALL_CUSTOMER' }
  | { type: 'ARRIVED_DESTINATION' }
  | { type: 'COMPLETE_DELIVERY' }
  | { type: 'UNRECOGNIZED_COMMAND'; transcript: string };

function normalizeSpeech(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[.,!?;:/\\()[\]{}"“”–—-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasAny(text: string, patterns: ReadonlyArray<string | RegExp>): boolean {
  return patterns.some((p) => (typeof p === 'string' ? text.includes(p) : p.test(text)));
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
 * Deterministic voice command classifier supporting natural phrasing in English,
 * Tamil, Hindi, Tanglish, and Hinglish. Kept separate from geographical knowledge NLU.
 */
export function classifyVoiceCommand(rawTranscript: string): VoiceCommandIntent {
  const rawTrimmed = rawTranscript.normalize('NFKC').trim();
  const norm = normalizeSpeech(rawTranscript);
  if (!norm) {
    return { type: 'UNRECOGNIZED_COMMAND', transcript: rawTranscript };
  }

  // 1. Recognition shutdown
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

  // 2. End customer call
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

  // 3. Explicit cancellation
  if (
    hasAny(norm, [
      /^(cancel|abort|never mind|nevermind|forget it|skip|discard|stop that)$/,
      /\bcancel (this|it|that|capture|note|delivery command)?\b/,
      /\bnever ?mind\b/,
      /\bforget (this|that|it)\b/,
      /\bcancel karo\b/,
      /\bcancel pannu\b/,
      /\bradd karo\b/,
      'வேண்டாம்',
      'ரத்து செய்',
      'रद्द करो',
      'रहने दो',
    ])
  ) {
    return { type: 'CANCEL' };
  }

  // 4. Language switching
  if (
    hasAny(norm, [
      /\b(change|switch|set|continue) (the )?(guidance |voice )?(language|in)\b/,
      /\bspeak (in )?(tamil|hindi|english|tanglish|hinglish)\b/,
      /\bswitch to (tamil|hindi|english|tanglish|hinglish)\b/,
      /\bcontinue in (tamil|hindi|english|tanglish|hinglish)\b/,
      /\b(tamil|hindi|english|tanglish|hinglish) (language|mode|please|mein)\b/,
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

  // 5. Verbal corrections ("Correct that", "Correct the name to ...", "Change directions to ...")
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
  const corrDescTo = rawTrimmed.match(
    /(?:correct|change|edit|fix|update)\s+(?:the\s+)?(?:description|note|entrance|details?)\s+(?:to|as)\s+(.+)$/i
  );
  if (corrDescTo?.[1]) {
    return { type: 'CORRECTION_REQUEST', field: 'DESCRIPTION', newValue: corrDescTo[1].trim() };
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
      /\b(correct|change|edit|fix|redo) (that|it|description|entrance|category)\b/,
      /^(correct|change|edit)$/,
      /\bmaathu\b/,
      /\bbadlo\b/,
      'மாற்று',
      'बदलो',
    ])
  ) {
    return { type: 'CORRECTION_REQUEST', field: 'GENERAL' };
  }

  // 6. Landmark contribution initiation (handles both unnamed & pre-named phrasings)
  const namedLandmarkMatch = rawTrimmed.match(
    /(?:mark|save|add|record|note|remember)\s+(?:this\s+(?:place|location|spot|landmark)|a\s+landmark)\s+(?:as|named|called)\s+(.+)$/i
  );
  if (namedLandmarkMatch?.[1]) {
    return {
      type: 'START_LANDMARK_CONTRIBUTION',
      initialName: cleanNamedEntity(namedLandmarkMatch[1]),
    };
  }
  const inlineTypedLandmark = rawTrimmed.match(
    /(?:add|mark|save|note|remember)\s+(?:a|an)\s+(pharmacy|medical\s*shop|bakery|temple|shop|store|cafe|hotel|school|hospital|petrol\s*bunk|petrol\s*pump|atm)\s*(?:here)?$/i
  );
  if (inlineTypedLandmark?.[1]) {
    const word = inlineTypedLandmark[1].trim();
    const titled = word.replace(/\b\w/g, (c) => c.toUpperCase());
    return { type: 'START_LANDMARK_CONTRIBUTION', initialName: titled };
  }
  if (
    hasAny(norm, [
      /\b(remember|save|add|record|note|log|mark) (this |the |a )?(landmark|place|location|spot)\b/,
      /\blandmark (note|entry|contribution|save|add)\b/,
      /\bintha (landmark|idam)\b/,
      /\blandmark (save|add) (karo|pannu)\b/,
      'அடையாளம்',
      'लैंडमार्क',
    ])
  ) {
    return { type: 'START_LANDMARK_CONTRIBUTION' };
  }

  // 7. Entrance contribution initiation
  if (
    hasAny(norm, [
      /\b(remember|save|add|record|note|log|mark) (this |the |an )?(entrance|gate|door)\b/,
      /\b(entrance|gate|door) (note|guidance|tip|entry|contribution)\b/,
      /\bremember (where )?(the )?(gate|entrance)\b/,
      /\b(vasal|gate) (note|save)\b/,
      /\b(entrance|gate) (save|yaad) (karo|rakho)\b/,
      'வாசல்',
      'கேட் சேமி',
      'दरवाजा याद',
      'गेट सेव',
    ])
  ) {
    return { type: 'START_ENTRANCE_CONTRIBUTION' };
  }

  // 8. Safety states: Traffic stop, Parked confirmation, Park vehicle
  if (
    hasAny(norm, [
      /\b(im|i am|ive|stuck|stopped|caught|waiting) (in )?(heavy )?traffic\b/,
      /\btraffic (jam|stop|hold|slow)\b/,
      /\bstopped in traffic\b/,
      /\btraffic la mattikitten\b/,
      /\btraffic mein (hoon|hun|phansa)\b/,
      'டிராபிக்',
      'ट्रैफिक',
    ])
  ) {
    return { type: 'TRAFFIC_STOP' };
  }

  if (
    hasAny(norm, [
      /\b(yes )?(i am|im|ive|vehicle|bike|scooter) (is )?(safely )?parked\b/,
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
    hasAny(norm, [
      /\bpark (the )?(vehicle|bike|scooter)\b/,
      /\bpull over\b/,
      /^(park|park now|parked)$/,
      /\bvandi park pannu\b/,
      /\bgaadi park karo\b/,
      'வண்டியை நிறுத்து',
      'गाड़ी पार्क करो',
    ])
  ) {
    return { type: 'PARK_VEHICLE' };
  }

  // 9. Simulated customer call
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

  // 10. Navigation Questions (Section 7)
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
      /\bwhich side (is )?(the )?(entrance|gate|door)\b/,
      /\btell me (the )?entrance( details?)?\b/,
      /\bwhere is (the )?(entrance|gate|door)\b/,
      /\bentrance (details|info|guidance|side)\b/,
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

  if (
    hasAny(norm, [
      /^(repeat|repeat that|repeat please|pardon|again)$/,
      /\brepeat (that|the )?(last )?(instruction|guidance|turn|direction|it)?\b/,
      /\bsay (that|it) again\b/,
      /\bthirumba sollu\b/,
      /\bdobara (bolo|batao)\b/,
      /\bphir se (bolo|batao)\b/,
      'மறுபடியும் சொல்லு',
      'மீண்டும் சொல்லு',
      'फिर से बोलो',
      'दोबारा बोलो',
    ])
  ) {
    return { type: 'REPEAT_INSTRUCTION' };
  }

  // 11. Simulator Speed & Movement Controls (Section 1)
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
      /\bpause (the )?(navigation|gps|route|movement|simulation|delivery)?\b/,
      /\bstop (the )?(vehicle|bike|scooter|moving|movement)\b/,
      /\bhalt\b/,
      /\bniruththu\b/,
      /\broko\b/,
      'நிறுத்து',
      'रोको',
    ])
  ) {
    return { type: 'PAUSE_NAVIGATION' };
  }

  if (
    hasAny(norm, [
      /\bresume (the )?(navigation|gps|delivery|route|movement)?\b/,
      /\bcontinue (the )?(delivery|navigation|route|moving)?\b/,
      /\bkeep (going|moving)\b/,
      /\bthodar\b/,
      /\baage badho\b/,
      'தொடரு',
      'आगे बढ़ो',
    ])
  ) {
    return { type: 'RESUME_NAVIGATION' };
  }

  if (
    hasAny(norm, [
      /\b(start|begin) moving\b/,
      /\b(start|begin) (gps )?(movement|simulation)\b/,
      /\blets move\b/,
    ])
  ) {
    return { type: 'START_MOVING' };
  }

  // 12. Delivery Lifecycle (Start, Pickup, Collect, Arrived, Complete)
  if (
    hasAny(norm, [
      /\b(complete|finish|close) (the )?(delivery|order|stop)\b/,
      /\bmark (as )?delivered\b/,
      /\bdelivery (completed|done|finished)\b/,
      /\bive delivered\b/,
      /\bhanded over\b/,
      /\bdelivery mudinjiduchu\b/,
      /\bdelivery complete (karo|kar do)\b/,
      /\bdelivery ho gayi\b/,
      'டெலிவரி முடிந்தது',
      'डिलीवरी हो गई',
      'डिलीवरी पूरी',
    ])
  ) {
    return { type: 'COMPLETE_DELIVERY' };
  }

  if (
    hasAny(norm, [
      /\b(ive|i have|i am|im) (reached|arrived at|at) (the )?(destination|customer|building|drop|house)\b/,
      /\breached (the )?(destination|building|customer)\b/,
      /\barrived at destination\b/,
      /\bdestination arrived\b/,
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

  if (
    hasAny(norm, [
      /\b(ive|i have|i) (collected|picked up|got) (the )?(order|item|parcel|package|food)\b/,
      /\bitem collected\b/,
      /\border collected\b/,
      /\border picked up\b/,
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

  if (
    hasAny(norm, [
      /\b(ive|i have|i am|im) (reached|arrived at|at) (the )?pickup( location| point| hub)?\b/,
      /\bpickup arrived\b/,
      /\bpickup vandhuten\b/,
      /\bpickup pahunch gaya\b/,
      'பிக்கப் வந்துட்டேன்',
      'पिकअप पहुँच गया',
    ])
  ) {
    return { type: 'ARRIVED_PICKUP' };
  }

  if (
    hasAny(norm, [
      /\b(start|begin|activate) (the )?(delivery|stop|route|navigation)\b/,
      /\bgo to customer\b/,
      /\bdelivery start pannu\b/,
      /\bdelivery shuru karo\b/,
      'டெலிவரி தொடங்கு',
      'டெலிவரி ஆரம்பி',
      'डिलीवरी शुरू',
    ])
  ) {
    return { type: 'START_DELIVERY' };
  }

  // 13. Contextual Confirm / Reject replies
  if (
    hasAny(norm, [
      /^(yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|correct|right|save|save it|go ahead|do it|haan|ha|aama|sari)$/,
      /\b(yes )?(save it|confirm|go ahead|please save|that is right|thats right|sounds good|yes save)\b/,
      /\bhaan save karo\b/,
      /\baama save pannu\b/,
      'ஆமா',
      'சரி',
      'हाँ',
      'सही है',
    ])
  ) {
    return { type: 'CONFIRM_YES' };
  }

  if (
    hasAny(norm, [
      /^(no|nope|nah|no directions|no thanks|none|wrong|not right|nahi|illa|illai|incorrect)$/,
      /\b(no )?(directions|more|thanks|dont save|do not save|try again|thats wrong|that is wrong)\b/,
      /\bnahi badlo\b/,
      /\billa maathu\b/,
      'இல்லை',
      'தவறு',
      'नहीं',
      'गलत',
    ])
  ) {
    return { type: 'CONFIRM_NO' };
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
      if (obs.houseColour) cues.push(`${obs.houseColour} house`);
      if (obs.gateColour) cues.push(`${obs.gateColour} gate`);
      parts.push(
        cues.length > 0
          ? `the ${cues.join(' and ')} as entrance guidance`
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
