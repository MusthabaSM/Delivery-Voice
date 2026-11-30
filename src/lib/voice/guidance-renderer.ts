import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';
import { transliterateLandmarkNameToEnglish } from '@/lib/voice/transliteration';

export type GuidancePhraseKind =
  | 'STOP_ORIENTATION'
  | 'FUSED_LANDMARK_TURN'
  | 'LANDMARK_PASS'
  | 'ROUTE_TURN'
  | 'IMMEDIATE_TURN'
  | 'CONTINUE_STRAIGHT'
  | 'FINAL_APPROACH_ENTRANCE'
  | 'DESTINATION_ARRIVED'
  | 'CONFLICT_CAUTION'
  | 'OFF_ROUTE_REASSESS'
  | 'CONTRIBUTION_SAVED';

export interface GuidanceVisualDetails {
  houseColour?: string | null;
  gateColour?: string | null;
  buildingType?: string | null;
  floorsCount?: number | null;
  nearbyLandmark?: string | null;
  landmarkRelation?: string | null;
  side?: string | null;
  otherFeatures?: string[];
  unverified?: boolean;
}

export interface GuidanceRenderInput {
  kind: GuidancePhraseKind;
  lang: SupportedVoiceLanguage;
  landmarkName?: string | null;
  actionType?: string | null;
  roadName?: string | null;
  distanceM?: number | null;
  entranceDesc?: string | null;
  unitNote?: string | null;
  savedSummary?: string | null;
  visualDetails?: GuidanceVisualDetails | null;
}

function sidePhrase(side: string | null | undefined, lang: SupportedVoiceLanguage): string {
  const s = (side || '').toUpperCase();
  if (s === 'LEFT') {
    if (lang === 'ta') return 'இடது பக்கத்தில்';
    if (lang === 'hi') return 'बाएं तरफ';
    if (lang === 'tanglish') return 'left pakkam';
    if (lang === 'hinglish') return 'left side';
    return 'on the left';
  }
  if (s === 'RIGHT') {
    if (lang === 'ta') return 'வலது பக்கத்தில்';
    if (lang === 'hi') return 'दाएं तरफ';
    if (lang === 'tanglish') return 'right pakkam';
    if (lang === 'hinglish') return 'right side';
    return 'on the right';
  }
  if (s === 'BACK') {
    if (lang === 'ta') return 'பின்புறம்';
    if (lang === 'hi') return 'पीछे की तरफ';
    return 'at the rear';
  }
  if (s === 'FRONT') {
    if (lang === 'ta') return 'முன்புறம்';
    if (lang === 'hi') return 'सामने की तरफ';
    return 'at the front';
  }
  return '';
}

function renderStructuredDestinationGuidance(
  v: GuidanceVisualDetails,
  lang: SupportedVoiceLanguage,
  unit: string
): string | null {
  if (!v.houseColour && !v.gateColour && !v.buildingType && !v.floorsCount && !v.nearbyLandmark) {
    return null;
  }
  const side = sidePhrase(v.side, lang);
  const bType = v.buildingType || 'house';
  const floors = v.floorsCount ? `${v.floorsCount}-storey ` : '';
  const housePhrase = v.houseColour ? `${v.houseColour} ${floors}${bType}` : `${floors}${bType}`;
  const gatePhrase = v.gateColour ? `${v.gateColour} gate` : '';
  const extraFeature = v.otherFeatures && v.otherFeatures.length > 0 ? v.otherFeatures[0] : '';
  const rel = (v.landmarkRelation || 'near').toLowerCase().replace('_', ' ');
  const lmPhrase = v.nearbyLandmark ? `${rel} ${v.nearbyLandmark}` : '';
  const lookForBits = [
    housePhrase,
    gatePhrase ? `with a ${gatePhrase}` : '',
    extraFeature ? `and ${extraFeature}` : '',
    lmPhrase,
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  const formattedLookFor = lookForBits
    ? `${lookForBits[0].toUpperCase()}${lookForBits.slice(1)}`
    : '';
  const unverifiedNote = v.unverified
    ? lang === 'ta'
      ? ' (சரிபார்க்கப்படாத குறிப்பு).'
      : lang === 'hi'
        ? ' (असत्यापित नोट).'
        : lang === 'tanglish'
          ? ' (unverified note).'
          : lang === 'hinglish'
            ? ' (unverified note).'
            : ' (unverified rider note).'
    : '.';

  if (lang === 'ta') {
    return `உங்கள் இலக்கு முன்னால் ${side ? `${side} ` : ''}உள்ளது: ${formattedLookFor}${unverifiedNote}${unit}`;
  }
  if (lang === 'hi') {
    return `आपकी मंज़िल आगे ${side ? `${side} ` : ''}है: ${formattedLookFor}${unverifiedNote}${unit}`;
  }
  if (lang === 'tanglish') {
    return `Destination munnadi ${side ? `${side} ` : ''}irukku: ${formattedLookFor}${unverifiedNote}${unit}`;
  }
  if (lang === 'hinglish') {
    return `Destination aage ${side ? `${side} ` : ''}hai: ${formattedLookFor}${unverifiedNote}${unit}`;
  }

  return `Your destination is ahead${side ? ` ${side}` : ''}. Look for a ${lookForBits}${unverifiedNote}${unit}`;
}

function formatLandmarkForLanguage(
  rawName: string | null | undefined,
  lang: SupportedVoiceLanguage
): string {
  if (!rawName) return '';
  if (lang === 'en' || lang === 'tanglish' || lang === 'hinglish') {
    return transliterateLandmarkNameToEnglish(rawName);
  }
  return rawName;
}

function actionLabel(action: string | null | undefined, lang: SupportedVoiceLanguage): string {
  const a = (action || '').toUpperCase();
  const map: Record<string, Record<SupportedVoiceLanguage, string>> = {
    TURN_RIGHT: {
      en: 'turn right',
      ta: 'வலது பக்கம் திரும்பவும்',
      hi: 'दाएं मुड़ें',
      tanglish: 'right thirumbunga',
      hinglish: 'right mudna hai',
    },
    TURN_LEFT: {
      en: 'turn left',
      ta: 'இடது பக்கம் திரும்பவும்',
      hi: 'बाएं मुड़ें',
      tanglish: 'left thirumbunga',
      hinglish: 'left mudna hai',
    },
    GO_STRAIGHT: {
      en: 'go straight',
      ta: 'நேராக செல்லவும்',
      hi: 'सीधे जाएं',
      tanglish: 'straight ponga',
      hinglish: 'seedha jaana hai',
    },
    U_TURN: {
      en: 'take a U-turn',
      ta: 'யூ-டர்ன் எடுக்கவும்',
      hi: 'यू-टर्न लें',
      tanglish: 'U-turn edunga',
      hinglish: 'U-turn lena hai',
    },
  };
  return map[a]?.[lang] ?? map[a]?.en ?? 'continue';
}

export function renderMultilingualGuidance(input: GuidanceRenderInput): string {
  const lang = input.lang;
  const lm = formatLandmarkForLanguage(input.landmarkName, lang);
  const dist = Math.max(5, Math.round(input.distanceM ?? 40));
  const road = input.roadName || '';
  const act = actionLabel(input.actionType, lang);

  switch (input.kind) {
    case 'STOP_ORIENTATION':
      if (lang === 'ta') return `டெலிவரி தொடங்கியது. பாதை வழிகாட்டல் தயாராக உள்ளது.`;
      if (lang === 'hi') return `डिलीवरी शुरू हो गई है। मार्ग मार्गदर्शन सक्रिय है।`;
      if (lang === 'tanglish') return `Delivery start aachu. Route guidance ready-aa irukku.`;
      if (lang === 'hinglish') return `Delivery shuru ho gayi hai. Route guidance active hai.`;
      return `Delivery active. Route guidance is ready.`;

    case 'FUSED_LANDMARK_TURN':
      if (lang === 'ta') {
        return `${dist} மீட்டரில் ${lm} தாண்டியதும் ${road ? `${road} வழியாக ` : ''}${act}.`;
      }
      if (lang === 'hi') {
        return `${dist} मीटर में ${lm} के बाद ${road ? `${road} पर ` : ''}${act}।`;
      }
      if (lang === 'tanglish') {
        return `${dist}m-la ${lm} thaandi ${road ? `${road}-la ` : ''}${act}.`;
      }
      if (lang === 'hinglish') {
        return `${dist}m mein ${lm} ke baad ${road ? `${road} par ` : ''}${act}.`;
      }
      return `In ${dist}m, pass ${lm} and ${act}${road ? ` onto ${road}` : ''}.`;

    case 'LANDMARK_PASS':
      if (lang === 'ta') return `${dist} மீட்டரில் ${lm} வருகிறது.`;
      if (lang === 'hi') return `${dist} मीटर में ${lm} आने वाला है।`;
      if (lang === 'tanglish') return `${dist}m-la ${lm} varudhu.`;
      if (lang === 'hinglish') return `${dist}m mein ${lm} aane wala hai.`;
      return `Approaching ${lm} in ${dist}m.`;

    case 'ROUTE_TURN':
      if (lang === 'ta') return `${dist} மீட்டரில் ${road ? `${road}-ல் ` : ''}${act}.`;
      if (lang === 'hi') return `${dist} मीटर में ${road ? `${road} पर ` : ''}${act}।`;
      if (lang === 'tanglish') return `${dist}m-la ${road ? `${road}-la ` : ''}${act}.`;
      if (lang === 'hinglish') return `${dist}m mein ${road ? `${road} par ` : ''}${act}.`;
      return `In ${dist}m, ${act}${road ? ` onto ${road}` : ''}.`;

    case 'IMMEDIATE_TURN':
      if (lang === 'ta') {
        return lm
          ? `${lm} தாண்டி ${road ? `${road} வழியாக ` : ''}${act}.`
          : `முன்னால் ${road ? `${road}-ல் ` : ''}${act}.`;
      }
      if (lang === 'hi') {
        return lm
          ? `${lm} के बाद ${road ? `${road} पर ` : ''}${act}।`
          : `आगे ${road ? `${road} पर ` : ''}${act}।`;
      }
      if (lang === 'tanglish') {
        return lm
          ? `${lm} thaandi ${road ? `${road}-la ` : ''}${act}.`
          : `Munnadi ${road ? `${road}-la ` : ''}${act}.`;
      }
      if (lang === 'hinglish') {
        return lm
          ? `${lm} ke baad ${road ? `${road} par ` : ''}${act}.`
          : `Aage ${road ? `${road} par ` : ''}${act}.`;
      }
      return lm
        ? `Pass ${lm} and ${act} ahead${road ? ` onto ${road}` : ''}.`
        : `${act.charAt(0).toUpperCase()}${act.slice(1)} ahead${road ? ` onto ${road}` : ''}.`;

    case 'CONTINUE_STRAIGHT': {
      const hasDist = typeof input.distanceM === 'number' && Number.isFinite(input.distanceM) && input.distanceM >= 15;
      const straightDist = hasDist ? Math.max(15, Math.round(input.distanceM!)) : null;
      if (lang === 'ta') {
        if (lm) return `${lm} தாண்டி ${road ? `${road}-ல் ` : ''}நேராக செல்லவும்.`;
        if (road && straightDist) return `${road} வழியாக ${straightDist} மீட்டர் நேராக செல்லவும்.`;
        if (road) return `${road} வழியாக நேராக செல்லவும்.`;
        return `நேராக செல்லுங்கள். நீங்கள் சரியான பாதையில் உள்ளீர்கள்.`;
      }
      if (lang === 'hi') {
        if (lm) return `${lm} के आगे ${road ? `${road} पर ` : ''}सीधे चलते रहें।`;
        if (road && straightDist) return `${road} पर ${straightDist} मीटर तक सीधे चलें।`;
        if (road) return `${road} पर सीधे चलते रहें।`;
        return `सीधे चलते रहें। आप सही रास्ते पर हैं।`;
      }
      if (lang === 'tanglish') {
        if (lm) return `${lm} thaandi ${road ? `${road}-la ` : ''}straight ponga.`;
        if (road && straightDist) return `${road}-la ${straightDist}m straight ponga.`;
        if (road) return `${road}-la straight ponga.`;
        return `Straight ponga. Correct route-la irukkeenga.`;
      }
      if (lang === 'hinglish') {
        if (lm) return `${lm} ke aage ${road ? `${road} par ` : ''}seedhe chalte rahein.`;
        if (road && straightDist) return `${road} par ${straightDist}m seedhe jaayein.`;
        if (road) return `${road} par seedhe chalte rahein.`;
        return `Seedhe jaayein. Aap sahi route par hain.`;
      }
      if (lm) return `Continue straight past ${lm}${road ? ` along ${road}` : ''}.`;
      if (road && straightDist) return `Continue straight along ${road} for ${straightDist} metres.`;
      if (road) return `Continue straight along ${road}.`;
      return `Keep going straight. You're on the correct route.`;
    }

    case 'FINAL_APPROACH_ENTRANCE': {
      const unit = input.unitNote ? ` ${input.unitNote}.` : '';
      if (input.visualDetails) {
        const structured = renderStructuredDestinationGuidance(input.visualDetails, lang, unit);
        if (structured) return structured;
      }
      const desc = input.entranceDesc || 'verified building entrance';
      if (lang === 'ta') return `இலக்கு அருகில் உள்ளது. நுழைவாயில் குறிப்பு: ${desc}.${unit}`;
      if (lang === 'hi') return `मंज़िल पास है। प्रवेश द्वार संकेत: ${desc}।${unit}`;
      if (lang === 'tanglish') return `Destination kitta vandhachu. Entrance: ${desc}.${unit}`;
      if (lang === 'hinglish') return `Destination paas hai. Entrance note: ${desc}.${unit}`;
      return `Approaching destination. Entrance note: ${desc}.${unit}`;
    }

    case 'DESTINATION_ARRIVED':
      if (lang === 'ta') return `நீங்கள் இலக்கை அடைந்துவிட்டீர்கள்.`;
      if (lang === 'hi') return `आप डिलीवरी स्थान पर पहुंच गए हैं।`;
      if (lang === 'tanglish') return `Destination-ku vandhachu.`;
      if (lang === 'hinglish') return `Aap destination par pahunch gaye hain.`;
      return `You have arrived at the destination.`;

    case 'CONFLICT_CAUTION': {
      const targetName =
        lm || formatLandmarkForLanguage(input.landmarkName, lang) || (
          lang === 'ta'
            ? 'அருகிலுள்ள அடையாளம்'
            : lang === 'hi'
              ? 'नज़दीकी लैंडमार्क'
              : 'nearest landmark'
        );
      if (lang === 'ta') {
        return `முரண்பட்ட அடையாளம்: ${targetName}. நேரில் பார்த்து சரிபார்க்கவும்.`;
      }
      if (lang === 'hi') {
        return `परस्पर विरोधी लैंडमार्क: ${targetName}। कृपया सामने देखकर जांचें।`;
      }
      if (lang === 'tanglish') {
        return `Conflicting landmark: ${targetName}. Neril paarthu check pannunga.`;
      }
      if (lang === 'hinglish') {
        return `Conflicting landmark: ${targetName}. Samne dekh kar verify karein.`;
      }
      return `Conflicting landmark: ${targetName}. Please check visually.`;
    }

    case 'OFF_ROUTE_REASSESS':
      if (lang === 'ta') return `பாதையில் இருந்து விலகியுள்ளீர்கள். பாதை மறுபரிசீலனை செய்யப்படுகிறது.`;
      if (lang === 'hi') return `आप मुख्य मार्ग से अलग हैं। मार्ग की पुनः जांच हो रही है।`;
      if (lang === 'tanglish') return `Route-la irundhu konjam veliya irukkeenga, reassess aagudhu.`;
      if (lang === 'hinglish') return `Aap route se thoda hat gaye hain, reassess ho raha hai.`;
      return `Off active route; suppressing stale turn cues while reassessing.`;

    case 'CONTRIBUTION_SAVED': {
      const summary = input.savedSummary || 'observation';
      if (lang === 'ta') return `பதிவு செய்யப்பட்டது: ${summary}`;
      if (lang === 'hi') return `सुरक्षित रूप से सहेजा गया: ${summary}`;
      if (lang === 'tanglish') return `Save aachu: ${summary}`;
      if (lang === 'hinglish') return `Save ho gaya: ${summary}`;
      return `Saved safely: ${summary}`;
    }
  }
}

/**
 * Generates a live, position-consistent navigation instruction directly from current route state,
 * shared across the map HUD banner, straight-road fallback, and voice Repeat command.
 */
export function describeCurrentNavigationInstruction(params: {
  orderStatus?: string | null;
  navState?: 'ON_ROUTE' | 'OFF_ROUTE' | null;
  safetyState?: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED' | null;
  lang: SupportedVoiceLanguage;
  upcomingTurn: {
    actionType: string;
    toRoadName: string;
    distanceToManeuverM: number;
  } | null;
  roadName?: string | null;
  remainingRouteM?: number | null;
  observedEntranceDesc?: string | null;
}): string {
  const { lang } = params;
  if (params.navState === 'OFF_ROUTE') {
    return renderMultilingualGuidance({ kind: 'OFF_ROUTE_REASSESS', lang });
  }
  if (params.orderStatus === 'DESTINATION_ARRIVED') {
    const arrived = renderMultilingualGuidance({ kind: 'DESTINATION_ARRIVED', lang });
    return params.observedEntranceDesc ? `${arrived} ${params.observedEntranceDesc}` : arrived;
  }
  if (params.upcomingTurn) {
    const dist = Math.max(1, Math.round(params.upcomingTurn.distanceToManeuverM));
    if (dist <= 20) {
      return renderMultilingualGuidance({
        kind: 'IMMEDIATE_TURN',
        lang,
        actionType: params.upcomingTurn.actionType,
        roadName: params.upcomingTurn.toRoadName,
        distanceM: dist,
      });
    }
    return renderMultilingualGuidance({
      kind: 'ROUTE_TURN',
      lang,
      actionType: params.upcomingTurn.actionType,
      roadName: params.upcomingTurn.toRoadName,
      distanceM: dist,
    });
  }
  return renderMultilingualGuidance({
    kind: 'CONTINUE_STRAIGHT',
    lang,
    roadName: params.roadName,
    distanceM: params.remainingRouteM,
  });
}
