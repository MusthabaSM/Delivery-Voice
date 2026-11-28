export interface NormalizedAddressComponents {
  rawText: string;
  rawUnitText: string | null;
  houseNumber: string | null;
  unitNumber: string | null;
  buildingName: string | null;
  streetName: string | null;
  locality: string | null;
  pincode: string | null;
  normalizedText: string;
}

const ABBREVIATION_MAP: Record<string, string> = {
  rd: 'road',
  st: 'street',
  str: 'street',
  mn: 'main',
  crs: 'cross',
  cr: 'cross',
  blk: 'block',
  apt: 'apartment',
  flt: 'flat',
  flr: 'floor',
  nr: 'near',
  opp: 'opposite',
  bldg: 'building',
  res: 'residency',
  ave: 'avenue',
  ln: 'lane',
  blr: 'bengaluru',
  bangalore: 'bengaluru',
  no: '',
  number: '',
};

const ORDINAL_SUFFIX_RE = /^\d+(st|nd|rd|th)$/i;
const HOUSE_TOKEN_RE = /^(\d+[a-z]?(?:[/-][a-z0-9]+)*)$/i;

function expandAbbreviations(tokens: string[]): string[] {
  const joined = tokens.join(' ').replace(/\bindira\s+nagar\b/g, 'indiranagar');
  return joined
    .split(/\s+/)
    .map((t) => ABBREVIATION_MAP[t] ?? t)
    .filter((t) => t.length > 0);
}

/**
 * Normalizes Indian urban delivery addresses while preserving meaningful
 * house-number separators (`/`, `-`) such as `12/4`, `12-A`, and `12A/2`.
 */
export function normalizeAddress(
  rawAddress: string,
  rawUnitText?: string | null
): NormalizedAddressComponents {
  let working = rawAddress.normalize('NFKC').toLowerCase();

  // Extract 6-digit Indian PIN code first
  const pinMatch = working.match(/\b([1-9]\d{5})\b/);
  const pincode = pinMatch ? pinMatch[1] : null;
  if (pinMatch) {
    working = working.replace(pinMatch[0], ' ');
  }

  // Extract unit number from explicit rawUnitText first, else inline unit pattern
  let unitNumber: string | null = null;
  if (rawUnitText && rawUnitText.trim()) {
    const cleanedUnit = rawUnitText
      .normalize('NFKC')
      .toLowerCase()
      .replace(/^(flat|apt|apartment|unit|door|suite|ste|flr|floor|no\.?|#)\s*/i, '')
      .replace(/[,.;:]+/g, ' ')
      .trim()
      .replace(/\s+/g, '-');
    if (cleanedUnit) {
      unitNumber = cleanedUnit;
    }
  }

  const inlineUnitRe =
    /\b(?:flat|apt|apartment|unit|door|suite|ste|flr|floor)\s*(?:no\.?\s*|#)?([a-z0-9]+(?:[/-][a-z0-9]+)?)\b/i;
  const inlineUnitMatch = working.match(inlineUnitRe);
  if (inlineUnitMatch) {
    if (!unitNumber) {
      unitNumber = inlineUnitMatch[1].toLowerCase();
    }
    working = working.replace(inlineUnitMatch[0], ' ');
  }

  // Extract explicit house/plot/door number prefix (preserving `/` and `-`)
  let houseNumber: string | null = null;
  const explicitHouseRe =
    /(?:^|[\s,])(?:h\.?\s*no\.?|plot\s*(?:no\.?)?|door\s*(?:no\.?)?|no\.?|#)\s*([0-9]+[a-z]?(?:[/-][a-z0-9]+)*)(?=$|[\s,])/i;
  const explicitHouseMatch = working.match(explicitHouseRe);
  if (explicitHouseMatch) {
    houseNumber = explicitHouseMatch[1].toLowerCase();
    working = working.replace(explicitHouseMatch[0], ' ');
  }

  // Clean outer punctuation while keeping `/` and `-` inside alphanumeric tokens
  const cleaned = working
    .replace(/[,.;:()[\]{}]/g, ' ')
    .replace(/(^|\s)[/-]+|[/-]+(\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const rawTokens = cleaned ? cleaned.split(' ') : [];

  // Fallback house number extraction: first token matching house pattern (not ordinal like `10th`)
  const remainingTokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i];
    if (
      !houseNumber &&
      HOUSE_TOKEN_RE.test(tok) &&
      !ORDINAL_SUFFIX_RE.test(tok) &&
      tok.length <= 12
    ) {
      houseNumber = tok.toLowerCase();
      continue;
    }
    remainingTokens.push(tok);
  }

  const expandedTokens = expandAbbreviations(remainingTokens);

  // Extract street pattern like `10th main road`, `4th cross road`, `8th main`
  const streetMatch = expandedTokens
    .join(' ')
    .match(/\b(\d+(?:st|nd|rd|th)?\s+(?:main|cross)\s*(?:road|street|lane)?|[a-z]+\s+(?:road|street|lane|avenue))\b/i);
  const streetName = streetMatch ? streetMatch[1].trim() : null;

  const knownLocalities = ['indiranagar', 'koramangala', 'halasuru', 'jayanagar', 'bengaluru'];
  const foundLocality = expandedTokens.find((t) => t === 'indiranagar')
    ?? expandedTokens.find((t) => knownLocalities.includes(t))
    ?? null;

  // Building tokens = expanded tokens minus street & locality/city noise
  const streetTokens = new Set((streetName ?? '').split(/\s+/).filter(Boolean));
  const localityTokens = new Set(['indiranagar', 'bengaluru', 'karnataka', 'india']);
  const buildingTokens = expandedTokens.filter(
    (t) => !streetTokens.has(t) && !localityTokens.has(t)
  );
  const buildingName = buildingTokens.length > 0 ? buildingTokens.join(' ') : null;

  const normalizedParts = [
    houseNumber,
    ...expandedTokens,
    pincode,
  ].filter((p): p is string => Boolean(p && p.length > 0));

  return {
    rawText: rawAddress,
    rawUnitText: rawUnitText ?? null,
    houseNumber,
    unitNumber,
    buildingName,
    streetName,
    locality: foundLocality,
    pincode,
    normalizedText: normalizedParts.join(' '),
  };
}
