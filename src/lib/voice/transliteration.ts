/**
 * Deterministic Tamil / Devanagari script transliterator + domain glossary
 * preserving original landmark identities across languages without inventing names.
 */

const EXACT_PHRASE_MAP: Array<[RegExp, string]> = [
  [/கணேஷ்\s*மெடிக்கல்(?:ஸ்)?/g, 'Ganesh Medical'],
  [/गणेश\s*मेडिकल(?:्स)?/g, 'Ganesh Medical'],
  [/ஸ்ரீ\s*லட்சுமி\s*பேக்கரி/g, 'Sree Lakshmi Bakery'],
  [/श्री\s*लक्ष्मी\s*बेकरी/g, 'Sree Lakshmi Bakery'],
  [/ஆலமரம்/g, 'Alamaram'],
  [/पीपल\s*का\s*पेड़/g, 'Peepal Tree'],
  [/மெடிக்கல்(?:ஸ்)?/g, 'Medical'],
  [/मेडिकल(?:्स)?/g, 'Medical'],
  [/பார்மசி/g, 'Pharmacy'],
  [/फार्मेसी/g, 'Pharmacy'],
  [/மருந்தகம்/g, 'Medical'],
  [/பேக்கரி/g, 'Bakery'],
  [/बेकरी/g, 'Bakery'],
  [/ஹோட்டல்/g, 'Hotel'],
  [/होटल/g, 'Hotel'],
  [/கோவில்|கோயில்/g, 'Temple'],
  [/मंदिर/g, 'Temple'],
  [/மார்க்கெட்/g, 'Market'],
  [/मार्केट/g, 'Market'],
];

const TAMIL_CHAR_MAP: Record<string, string> = {
  அ: 'a', ஆ: 'aa', இ: 'i', ஈ: 'ee', உ: 'u', ஊ: 'oo', எ: 'e', ஏ: 'ae', ஐ: 'ai', ஒ: 'o', ஓ: 'oo', ஔ: 'au',
  க: 'k', ங: 'ng', ச: 'ch', ஞ: 'nj', ட: 't', ண: 'n', த: 'th', ந: 'n', ப: 'p', ம: 'm',
  ய: 'y', ர: 'r', ல: 'l', வ: 'v', ழ: 'zh', ள: 'l', ற: 'r', ன: 'n',
  ஜ: 'j', ஷ: 'sh', ஸ: 's', ஹ: 'h',
};

const TAMIL_VOWEL_SIGNS: Record<string, string> = {
  '\u0BBE': 'aa', '\u0BBF': 'i', '\u0BC0': 'ee', '\u0BC1': 'u', '\u0BC2': 'oo',
  '\u0BC6': 'e', '\u0BC7': 'ae', '\u0BC8': 'ai', '\u0BCA': 'o', '\u0BCB': 'oo', '\u0BCC': 'au',
  '\u0BCD': '',
};

const DEVANAGARI_CONSONANTS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h',
};

const DEVANAGARI_VOWELS: Record<string, string> = {
  अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au',
};

const DEVANAGARI_MATRAS: Record<string, string> = {
  '\u093E': 'aa', '\u093F': 'i', '\u0940': 'ee', '\u0941': 'u', '\u0942': 'oo',
  '\u0947': 'e', '\u0948': 'ai', '\u094B': 'o', '\u094C': 'au', '\u094D': '', '\u0902': 'n',
};

function phoneticTransliterate(input: string): string {
  const chars = Array.from(input);
  let out = '';
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    const next = chars[i + 1];

    if (ch in TAMIL_CHAR_MAP) {
      const base = TAMIL_CHAR_MAP[ch];
      if (next && next in TAMIL_VOWEL_SIGNS) {
        out += base + TAMIL_VOWEL_SIGNS[next];
        i += 1;
      } else {
        out += `${base}a`;
      }
      continue;
    }

    if (ch in DEVANAGARI_CONSONANTS) {
      const base = DEVANAGARI_CONSONANTS[ch];
      if (next && next in DEVANAGARI_MATRAS) {
        out += base + DEVANAGARI_MATRAS[next];
        i += 1;
      } else {
        out += `${base}a`;
      }
      continue;
    }

    if (ch in DEVANAGARI_VOWELS) {
      out += DEVANAGARI_VOWELS[ch];
      continue;
    }

    out += ch;
  }
  return out;
}

export function transliterateLandmarkNameToEnglish(rawName: string): string {
  let working = rawName.trim();
  for (const [pattern, replacement] of EXACT_PHRASE_MAP) {
    working = working.replace(pattern, replacement);
  }
  if (/[\u0B80-\u0BFF\u0900-\u097F]/.test(working)) {
    working = phoneticTransliterate(working);
  }
  return working
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}
