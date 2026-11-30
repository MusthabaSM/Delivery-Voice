import {
  type SemanticObservation,
  type SupportedVoiceLanguage,
  type VoiceInterpretationResult,
} from '@/lib/voice/semantic-contract';
import { transliterateLandmarkNameToEnglish } from '@/lib/voice/transliteration';

const REMOTE_OFFSET_PATTERNS: Array<{ re: RegExp; extract: (m: RegExpMatchArray) => string }> = [
  { re: /\b(\d+|two|three|four|next|one)\s+(?:streets?|roads?|lanes?|blocks?|junctions?|turns?)\s+(?:ahead|away|down|further)\b/i, extract: (m) => m[0] },
  { re: /\b(?:at\s+the\s+next\s+(?:junction|cross|corner|signal|street)|further\s+down|ahead\s+on\s+the)\b/i, extract: (m) => m[0] },
  { re: /(?:இரண்டு|ரெண்டு|மூணு|மூன்று|அடுத்த)\s*(?:தெரு|ரோடு|சந்து|ஜங்ஷன்)\s*(?:தள்ளி|தாண்டி|முன்னாடி|அப்புறம்)?/u, extract: (m) => m[0] },
  { re: /(?:தள்ளி\s*இருக்கு|தூரத்துல\s*இருக்கு|முன்னாடி\s*வரும்)/u, extract: (m) => m[0] },
  { re: /\b(?:rendu|irandu|adutha|moonu)\s+(?:theru|road|street|junction)\s*(?:thalli|thaandi|munnadi)?\b/i, extract: (m) => m[0] },
  { re: /(?:दो|तीन|अगली|अगले)\s*(?:गली|सड़क|मोड़|चौराहे|जंक्शन)\s*(?:आगे|पर|के\s*पास)?/u, extract: (m) => m[0] },
  { re: /\b(?:do|teen|agli|agle|agla)\s+(?:gali|sadak|mod|street|junction)\s*(?:aage|pe|par)?\b/i, extract: (m) => m[0] },
];

const PROXIMAL_MARKERS_RE =
  /(?:^|\b)(?:this is|i am at|i'm at|we are at|here is|standing near|in front of|idhu|ithu|inge|ingathan|yahan|yeh|ye)\b|(?:^|\s)(?:இது\s|இங்கே\s|இங்கதான்\s|यह\s|यहाँ\s|यही\s)/iu;

const NEGATED_DIRECTION_PATTERNS: RegExp[] = [
  /\b(?:don'?t|do\s+not|not|never|avoid|no)\s+(?:turn\s+|take\s+|go\s+)?(?:right|left|straight|u-?turn)\b/gi,
  /\b(?:right|left|straight)\s+(?:mat|nahi|na|vendam|illa)\b/gi,
  /\b(?:mat|nahi)\s+(?:right|left|straight|mudna|mudo|lo|lena)\b/gi,
  /(?:ரைட்|லெஃப்ட்|லெப்ட்|வலது|வலப்பக்கம்|இடது|இடப்பக்கம்|ஸ்ட்ரெய்ட்|நேரா)\s*(?:எடுக்காதீங்க|திரும்பாதீங்க|போகாதீங்க|வேண்டாம்|இல்லை)/gu,
  /(?:राइट|लेफ्ट|दाएं|दाहिने|बाएं|सीधा)\s*(?:मत|नहीं|ना)\s*(?:मुड़ें|मुड़ो|लें|लो|जाएं|जाओ)?/gu,
  /(?:मत|नहीं)\s*(?:राइट|लेफ्ट|दाएं|दाहिने|बाएं|सीधा)/gu,
];

const DIRECTION_PATTERNS: Array<{ maneuver: 'TURN_RIGHT' | 'TURN_LEFT' | 'GO_STRAIGHT' | 'U_TURN'; re: RegExp }> = [
  { maneuver: 'U_TURN', re: /\b(?:u-?turn|uturn|turn\s+around)\b|யூ\s*டர்ன்|यू\s*टर्न/iu },
  { maneuver: 'TURN_RIGHT', re: /\b(?:turn\s+right|take\s+(?:a\s+)?right|right\s+turn|go\s+right|right\s+(?:edunga|thirumbunga|lena|lo|mudo|mudna|side\s+turn)|valadhu|valathu|valapakkam|daayein|dayein|dahine)\b|(?:\bright\b)|ரைட்|வலது(?:\s*பக்கம்)?|வலப்பக்கம்|राइट|दाएं|दाहिने/iu },
  { maneuver: 'TURN_LEFT', re: /\b(?:turn\s+left|take\s+(?:a\s+)?left|left\s+turn|go\s+left|left\s+(?:edunga|thirumbunga|lena|lo|mudo|mudna|side\s+turn)|idadhu|edathu|idapakkam|baayein|bayein)\b|(?:\bleft\b)|லெஃப்ட்|லெப்ட்|இடது(?:\s*பக்கம்)?|இடப்பக்கம்|लेफ्ट|बाएं/iu },
  { maneuver: 'GO_STRAIGHT', re: /\b(?:go\s+straight|keep\s+straight|straight\s+(?:ponga|jao|chalo)|neraga|nera|seedha|sidha)\b|(?:\bstraight\b)|ஸ்ட்ரெய்ட்|நேரா(?:க)?|सीधा|सीधे|स्ट्रेट/iu },
];

const COLOUR_LEXICON: Array<{ canonical: string; re: RegExp }> = [
  { canonical: 'white', re: /\b(?:white|vellai|safed)\b|வெள்ளை|வொயிட்|ஒயிட்|सफेद|सफ़ेद|व्हाइट/iu },
  { canonical: 'blue', re: /\b(?:blue|neelam|neela)\b|நீல(?:ம்)?|ப்ளூ|புளூ|नीला|नीले|ब्लू/iu },
  { canonical: 'green', re: /\b(?:green|pachai|hara)\b|பச்சை|க்ரீன்|हरा|हरे|ग्रीन/iu },
  { canonical: 'red', re: /\b(?:red|sigappu|laal)\b|சிவப்பு|ரெட்|लाल|रेड/iu },
  { canonical: 'yellow', re: /\b(?:yellow|manjal|peela)\b|மஞ்சள்|யெல்லோ|पीला|येलो/iu },
  { canonical: 'grey', re: /\b(?:grey|gray|saambal)\b|சாம்பல்|க்ரே|ग्रे/iu },
  { canonical: 'brown', re: /\b(?:brown|bhoora)\b|பிரவுன்|भूरा/iu },
  { canonical: 'black', re: /\b(?:black|karuppu|kaala|kala)\b|கருப்பு|கறுப்பு|பிளாக்|काला|काले|ब्लैक/iu },
  { canonical: 'orange', re: /\b(?:orange|narangi|kaavi)\b|ஆரஞ்சு|संतरी|ऑरेंज/iu },
  { canonical: 'pink', re: /\b(?:pink|gulabi)\b|பிங்க்|गुलाबी/iu },
  { canonical: 'cream', re: /\b(?:cream|beige|ivory)\b|க்ரீம்|क्रीम/iu },
];

const COLOUR_WORDS_EN = 'white|blue|green|red|yellow|grey|gray|brown|black|orange|pink|cream|beige|ivory|vellai|safed|neelam|neela|pachai|hara|sigappu|laal|manjal|peela|karuppu|kaala|kala';

function findCanonicalColour(snippet: string): string | null {
  for (const c of COLOUR_LEXICON) {
    if (c.re.test(snippet)) return c.canonical;
  }
  return null;
}

export interface ExtractedBuildingVisuals {
  houseColour: string | null;
  gateColour: string | null;
  buildingType: string | null;
  floorsCount: number | null;
  nearbyLandmark: string | null;
  landmarkRelation: 'NEAR' | 'OPPOSITE' | 'BESIDE' | 'NEXT_TO' | 'BEHIND' | 'BEFORE' | 'AFTER' | null;
  entranceSide: 'LEFT' | 'RIGHT' | 'FRONT' | 'BACK' | 'ADJACENT_STREET' | null;
  otherFeatures: string[];
  visualCues: string[];
  accessNote: string;
}

function parseFloorsCount(text: string): number | null {
  const numWordMap: Record<string, number> = {
    single: 1,
    one: 1,
    two: 2,
    double: 2,
    three: 3,
    triple: 3,
    four: 4,
    five: 5,
    six: 6,
  };
  const m = text.match(
    /\b(single|one|two|double|three|triple|four|five|six|\d{1,2})[-\s]*(?:storey|storeys|story|stories|storied|floor(?:ed|s)?|மாடி|मंजिल|मंजिला)\b/iu
  );
  if (!m?.[1]) return null;
  const tok = m[1].toLowerCase();
  if (numWordMap[tok] !== undefined) return numWordMap[tok];
  const n = Number.parseInt(tok, 10);
  return Number.isFinite(n) && n >= 1 && n <= 60 ? n : null;
}

function detectBuildingType(text: string): string | null {
  if (/\b(apartment|apartments|apt|flat\s+complex)\b|அபார்ட்மெண்ட்|अपार्टमेंट/iu.test(text)) return 'apartment';
  if (/\b(villa)\b/i.test(text)) return 'villa';
  if (/\b(complex|tower|residency|enclave)\b/i.test(text)) return 'complex';
  if (/\b(building)\b|பில்டிங்|கட்டிடம்|बिल्डिंग|इमारत/iu.test(text)) return 'building';
  if (/\b(house|home)\b|வீடு|ஹவுஸ்|घर|मकान/iu.test(text)) return 'house';
  if (/\b(shop|store|office)\b|கடை|दुकान/iu.test(text)) return 'shop';
  return null;
}

function extractNearbyLandmark(
  text: string
): {
  nearbyLandmark: string | null;
  landmarkRelation: ExtractedBuildingVisuals['landmarkRelation'];
} {
  const patterns: Array<{
    re: RegExp;
    relation: NonNullable<ExtractedBuildingVisuals['landmarkRelation']>;
  }> = [
    { re: /\bopposite(?:\s+to)?\s+(?:the\s+)?([A-Za-z0-9\s]{2,40}?)(?=[.,;!?\n]|(?:\s+(?:and|with|it|the\s+entrance|on\s+the)\b)|$)/iu, relation: 'OPPOSITE' },
    { re: /\bnext\s+to\s+(?:the\s+)?([A-Za-z0-9\s]{2,40}?)(?=[.,;!?\n]|(?:\s+(?:and|with|it|the\s+entrance|on\s+the)\b)|$)/iu, relation: 'NEXT_TO' },
    { re: /\bbeside\s+(?:the\s+)?([A-Za-z0-9\s]{2,40}?)(?=[.,;!?\n]|(?:\s+(?:and|with|it|the\s+entrance|on\s+the)\b)|$)/iu, relation: 'BESIDE' },
    { re: /\bbehind\s+(?:the\s+)?([A-Za-z0-9\s]{2,40}?)(?=[.,;!?\n]|(?:\s+(?:and|with|it|the\s+entrance|on\s+the)\b)|$)/iu, relation: 'BEHIND' },
    { re: /\bnear\s+(?:the\s+|to\s+)?([A-Za-z0-9\s]{2,40}?)(?=[.,;!?\n]|(?:\s+(?:and|with|it|the\s+entrance|on\s+the)\b)|$)/iu, relation: 'NEAR' },
    { re: /\bafter\s+(?:the\s+)?([A-Za-z0-9\s]{2,40}?)(?=[.,;!?\n]|(?:\s+(?:and|with|it|the\s+entrance|on\s+the)\b)|$)/iu, relation: 'AFTER' },
    { re: /\bbefore\s+(?:the\s+)?([A-Za-z0-9\s]{2,40}?)(?=[.,;!?\n]|(?:\s+(?:and|with|it|the\s+entrance|on\s+the)\b)|$)/iu, relation: 'BEFORE' },
  ];
  for (const p of patterns) {
    const m = text.match(p.re);
    const candidate = m?.[1]?.trim();
    if (
      candidate &&
      candidate.length >= 2 &&
      !/^(?:road|street|left|right|entrance|door|gate|house|building|it|this|that)$/i.test(candidate)
    ) {
      return { nearbyLandmark: candidate, landmarkRelation: p.relation };
    }
  }
  return { nearbyLandmark: null, landmarkRelation: null };
}

function extractOtherVisualFeatures(text: string): string[] {
  const features: string[] = [];
  const featureRes = [
    new RegExp(`\\b(?:(?:${COLOUR_WORDS_EN})\\s+)?(?:name\\s*board|nameplate|sign\\s*board|signage|shutter|arch|pillar|pillars|balcony|wall|grill|grills|fence|porch|awning|tree)\\b`, 'giu'),
    /\b(?:corner\s+(?:plot|house|building)|dead\s+end|narrow\s+(?:lane|alley)|glass\s+door|wooden\s+door|sliding\s+gate|rolling\s+shutter|security\s+(?:cabin|guard|desk))\b/giu,
  ];
  for (const re of featureRes) {
    const matches = text.match(re);
    if (matches) {
      for (const m of matches) {
        const clean = m.trim().toLowerCase();
        if (clean && !features.includes(clean)) features.push(clean);
      }
    }
  }
  return features.slice(0, 6);
}

/**
 * Extracts structured visual attributes from a single or multi-sentence building description
 * without fabricating missing values.
 */
export function extractBuildingVisualAttributes(text: string): ExtractedBuildingVisuals {
  const foundColours: string[] = [];
  for (const c of COLOUR_LEXICON) {
    if (c.re.test(text)) foundColours.push(c.canonical);
  }

  let houseColour: string | null = null;
  let gateColour: string | null = null;

  const houseAdjRe = new RegExp(
    `\\b(${COLOUR_WORDS_EN})\\b(?:\\s+(?:single|one|two|three|four|double|\\d+)[\\s-]*(?:storey|story|floor(?:ed)?|painted|coloured|colored))?\\s+(?:house|building|home|apartment|villa|ghar|veedu|makaan)\\b|(வெள்ளை|வொயிட்|நீல|பச்சை|சிவப்பு|மஞ்சள்|சாம்பல்|கருப்பு)\\s*(?:வீடு|ஹவுஸ்|பில்டிங்)|(सफेद|सफ़ेद|व्हाइट|नीला|हरा|लाल|पीला|काला|भूरा)\\s*(?:घर|मकान|बिल्डिंग)`,
    'iu'
  );
  const housePredRe = new RegExp(
    `\\b(?:house|building|home|apartment|villa)\\s+(?:is|painted|in)\\s+(?:a\\s+)?(${COLOUR_WORDS_EN})\\b`,
    'iu'
  );
  const gateAdjRe = new RegExp(
    `\\b(${COLOUR_WORDS_EN})\\s+(?:main\\s+|sliding\\s+|iron\\s+|metal\\s+|wooden\\s+)?(?:gate|door|darwaza)\\b|(வெள்ளை|நீல|ப்ளூ|பச்சை|சிவப்பு|மஞ்சள்|சாம்பல்|கருப்பு|பிரவுன்)\\s*(?:கேட்|வாசல்)|(सफेद|नीला|नीले|ब्लू|हरा|लाल|पीला|काला|काले|भूरा|भूरी)\\s*(?:गेट|दरवाजा)`,
    'iu'
  );
  const gatePredRe = new RegExp(
    `\\b(?:gate|door)\\s+(?:is|was|painted|colou?red)?\\s*(?:is\\s+)?(${COLOUR_WORDS_EN})\\b`,
    'iu'
  );

  const houseMatch = text.match(houseAdjRe) || text.match(housePredRe);
  if (houseMatch?.[0]) {
    houseColour = findCanonicalColour(houseMatch[0]);
  }
  const gateMatch = text.match(gateAdjRe) || text.match(gatePredRe);
  if (gateMatch?.[0]) {
    gateColour = findCanonicalColour(gateMatch[0]);
  }

  if (!houseColour && !gateColour && foundColours.length === 1) {
    if (/\bgate|door|கேட்|गेट|दरवाजा/iu.test(text)) {
      gateColour = foundColours[0];
    } else {
      houseColour = foundColours[0];
    }
  }

  const buildingType = detectBuildingType(text);
  const floorsCount = parseFloorsCount(text);
  const { nearbyLandmark, landmarkRelation } = extractNearbyLandmark(text);
  const entranceSide = detectSide(text);
  const otherFeatures = extractOtherVisualFeatures(text);

  const summaryParts: string[] = [];
  if (houseColour || floorsCount || buildingType) {
    const descBits = [
      houseColour,
      floorsCount ? `${floorsCount}-storey` : null,
      buildingType ?? (houseColour || floorsCount ? 'building' : null),
    ].filter(Boolean);
    if (descBits.length > 0) summaryParts.push(descBits.join(' '));
  }
  if (gateColour) summaryParts.push(`${gateColour} gate`);
  for (const f of otherFeatures) {
    summaryParts.push(f);
  }
  if (nearbyLandmark) {
    const rel = (landmarkRelation || 'near').toLowerCase().replace('_', ' ');
    summaryParts.push(`${rel} ${nearbyLandmark}`);
  }
  if (entranceSide) {
    summaryParts.push(`entrance on ${entranceSide.toLowerCase()} side`);
  }

  return {
    houseColour,
    gateColour,
    buildingType,
    floorsCount,
    nearbyLandmark,
    landmarkRelation,
    entranceSide,
    otherFeatures,
    visualCues: foundColours,
    accessNote: summaryParts.length > 0 ? summaryParts.join(', ') : text.trim(),
  };
}

/**
 * Applies a natural spoken correction (e.g., "Actually, the gate is brown, not black")
 * to an in-progress destination description draft while preserving remaining attributes.
 */
export function applyDestinationAttributeCorrection(
  currentDraft: string,
  correctionUtterance: string
): string {
  const corr = correctionUtterance.trim();
  const attrNot = corr.match(
    /(?:the\s+)?(gate|door|house|building|home)(?:\s+(?:colour|color))?\s+(?:is|was|to)?\s*([a-z]{3,18})(?:,?\s+not\s+([a-z]{3,18}))?/i
  );
  if (attrNot?.[1] && attrNot?.[2]) {
    const noun = attrNot[1].toLowerCase();
    const newCol = attrNot[2].trim().toLowerCase();
    const oldCol = attrNot[3]?.trim().toLowerCase();

    if (oldCol) {
      const pairRe = new RegExp(`\\b${oldCol}\\s+${noun}\\b`, 'gi');
      if (pairRe.test(currentDraft)) {
        return currentDraft.replace(pairRe, `${newCol} ${noun}`);
      }
      const oldWordRe = new RegExp(`\\b${oldCol}\\b`, 'gi');
      if (oldWordRe.test(currentDraft)) {
        return currentDraft.replace(oldWordRe, newCol);
      }
    }

    const existingAdjRe = new RegExp(`\\b(${COLOUR_WORDS_EN})\\s+${noun}\\b`, 'i');
    if (existingAdjRe.test(currentDraft)) {
      return currentDraft.replace(existingAdjRe, `${newCol} ${noun}`);
    }
    const existingPredRe = new RegExp(`\\b${noun}\\s+is\\s+(${COLOUR_WORDS_EN})\\b`, 'i');
    if (existingPredRe.test(currentDraft)) {
      return currentDraft.replace(existingPredRe, `${noun} is ${newCol}`);
    }

    return `${currentDraft.replace(/[.!?]+$/, '')}. ${noun} is ${newCol}.`;
  }

  const sideMatch = corr.match(/\b(left|right|front|back)\b/i);
  if (sideMatch?.[1] && /\b(side|left|right|entrance)\b/i.test(corr)) {
    const newSide = sideMatch[1].toLowerCase();
    if (/\b(?:left|right|front|back)(?:\s+side)?\b/i.test(currentDraft)) {
      return currentDraft.replace(/\b(?:left|right|front|back)\s+side\b/i, `${newSide} side`);
    }
    return `${currentDraft.replace(/[.!?]+$/, '')}. Entrance on the ${newSide} side.`;
  }

  return `${currentDraft.replace(/[.!?]+$/, '')}. ${corr}`;
}

const CATEGORY_HINTS: Array<{ category: 'MEDICAL' | 'SHOP' | 'TEMPLE' | 'JUNCTION' | 'GATE' | 'HAZARD' | 'OTHER'; re: RegExp }> = [
  { category: 'MEDICAL', re: /\b(?:medical|medicals|pharmacy|clinic|hospital|chemist)\b|மெடிக்கல்(?:ஸ்)?|மருந்தகம்|பார்மசி|मेडिकल|फार्मेसी|दवाई/iu },
  { category: 'SHOP', re: /\b(?:bakery|store|shop|supermarket|mart|hotel|cafe|tea)\b|பேக்கரி|கடை|ஸ்டோர்|ஹோட்டல்|बेकरी|दुकान|स्टोर|होटल/iu },
  { category: 'TEMPLE', re: /\b(?:temple|kovil|mandir|church|mosque|masjid)\b|கோவில்|கோயில்|मंदिर|मस्जिद/iu },
  { category: 'GATE', re: /\b(?:gate|arch|entrance|archway)\b|கேட்|வாசல்|गेट|दरवाजा/iu },
  { category: 'JUNCTION', re: /\b(?:junction|cross|circle|signal|corner|chowk|mod)\b|ஜங்ஷன்|முக்கு|चौक|मोड़/iu },
  { category: 'HAZARD', re: /\b(?:speed\s*breaker|pothole|dead\s*end|barricade|blocked|narrow)\b|பள்ளம்|गड्ढा/iu },
];

function detectLanguage(text: string): VoiceInterpretationResult['detectedLanguage'] {
  const hasTamil = /[\u0B80-\u0BFF]/.test(text);
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  const hasLatin = /[A-Za-z]/.test(text);
  const hasTanglishTokens = /\b(?:idhu|ithu|thaandi|edunga|thirumbunga|ponga|veedu|vellai|neelam|pachai|theru)\b/i.test(text);
  const hasHinglishTokens = /\b(?:yeh|yahan|aage|gali|iske|baad|pehle|daayein|baayein|safed|neela|ghar|darwaza|mudna|lena)\b/i.test(text);

  if (hasTamil && hasLatin) return 'tanglish';
  if (hasTamil) return 'ta';
  if (hasDevanagari && hasLatin) return 'hinglish';
  if (hasDevanagari) return 'hi';
  if (hasTanglishTokens) return 'tanglish';
  if (hasHinglishTokens) return 'hinglish';
  return 'en';
}

function splitIntoClauses(raw: string): string[] {
  // Split at sentence punctuation AND before Tamil/Hindi/English clause connectors
  // while keeping relational markers (`இதுக்கப்புறம்`, `இதுக்கு அப்புறம்`, `iske baad`) inside the second clause.
  const preSplit = raw
    .replace(/([.?!;\n।]+)/g, '$1|SPLIT|')
    .replace(
      /[,\s]+(?=(?:இதுக்கப்புறம்|இதுக்கு\s+அப்புறம்|அதற்குப்\s+பிறகு|அப்புறம்|இதற்கு\s+பிறகு|इसके\s+बाद|उसके\s+बाद|फिर|and\s+then|then\s+turn|after\s+this|after\s+that|iske\s+baad|uske\s+baad))/giu,
      '|SPLIT|'
    );

  return preSplit
    .split('|SPLIT|')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function stripNegations(clause: string): string {
  let clean = clause;
  for (const re of NEGATED_DIRECTION_PATTERNS) {
    clean = clean.replace(re, ' ');
  }
  return clean;
}

function stripSideDescriptors(clause: string): string {
  return clause
    .replace(
      /\b(?:on\s+(?:the|your)\s+(?:left|right)(?:\s+side)?|(?:left|right)\s+(?:side|hand\s+side|wing|gate|door|entrance))\b/giu,
      ' '
    )
    .replace(/(?:வலது|இடது)\s*(?:பக்கம்|பக்கத்துல|சைடு|கேட்|வாசல்)(?!\s*(?:திரும்ப|எடு|போ))/gu, ' ')
    .replace(/(?:दाएं|बाएं|राइट|लेफ्ट)\s*(?:तरफ|ओर|साइड|गेट|दरवाजा|दरवाज़ा)(?!\s*(?:मुड़|लो|ले|जा))/gu, ' ');
}

function inferCategory(text: string): 'MEDICAL' | 'SHOP' | 'TEMPLE' | 'JUNCTION' | 'GATE' | 'HAZARD' | 'OTHER' {
  for (const item of CATEGORY_HINTS) {
    if (item.re.test(text)) return item.category;
  }
  return 'OTHER';
}

function detectSpatialRelation(clause: string): 'AFTER' | 'BEFORE' | 'AT' | 'OPPOSITE' | 'BESIDE' | 'NEXT_JUNCTION' | null {
  if (/\bnext\s+(?:junction|cross|corner|signal)\b|அடுத்த\s*(?:ஜங்ஷன்|தெரு|முக்கு)|अगले\s*मोड़/iu.test(clause)) {
    return 'NEXT_JUNCTION';
  }
  if (/\b(?:after|past|thaandi|iske\s+baad|ke\s+baad|appuram)\b|இதுக்கப்புறம்|இதுக்கு\s*அப்புறம்|அப்புறம்|தாண்டி|इसके\s*बाद|के\s*बाद/iu.test(clause)) {
    return 'AFTER';
  }
  if (/\b(?:before|munnadi|ke\s+pehle|se\s+pehle)\b|முன்னாடி|முன்பு|से\s*पहले|के\s*पहले/iu.test(clause)) {
    return 'BEFORE';
  }
  if (/\b(?:opposite|across|edhire|ke\s+saamne)\b|எதிரே|எதிரில்|के\s*सामने/iu.test(clause)) {
    return 'OPPOSITE';
  }
  if (/\b(?:beside|next\s+to|pakkaththil|bagal)\b|பக்கத்தில்|பக்கத்துல|बगल/iu.test(clause)) {
    return 'BESIDE';
  }
  if (/\b(?:at|near)\b|அருகில்|पास/iu.test(clause)) {
    return 'AT';
  }
  return null;
}

function extractLandmarkNameFromClause(clause: string): string | null {
  const trimmed = clause.trim();
  // Pure relational/directional/negated clauses without a landmark entity
  // Use Unicode-safe lookahead instead of \b so Tamil/Hindi words ending in vowel signs/virama match reliably.
  if (
    /^(?:don'?t|do\s+not|never|turn|take|go|keep|after|before|at\s+the|next|then|and|இதுக்கப்புறம்|இதுக்கு\s+அப்புறம்|அதற்குப்\s+பிறகு|அப்புறம்|இதற்கு(?:\s+பிறகு)?|इसके\s+बाद|उसके\s+बाद|फिर|iske\s+baad|uske\s+baad|right|left|straight|ரைட்|லெஃப்ட்|லெப்ட்|வலது|இடது|நேரா|राइट|लेफ्ट|दाएं|दाहिने|बाएं|सीधा)(?=$|\s|[.,;:!?।])/iu.test(
      trimmed
    )
  ) {
    return null;
  }

  // Remove leading proximal markers, directional commands, and trailing copula/remote words
  const candidate = trimmed
    .replace(/^[.,;:\s।]+|[.,;:\s।]+$/g, '')
    .replace(
      /^(?:this\s+is|i\s+am\s+at|i'm\s+at|we\s+are\s+at|here\s+is|near|opposite|in\s+front\s+of|idhu|ithu|inge|ingathan|yahan|yeh|ye|இது|இங்கே|இங்கதான்|यह|यहाँ)\s+/iu,
      ''
    )
    .replace(/^[.,;:\s।]+|[.,;:\s।]+$/g, '')
    .replace(
      /\s+(?:is\s+two\s+streets.*|is\s+at\s+the\s+next.*|is\s+\d+\s+streets.*|is\s+ahead.*|is\s+on\s+the\s+(?:left|right).*|two\s+streets\s+ahead.*|do\s+gali\s+aage.*|rendu\s+theru.*|thaandi.*|ke\s+baad.*|iske\s+baad.*|hai$|irukku$|iruku$|உள்ளது$|இருக்கு$|है$|पर\s*है$)/iu,
      ''
    )
    .replace(
      /\s*(?:turn\s+right|turn\s+left|take\s+a?\s*right|take\s+a?\s*left|right\s+edunga|left\s+edunga|ரைட்\s*எடுங்க|லெஃப்ட்\s*எடுங்க|வலது.*|இடது.*|दाएं.*|बाएं.*|राइट.*|लेफ्ट.*)$/iu,
      ''
    )
    .replace(/^[.,;:\s।]+|[.,;:\s।]+$/g, '')
    .trim();

  // Reject bare pronoun/generic stubs or colour-only entrance clauses
  if (!candidate || candidate.length < 3) return null;
  if (
    /^(?:it|this|that|here|there|over\s+there|this\s+shop|the\s+shop(?:\s+over\s+there)?|that\s+shop|that\s+building|the\s+corner|house|gate|flat|door|left|right|straight|இது|அது|இதுக்கு|அந்த\s*கடை|यह|वह|वह\s*दुकान)$/iu.test(
      candidate
    )
  ) {
    return null;
  }
  if (/\b(?:house|building|gate|flat|floor|wing|buzzer|bell)\b|வீடு|ஹவுஸ்|கேட்|घर|मकान|गेट/iu.test(candidate)) {
    // Only treat as landmark if it actually carries a named entity like Temple/Medical/Bakery/Tree
    if (!/(?:medical|pharmacy|bakery|shop|store|temple|kovil|mandir|tree|junction|மெடிக்கல்|பேக்கரி|கோவில்|ஆலமரம்|मेडिकल|बेकरी|मंदिर)/iu.test(candidate)) {
      return null;
    }
  }
  return candidate;
}

function detectSide(clause: string): 'LEFT' | 'RIGHT' | 'FRONT' | 'BACK' | 'ADJACENT_STREET' | null {
  if (/\badjacent\s+street|side\s+lane|back\s+lane|அடுத்த\s*தெரு\s*வழி|बगल\s*गली/iu.test(clause)) {
    return 'ADJACENT_STREET';
  }
  if (/\b(?:back|rear|behind|pinnadi|peeche)\b|பின்னாடி|पीछे/iu.test(clause)) return 'BACK';
  if (/\b(?:front|munnadi|saamne)\b|முன்னாடி|सामने/iu.test(clause)) return 'FRONT';
  if (/\b(?:left|idadhu|edathu|baayein)\b|இடது|லெஃப்ட்|बाएं|लेफ्ट/iu.test(clause)) return 'LEFT';
  if (/\b(?:right|valadhu|valathu|daayein)\b|வலது|ரைட்|दाएं|राइट/iu.test(clause)) return 'RIGHT';
  return null;
}

export function interpretDeterministic(rawTranscript: string): VoiceInterpretationResult {
  const transcript = rawTranscript.normalize('NFKC').trim();
  const detectedLanguage = detectLanguage(transcript);

  if (!transcript || transcript.length < 2) {
    return {
      rawTranscript: rawTranscript || ' ',
      detectedLanguage,
      nluProvider: 'deterministic',
      fallbackUsed: false,
      fallbackReason: null,
      confidence: 0,
      observations: [
        {
          kind: 'UNSUPPORTED',
          reason: 'Transcript is empty or too short.',
          clarificationPromptKey: 'EMPTY_TRANSCRIPT',
          evidenceSpan: rawTranscript || ' ',
        },
      ],
    };
  }

  const clauses = splitIntoClauses(transcript);
  const observations: SemanticObservation[] = [];
  let lastLandmarkName: string | null = null;

  const entranceClauses: string[] = [];

  for (const clause of clauses) {
    // 1. Repeat instruction command
    if (/\b(?:repeat|say\s+again)\b|மீண்டும்\s*சொல்லுங்க|மறுபடியும்\s*சொல்லுங்க|दोबारा\s*(?:बोलो|बताओ)/iu.test(clause)) {
      observations.push({ kind: 'REPEAT_INSTRUCTION', evidenceSpan: clause });
      continue;
    }

    // 2. Observation correction / conflict (never silently overwrite!)
    if (
      /\b(?:closed|shut\s+down|permanently\s+closed|moved|wrong\s+turn|incorrect|repainted|outdated|not\s+there)\b|மூடியிருக்கு|தப்பு|தவறு|மாறிடுச்சு|बंद\s*है|गलत|हट\s*गया|रंग\s*बदल/iu.test(
        clause
      )
    ) {
      const correctionType = /\bclosed|shut\b|மூடியிருக்கு|बंद/iu.test(clause)
        ? 'CLOSED'
        : /\bmoved\b|மாறிடுச்சு|हट/iu.test(clause)
          ? 'MOVED'
          : /\bwrong\b|தப்பு|தவறு|गलत/iu.test(clause)
            ? 'WRONG_TURN'
            : /\brepainted\b|रंग/iu.test(clause)
              ? 'REPAINTED'
              : 'OTHER';
      observations.push({
        kind: 'OBSERVATION_CORRECTION',
        correctionType,
        targetHint: extractLandmarkNameFromClause(clause) ?? lastLandmarkName,
        note: clause,
        evidenceSpan: clause,
      });
      continue;
    }

    // 3. Observation confirmation
    if (
      /^(?:yes|correct|confirmed|same\s+gate|still\s+there|accurate|சரி|ஆமா|ஆமாம்|सही\s*है|हाँ)/iu.test(
        clause
      )
    ) {
      observations.push({
        kind: 'OBSERVATION_CONFIRMATION',
        targetHint: lastLandmarkName,
        note: clause,
        evidenceSpan: clause,
      });
      continue;
    }

    // 4. Unit access details (flat / floor / wing / bell / buzzer)
    const unitMatch = clause.match(
      /\b(?:flat|apt|unit|door)\s*(?:no\.?\s*|#)?([a-z0-9-]+)\b|फ्लैट\s*([a-z0-9-]+)|பிளாட்\s*([a-z0-9-]+)/iu
    );
    const floorMatch = clause.match(
      /\b(?:ground|first|second|third|fourth|1st|2nd|3rd|4th|\d+(?:st|nd|rd|th))\s+floor\b|(?:முதல்|இரண்டாவது|மூன்றாவது|\d+-?வது)\s*மாடி|(?:पहली|दूसरी|तीसरी|\d+)\s*(?:मंजिल|फ्लोर)/iu
    );
    const buzzerMatch = /\b(?:ring\s+(?:the\s+)?(?:bell|buzzer)|buzzer|intercom|bell|call\s+on\s+arrival)\b|பெல்|बेल|घंटी/iu.test(
      clause
    );
    if (unitMatch || floorMatch || buzzerMatch) {
      const extractedUnit = unitMatch ? (unitMatch[1] || unitMatch[2] || unitMatch[3] || null) : null;
      observations.push({
        kind: 'UNIT_ACCESS',
        unitNumber: extractedUnit,
        floorHint: floorMatch ? floorMatch[0] : null,
        wingHint: /\b(left|right|north|south|east|west)\s+wing\b/iu.exec(clause)?.[0] ?? null,
        accessNote: clause,
        evidenceSpan: clause,
      });
    }

    // Strip negated directions & non-maneuver side descriptors ("on the left") before detecting turns
    const unnegatedClause = stripNegations(clause);
    const hasExplicitTurnVerb =
      /\b(?:turn|take|go)\b|திரும்ப|எடு|பண்ணு|முड़|लें|लो|जाएं|जाओ|mud|edunga|thirumbunga|lena|mudo/iu.test(
        unnegatedClause
      );

    // 5. Building entrance + visual cues (defer merge so multi-sentence descriptions form one rich record)
    const isEntranceClause =
      /\b(?:house|home|building|apartment|villa|complex|gate|entrance|door|main\s+door|storey|storeys|story|stories|nameboard|nameplate|shutter)\b|வீடு|ஹவுஸ்|கேட்|வாசல்|घर|मकान|गेट|दरवाजा|दरवाज़ा/iu.test(
        clause
      ) ||
      (entranceClauses.length > 0 &&
        !hasExplicitTurnVerb &&
        Boolean(detectSide(clause) || extractNearbyLandmark(clause).nearbyLandmark || findCanonicalColour(clause)));

    if (isEntranceClause) {
      entranceClauses.push(clause);
    }

    const maneuverCandidateClause =
      isEntranceClause && !hasExplicitTurnVerb
        ? ''
        : stripSideDescriptors(unnegatedClause);
    const matchedManeuvers = maneuverCandidateClause
      ? DIRECTION_PATTERNS.filter((d) => d.re.test(maneuverCandidateClause)).map(
          (d) => d.maneuver
        )
      : [];

    // Contradiction check inside same clause (e.g. "Turn left and turn right")
    if (matchedManeuvers.includes('TURN_LEFT') && matchedManeuvers.includes('TURN_RIGHT')) {
      observations.push({
        kind: 'AMBIGUOUS',
        reason: 'Contradictory turning directions detected in the same clause.',
        clarificationPromptKey: 'CONTRADICTORY_DIRECTIONS',
        evidenceSpan: clause,
      });
      continue;
    }

    // 6. Landmark extraction (skip pure building description clauses unless accompanied by a turn)
    let clauseLandmark: string | null = null;
    if (!isEntranceClause || hasExplicitTurnVerb) {
      const remoteMatch = REMOTE_OFFSET_PATTERNS.map((p) => {
        const m = clause.match(p.re);
        return m ? p.extract(m) : null;
      }).find((v): v is string => Boolean(v));

      const hasExplicitProximal = PROXIMAL_MARKERS_RE.test(clause);
      clauseLandmark = extractLandmarkNameFromClause(clause);

      if (clauseLandmark) {
        lastLandmarkName = clauseLandmark;
        const canonicalEnglishName = transliterateLandmarkNameToEnglish(clauseLandmark);
        const category = inferCategory(clauseLandmark);

        if (remoteMatch && !hasExplicitProximal) {
          observations.push({
            kind: 'REMOTE_LANDMARK',
            landmarkName: clauseLandmark,
            canonicalEnglishName,
            category,
            remoteOffsetHint: remoteMatch,
            evidenceSpan: clause,
          });
        } else if (hasExplicitProximal || matchedManeuvers.length > 0 || category !== 'OTHER') {
          observations.push({
            kind: 'PROXIMAL_LANDMARK',
            landmarkName: clauseLandmark,
            canonicalEnglishName,
            category,
            side: detectSide(clause),
            evidenceSpan: clause,
          });
        }
      }
    }

    // 7. Route maneuver extraction (can accompany landmark in same or subsequent clause)
    if (matchedManeuvers.length === 1) {
      const relation = detectSpatialRelation(clause);
      observations.push({
        kind: 'ROUTE_MANEUVER',
        maneuver: matchedManeuvers[0],
        landmarkRelation: relation ?? (lastLandmarkName ? 'AFTER' : null),
        linkedLandmarkName:
          relation === 'NEXT_JUNCTION' ? null : (clauseLandmark ?? lastLandmarkName),
        targetJunctionHint: relation === 'NEXT_JUNCTION' ? 'next junction' : null,
        evidenceSpan: clause,
      });
    }
  }

  if (entranceClauses.length > 0) {
    const combinedEntranceText = entranceClauses.join(' ');
    const visuals = extractBuildingVisualAttributes(combinedEntranceText);
    observations.unshift({
      kind: 'BUILDING_ENTRANCE',
      confirmed: true,
      houseColour: visuals.houseColour,
      gateColour: visuals.gateColour,
      buildingType: visuals.buildingType,
      floorsCount: visuals.floorsCount,
      nearbyLandmark: visuals.nearbyLandmark,
      landmarkRelation: visuals.landmarkRelation,
      entranceSide: visuals.entranceSide,
      entranceDescription: visuals.accessNote,
      otherFeatures: visuals.otherFeatures,
      originalObservation: transcript,
      visualCues: visuals.visualCues,
      accessNote: visuals.accessNote,
      evidenceSpan: entranceClauses[0],
    });
  }

  // If raw utterance contains multiple conflicting maneuvers across clauses without landmark context
  const turnActions = observations.filter(
    (o): o is Extract<SemanticObservation, { kind: 'ROUTE_MANEUVER' }> =>
      o.kind === 'ROUTE_MANEUVER'
  );
  if (
    turnActions.some((t) => t.maneuver === 'TURN_LEFT') &&
    turnActions.some((t) => t.maneuver === 'TURN_RIGHT') &&
    !observations.some((o) => o.kind === 'PROXIMAL_LANDMARK' || o.kind === 'REMOTE_LANDMARK')
  ) {
    return {
      rawTranscript: transcript,
      detectedLanguage,
      nluProvider: 'deterministic',
      fallbackUsed: false,
      fallbackReason: null,
      confidence: 0.2,
      observations: [
        {
          kind: 'AMBIGUOUS',
          reason: 'Conflicting turn directions detected without clear landmark sequence.',
          clarificationPromptKey: 'CONTRADICTORY_DIRECTIONS',
          evidenceSpan: transcript,
        },
      ],
    };
  }

  if (observations.length === 0) {
    // Check if an explicit vague reference was spoken ("near the shop", "over there")
    const isAmbiguousRef =
      /\b(?:near\s+the\s+shop|that\s+building|over\s+there|the\s+corner|somewhere|maybe)\b|அந்த\s*கடை|वह\s*दुकान/iu.test(
        transcript
      );
    return {
      rawTranscript: transcript,
      detectedLanguage,
      nluProvider: 'deterministic',
      fallbackUsed: false,
      fallbackReason: null,
      confidence: 0.15,
      observations: [
        {
          kind: isAmbiguousRef ? 'AMBIGUOUS' : 'UNSUPPORTED',
          reason: isAmbiguousRef
            ? 'Landmark or turn reference is too vague to anchor geographically.'
            : 'Utterance does not contain a supported route, landmark, or entrance instruction.',
          clarificationPromptKey: isAmbiguousRef ? 'AMBIGUOUS_REFERENCE' : 'UNSUPPORTED_UTTERANCE',
          evidenceSpan: transcript,
        },
      ],
    };
  }

  return {
    rawTranscript: transcript,
    detectedLanguage,
    nluProvider: 'deterministic',
    fallbackUsed: false,
    fallbackReason: null,
    confidence: 0.88,
    observations,
  };
}
