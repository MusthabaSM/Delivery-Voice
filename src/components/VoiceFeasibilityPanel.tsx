'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Keyboard, Mic, MicOff, Volume2, AlertTriangle, Play } from 'lucide-react';

type VoiceSampleLang = 'en' | 'ta' | 'hi';

const SAMPLE_PHRASES: Record<VoiceSampleLang, { label: string; bcp47: string; text: string }> = {
  en: {
    label: 'English',
    bcp47: 'en-IN',
    text: 'Approaching Ganesh Medical. Turn right onto 4th Cross Road.',
  },
  ta: {
    label: 'Tamil (தமிழ்)',
    bcp47: 'ta-IN',
    text: 'கணேஷ் மெடிக்கல் அருகில் உள்ளது. வலது பக்கம் திரும்பவும்.',
  },
  hi: {
    label: 'Hindi (हिन्दी)',
    bcp47: 'hi-IN',
    text: 'गणेश मेडिकल पास है। आगे से दाएं मुड़ें।',
  },
};

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

declare global {
  interface Window {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  }
}

function detectScripts(value: string): string[] {
  const scripts: string[] = [];
  if (/[A-Za-z]/.test(value)) scripts.push('Latin');
  if (/[\u0B80-\u0BFF]/.test(value)) scripts.push('Tamil');
  if (/[\u0900-\u097F]/.test(value)) scripts.push('Devanagari');
  return scripts;
}

export function VoiceFeasibilityPanel() {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);

  // Wispr Flow Dictation Test State
  const [dictationText, setDictationText] = useState('');
  const [captureArmedAt, setCaptureArmedAt] = useState<string | null>(null);
  const [lastInputAt, setLastInputAt] = useState<string | null>(null);

  // Browser Web Speech API State
  const [speechRecSupported, setSpeechRecSupported] = useState<boolean | null>(null);
  const [speechRecLang, setSpeechRecLang] = useState<'en-IN' | 'ta-IN' | 'hi-IN'>('en-IN');
  const [listening, setListening] = useState(false);
  const [webSpeechTranscript, setWebSpeechTranscript] = useState('');
  const [webSpeechStatus, setWebSpeechStatus] = useState<string>('Idle');

  // Browser TTS Voices State
  const [ttsSupported, setTtsSupported] = useState<boolean | null>(null);
  const [voicesByLang, setVoicesByLang] = useState<{ en: string[]; ta: string[]; hi: string[] }>({
    en: [],
    ta: [],
    hi: [],
  });
  const [browserTtsStatus, setBrowserTtsStatus] = useState<string>('Ready');

  // eSpeak NG Container WAV Test State
  const [espeakCustomLang, setEspeakCustomLang] = useState<VoiceSampleLang>('en');
  const [espeakCustomText, setEspeakCustomText] = useState(SAMPLE_PHRASES.en.text);
  const [espeakResults, setEspeakResults] = useState<
    Partial<Record<VoiceSampleLang, { bytes: number; latencyMs: number; url: string; status: string }>>
  >({});
  const [espeakError, setEspeakError] = useState<string | null>(null);
  const [espeakLoading, setEspeakLoading] = useState<VoiceSampleLang | null>(null);

  useEffect(() => {
    const SpeechRecCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
    setSpeechRecSupported(Boolean(SpeechRecCtor));

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      setTtsSupported(true);
      const loadVoices = () => {
        const list = window.speechSynthesis.getVoices();
        setVoicesByLang({
          en: list.filter((v) => v.lang.toLowerCase().startsWith('en')).map((v) => `${v.name} (${v.lang})`),
          ta: list.filter((v) => v.lang.toLowerCase().startsWith('ta')).map((v) => `${v.name} (${v.lang})`),
          hi: list.filter((v) => v.lang.toLowerCase().startsWith('hi')).map((v) => `${v.name} (${v.lang})`),
        });
      };
      loadVoices();
      window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
      return () => {
        window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
      };
    } else {
      setTtsSupported(false);
    }
  }, []);

  function armWisprCapture() {
    setCaptureArmedAt(new Date().toISOString());
    textareaRef.current?.focus();
  }

  function startWebSpeechTest() {
    const SpeechRecCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecCtor) {
      setWebSpeechStatus('SpeechRecognition API is not supported in this browser.');
      return;
    }

    try {
      const rec = new SpeechRecCtor();
      rec.lang = speechRecLang;
      rec.interimResults = true;
      rec.continuous = false;
      rec.onresult = (event) => {
        let combined = '';
        for (let i = 0; i < event.results.length; i += 1) {
          combined += event.results[i][0]?.transcript ?? '';
        }
        setWebSpeechTranscript(combined.trim());
      };
      rec.onerror = (event) => {
        setWebSpeechStatus(`Error: ${event.error}`);
        setListening(false);
      };
      rec.onend = () => {
        setListening(false);
        setWebSpeechStatus('Capture ended');
      };
      recognitionRef.current = rec;
      rec.start();
      setListening(true);
      setWebSpeechStatus(`Listening (${speechRecLang})...`);
    } catch (err) {
      setWebSpeechStatus(err instanceof Error ? err.message : 'Failed to start SpeechRecognition');
      setListening(false);
    }
  }

  function stopWebSpeechTest() {
    recognitionRef.current?.stop();
    setListening(false);
  }

  function playBrowserTts(lang: VoiceSampleLang) {
    if (!('speechSynthesis' in window)) {
      setBrowserTtsStatus('window.speechSynthesis is unavailable in this browser.');
      return;
    }
    const sample = SAMPLE_PHRASES[lang];
    const voices = window.speechSynthesis.getVoices();
    const match =
      voices.find((v) => v.lang.toLowerCase() === sample.bcp47.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(lang));

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(sample.text);
    utterance.lang = sample.bcp47;
    if (match) utterance.voice = match;
    utterance.onstart = () =>
      setBrowserTtsStatus(`Speaking ${sample.label} via ${match ? match.name : 'browser default'}`);
    utterance.onerror = (ev) =>
      setBrowserTtsStatus(`Browser TTS error (${ev.error}) — use eSpeak NG fallback below.`);
    utterance.onend = () => setBrowserTtsStatus(`Finished ${sample.label} playback`);
    window.speechSynthesis.speak(utterance);
  }

  async function testEspeakWav(lang: VoiceSampleLang, textToSpeak: string) {
    setEspeakLoading(lang);
    setEspeakError(null);
    const start = performance.now();
    try {
      const res = await fetch('/api/voice/tts/espeak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lang, text: textToSpeak }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        throw new Error(errBody.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const latencyMs = Math.round(performance.now() - start);
      const url = URL.createObjectURL(blob);

      setEspeakResults((prev) => {
        if (prev[lang]?.url) URL.revokeObjectURL(prev[lang]!.url);
        return {
          ...prev,
          [lang]: {
            bytes: blob.size,
            latencyMs,
            url,
            status: 'WAV Ready',
          },
        };
      });

      const audio = new Audio(url);
      await audio.play().catch(() => {
        /* Browser autoplay policy may require manual click on <audio> controls */
      });
    } catch (err) {
      setEspeakError(err instanceof Error ? err.message : 'eSpeak NG synthesis failed');
    } finally {
      setEspeakLoading(null);
    }
  }

  const detectedScripts = detectScripts(dictationText);

  return (
    <section className="rounded-xl border border-amber-300 bg-white p-5 shadow-sm">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
            DEV-ONLY PHASE 1 DIAGNOSTIC
          </span>
          <h2 className="mt-1 text-lg font-semibold text-slate-900">
            Voice Feasibility Test Panel (Wispr Flow, Web Speech API &amp; eSpeak NG)
          </h2>
        </div>
        <p className="text-xs text-slate-500">
          Validates Windows OS-level dictation, regional voice availability, and container WAV audio before Phase 2.
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* 1. Wispr Flow OS-Level Dictation Capture */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Keyboard className="h-4 w-4 text-indigo-600" />
              1. Wispr Flow Focus-Managed Dictation Capture
            </h3>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                lastInputAt ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'
              }`}
            >
              {lastInputAt ? 'Transcript Received' : 'Awaiting Dictation'}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            Click <strong>Focus &amp; Arm</strong>, then trigger your Windows Wispr Flow hotkey to dictate in English, Tamil, Hindi, Tanglish, or Hinglish.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={armWisprCapture}
              className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
            >
              Focus &amp; Arm Capture Box
            </button>
            <button
              type="button"
              onClick={() => {
                setDictationText('');
                setLastInputAt(null);
              }}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Clear
            </button>
          </div>
          <textarea
            ref={textareaRef}
            rows={3}
            value={dictationText}
            onFocus={() => {
              if (!captureArmedAt) setCaptureArmedAt(new Date().toISOString());
            }}
            onChange={(e) => {
              setDictationText(e.target.value);
              setLastInputAt(new Date().toISOString());
            }}
            placeholder="Focus here and dictate via Wispr Flow..."
            className="mt-3 w-full rounded-md border border-slate-300 bg-white p-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
          />
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-slate-600">
            <div>Chars: <strong>{dictationText.length}</strong></div>
            <div>Scripts: <strong>{detectedScripts.length ? detectedScripts.join(', ') : 'None'}</strong></div>
            <div className="col-span-2 truncate">Armed: {captureArmedAt ?? 'Not armed'}</div>
            <div className="col-span-2 truncate">Last Input: {lastInputAt ?? 'None yet'}</div>
          </div>
        </div>

        {/* 2. Browser Web Speech API Check */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Mic className="h-4 w-4 text-sky-600" />
              2. Browser Web Speech API (SpeechRecognition)
            </h3>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                speechRecSupported === true
                  ? 'bg-emerald-100 text-emerald-800'
                  : speechRecSupported === false
                    ? 'bg-rose-100 text-rose-800'
                    : 'bg-slate-200 text-slate-700'
              }`}
            >
              {speechRecSupported === null
                ? 'Checking...'
                : speechRecSupported
                  ? 'API Available'
                  : 'Unsupported'}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <select
              value={speechRecLang}
              onChange={(e) => setSpeechRecLang(e.target.value as 'en-IN' | 'ta-IN' | 'hi-IN')}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
            >
              <option value="en-IN">en-IN (English India)</option>
              <option value="ta-IN">ta-IN (Tamil)</option>
              <option value="hi-IN">hi-IN (Hindi)</option>
            </select>
            {!listening ? (
              <button
                type="button"
                disabled={!speechRecSupported}
                onClick={startWebSpeechTest}
                className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Mic className="h-3.5 w-3.5" /> Start Mic Test
              </button>
            ) : (
              <button
                type="button"
                onClick={stopWebSpeechTest}
                className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700"
              >
                <MicOff className="h-3.5 w-3.5" /> Stop
              </button>
            )}
          </div>
          <p className="mt-2 text-xs text-slate-600">Status: <strong>{webSpeechStatus}</strong></p>
          <div className="mt-2 min-h-[56px] rounded-md border border-slate-200 bg-white p-2.5 text-sm text-slate-800">
            {webSpeechTranscript || <span className="text-slate-400">Live browser SpeechRecognition transcript appears here...</span>}
          </div>
        </div>

        {/* 3. Browser TTS Inspector */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Volume2 className="h-4 w-4 text-emerald-600" />
              3. Browser TTS (speechSynthesis) Voice Packs
            </h3>
            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-800">
              {ttsSupported ? 'Supported' : 'Unavailable'}
            </span>
          </div>
          <div className="mt-3 space-y-2 text-xs">
            {(['en', 'ta', 'hi'] as const).map((lang) => {
              const count = voicesByLang[lang].length;
              return (
                <div key={lang} className="flex items-center justify-between rounded border border-slate-200 bg-white px-2.5 py-2">
                  <div className="flex items-center gap-2">
                    {count > 0 ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-amber-600" />
                    )}
                    <span className="font-medium text-slate-800">{SAMPLE_PHRASES[lang].label}</span>
                    <span className={count > 0 ? 'text-emerald-700' : 'text-amber-700'}>
                      {count > 0 ? `${count} voice(s)` : 'Missing OS voice pack → use eSpeak NG'}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={!ttsSupported}
                    onClick={() => playBrowserTts(lang)}
                    className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  >
                    Speak
                  </button>
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-slate-600">Status: {browserTtsStatus}</p>
        </div>

        {/* 4. Containerized eSpeak NG WAV Synthesis */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Play className="h-4 w-4 text-violet-600" />
            4. Containerized eSpeak NG WAV Synthesis (/api/voice/tts/espeak)
          </h3>
          <p className="mt-1 text-xs text-slate-600">
            Synthesizes real <code>audio/wav</code> inside the Linux container via <code>execFile(&apos;espeak-ng&apos;)</code>.
          </p>

          <div className="mt-3 space-y-2">
            {(['en', 'ta', 'hi'] as const).map((lang) => {
              const result = espeakResults[lang];
              return (
                <div key={lang} className="rounded border border-slate-200 bg-white p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">{SAMPLE_PHRASES[lang].label}</span>
                    <button
                      type="button"
                      disabled={espeakLoading !== null}
                      onClick={() => testEspeakWav(lang, SAMPLE_PHRASES[lang].text)}
                      className="rounded bg-violet-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-violet-700 disabled:opacity-50"
                    >
                      {espeakLoading === lang ? 'Synthesizing...' : `Play ${lang.toUpperCase()} WAV`}
                    </button>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{SAMPLE_PHRASES[lang].text}</p>
                  {result && (
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      <span className="text-xs font-medium text-emerald-700">
                        {result.bytes} bytes · {result.latencyMs} ms
                      </span>
                      <audio controls src={result.url} className="h-8 max-w-full" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
            <select
              value={espeakCustomLang}
              onChange={(e) => setEspeakCustomLang(e.target.value as VoiceSampleLang)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            >
              <option value="en">en</option>
              <option value="ta">ta</option>
              <option value="hi">hi</option>
            </select>
            <input
              type="text"
              value={espeakCustomText}
              onChange={(e) => setEspeakCustomText(e.target.value)}
              maxLength={300}
              className="min-w-[180px] flex-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
              placeholder="Custom phrase (max 300 chars)"
            />
            <button
              type="button"
              disabled={espeakLoading !== null}
              onClick={() => testEspeakWav(espeakCustomLang, espeakCustomText)}
              className="rounded bg-slate-800 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-900 disabled:opacity-50"
            >
              Synthesize Custom
            </button>
          </div>
          {espeakError && (
            <p className="mt-2 text-xs font-medium text-rose-700">Error: {espeakError}</p>
          )}
        </div>
      </div>
    </section>
  );
}
