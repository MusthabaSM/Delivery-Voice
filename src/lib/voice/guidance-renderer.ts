import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';
import { transliterateLandmarkNameToEnglish } from '@/lib/voice/transliteration';

export type GuidancePhraseKind =
  | 'STOP_ORIENTATION'
  | 'FUSED_LANDMARK_TURN'
  | 'LANDMARK_PASS'
  | 'ROUTE_TURN'
  | 'FINAL_APPROACH_ENTRANCE'
  | 'DESTINATION_ARRIVED'
  | 'CONFLICT_CAUTION'
  | 'OFF_ROUTE_REASSESS'
  | 'CONTRIBUTION_SAVED';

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

    case 'FINAL_APPROACH_ENTRANCE': {
      const desc = input.entranceDesc || 'verified building entrance';
      const unit = input.unitNote ? ` ${input.unitNote}.` : '';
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

    case 'CONFLICT_CAUTION':
      if (lang === 'ta') return `எச்சரிக்கை: முரண்பட்ட முகவரி தகவல் உள்ளது. நேரில் சரிபார்க்கவும்.`;
      if (lang === 'hi') return `सावधानी: इस स्थान के बारे में परस्पर विरोधी जानकारी है, कृपया सामने देखकर पुष्टि करें।`;
      if (lang === 'tanglish') return `Caution: indha place pathi conflicting note irukku, check pannikonga.`;
      if (lang === 'hinglish') return `Dhyan dein: yahan conflicting observation hai, khud verify karein.`;
      return `Caution: conflicting rider observations exist for this cue. Verify visually.`;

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
