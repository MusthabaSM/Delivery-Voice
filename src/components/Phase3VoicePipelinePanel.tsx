'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Mic,
  MicOff,
  Navigation,
  Radio,
  RefreshCw,
  ShieldCheck,
  Volume2,
} from 'lucide-react';
import type { SystemCapabilities } from '@/lib/config/capabilities';
import { VoiceAudioQueue, type QueuedAudioItem } from '@/lib/voice/audio-queue';
import { VERIFIED_PHASE1_TRANSCRIPTS } from '@/lib/voice/fixtures/verified-transcripts';
import type {
  OrchestratedCue,
  OrchestrationTickResult,
} from '@/lib/voice/orchestrator/decision-engine';
import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';

interface OrderSummary {
  id: string;
  externalOrderId: string;
  partnerId: string;
  status: string;
  rawAddressText: string;
}

interface PartnerSummary {
  partner_id: string;
  display_name: string;
  preferred_language: SupportedVoiceLanguage;
  active_order_id: string | null;
  safety_state: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
  speed_kmh: number;
}

interface ActiveCaptureSnapshot {
  captureId: string;
  partnerId: string;
  orderId: string;
  matchedSegmentId: string | null;
  routeProgressM: number;
  captureAccuracyM: number;
  poorGpsAccuracyWarning: boolean;
  startedAt: string;
  expiresAt: string;
}

interface SpokenHistoryRow {
  cueKey: string;
  category: string;
  source: string;
  language: string;
  spokenText: string;
  ttsProvider: string;
  fallbackUsed: boolean;
  fallbackReason?: string | null;
  outcome: string;
  at: string;
}

interface BrowserSpeechRec {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const CAPTURE_WAYPOINTS = [
  {
    label: 'Ganesh Medical (6m GPS)',
    lat: 12.972058,
    lng: 77.642774,
    accuracyM: 6,
    bearingDeg: 88.4,
  },
  {
    label: 'House A Entrance (5m GPS)',
    lat: 12.971664,
    lng: 77.64402,
    accuracyM: 5,
    bearingDeg: 88.6,
  },
  {
    label: 'Poor GPS @ Ganesh (42m)',
    lat: 12.972058,
    lng: 77.642774,
    accuracyM: 42,
    bearingDeg: 88.4,
  },
  {
    label: 'Drifted 45m Point (5m GPS)',
    lat: 12.97246,
    lng: 77.642774,
    accuracyM: 5,
    bearingDeg: 88.4,
  },
] as const;

const ROUTE_STEP_WAYPOINTS = [
  { label: '1. Start (0m)', lat: 12.972019, lng: 77.641239, acc: 6 },
  { label: '2. Pre-Ganesh (125m)', lat: 12.972047, lng: 77.64237, acc: 6 },
  { label: '3. Pre-Turn Fuse (180m)', lat: 12.972062, lng: 77.64289, acc: 6 },
  { label: '4. Jump Past Junction (240m)', lat: 12.97185, lng: 77.643229, acc: 6 },
  { label: '5. Final Approach (315m)', lat: 12.971662, lng: 77.64385, acc: 6 },
  { label: '6. House A Entrance', lat: 12.971664, lng: 77.64402, acc: 5 },
  { label: '7. GPS Wobble (~14m)', lat: 12.971785, lng: 77.643673, acc: 8 },
  { label: '8. Off-Route (65m S)', lat: 12.97106, lng: 77.643673, acc: 6 },
] as const;

function getMatchingBrowserVoice(lang: SupportedVoiceLanguage): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (lang === 'ta') {
    return voices.find((v) => v.lang.toLowerCase().startsWith('ta')) ?? null;
  }
  if (lang === 'hi') {
    return voices.find((v) => v.lang.toLowerCase().startsWith('hi')) ?? null;
  }
  // Never substitute an unrelated language; tanglish/hinglish require en-IN or en*
  return (
    voices.find((v) => v.lang.toLowerCase() === 'en-in') ??
    voices.find((v) => v.lang.toLowerCase().startsWith('en')) ??
    null
  );
}

export function Phase3VoicePipelinePanel({
  capabilities,
  onDataMutated,
}: {
  capabilities: SystemCapabilities;
  onDataMutated?: () => void;
}) {
  const queueRef = useRef(new VoiceAudioQueue());
  const recRef = useRef<BrowserSpeechRec | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [sessions, setSessions] = useState<PartnerSummary[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState('33333333-3333-4333-8333-333333330001');
  const [targetLang, setTargetLang] = useState<SupportedVoiceLanguage>('en');
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Capture & Contribution State
  const [capLat, setCapLat] = useState('12.972058');
  const [capLng, setCapLng] = useState('77.642774');
  const [capAcc, setCapAcc] = useState('6');
  const [capBearing, setCapBearing] = useState('88.4');
  const [activeCapture, setActiveCapture] = useState<ActiveCaptureSnapshot | null>(null);
  const [transcript, setTranscript] = useState<string>(
    VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript
  );
  const [inputSourceType, setInputSourceType] = useState<
    'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API' | 'SIMULATED_STRUCTURED_FIXTURE'
  >('SIMULATED_STRUCTURED_FIXTURE');
  const [listening, setListening] = useState(false);
  const [sttLang, setSttLang] = useState<'en-IN' | 'ta-IN' | 'hi-IN'>('ta-IN');
  const [interpretPreview, setInterpretPreview] = useState<unknown>(null);
  const [commitResult, setCommitResult] = useState<unknown>(null);

  // Orchestration & Audio Queue State
  const [lastTick, setLastTick] = useState<OrchestrationTickResult | null>(null);
  const [spokenHistory, setSpokenHistory] = useState<SpokenHistoryRow[]>([]);
  const [queueItems, setQueueItems] = useState<QueuedAudioItem[]>([]);
  const [lastWavUrl, setLastWavUrl] = useState<string | null>(null);
  const [ttsProbeStatus, setTtsProbeStatus] = useState<string | null>(null);

  const selectedOrder = orders.find((o) => o.id === selectedOrderId) ?? orders[0] ?? null;
  const activePartnerId = selectedOrder?.partnerId ?? 'partner-a';
  const activeSession = sessions.find((s) => s.partner_id === activePartnerId) ?? null;

  const loadState = useCallback(async () => {
    const res = await fetch('/api/deliveries', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      setOrders(data.orders ?? []);
      setSessions(data.sessions ?? []);
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  async function speakTextWithFallback(
    text: string,
    lang: SupportedVoiceLanguage,
    cueMeta?: { cueKey: string; category: string; source: string }
  ): Promise<{ ok: boolean; provider: string; fallbackUsed: boolean; fallbackReason?: string | null; reason?: string }> {
    const matchingVoice = getMatchingBrowserVoice(lang);
    if (matchingVoice && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const playedBrowser = await new Promise<{ ok: boolean; reason?: string }>((resolve) => {
        try {
          const utt = new SpeechSynthesisUtterance(text);
          utt.voice = matchingVoice;
          utt.lang = matchingVoice.lang;
          const guardTimer = setTimeout(() => resolve({ ok: true }), 8000);
          utt.onend = () => {
            clearTimeout(guardTimer);
            resolve({ ok: true });
          };
          utt.onerror = (ev) => {
            clearTimeout(guardTimer);
            resolve({ ok: false, reason: `Browser TTS error: ${ev.error}` });
          };
          window.speechSynthesis.speak(utt);
        } catch (err) {
          resolve({ ok: false, reason: err instanceof Error ? err.message : 'Browser TTS error' });
        }
      });

      if (playedBrowser.ok) {
        const provider = `browser-tts (${matchingVoice.name})`;
        if (cueMeta) {
          setSpokenHistory((prev) => [
            {
              cueKey: cueMeta.cueKey,
              category: cueMeta.category,
              source: cueMeta.source,
              language: lang,
              spokenText: text,
              ttsProvider: provider,
              fallbackUsed: false,
              outcome: 'SPOKEN',
              at: new Date().toISOString(),
            },
            ...prev,
          ]);
        }
        return { ok: true, provider, fallbackUsed: false };
      }
    }

    // Server TTS router (Sarvam AI if configured, otherwise eSpeak NG WAV fallback)
    const res = await fetch('/api/voice/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang, text: text.slice(0, 300), requestedProvider: 'auto' }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      return {
        ok: false,
        provider: 'none',
        fallbackUsed: false,
        reason: errBody.error ?? `HTTP ${res.status}`,
      };
    }

    const provider = res.headers.get('X-TTS-Provider') ?? 'espeak-ng';
    const fallbackUsed = res.headers.get('X-TTS-Fallback-Used') === 'true';
    const fallbackReason = res.headers.get('X-TTS-Fallback-Reason') || null;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    setLastWavUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return url;
    });

    await new Promise<void>((resolve) => {
      const audio = new Audio(url);
      const timer = setTimeout(resolve, 9000);
      audio.onended = () => {
        clearTimeout(timer);
        resolve();
      };
      audio.onerror = () => {
        clearTimeout(timer);
        resolve();
      };
      void audio.play().catch(() => {
        clearTimeout(timer);
        resolve();
      });
    });

    if (cueMeta) {
      setSpokenHistory((prev) => [
        {
          cueKey: cueMeta.cueKey,
          category: cueMeta.category,
          source: cueMeta.source,
          language: lang,
          spokenText: text,
          ttsProvider: provider,
          fallbackUsed,
          fallbackReason,
          outcome: 'SPOKEN',
          at: new Date().toISOString(),
        },
        ...prev,
      ]);
    }

    return { ok: true, provider, fallbackUsed, fallbackReason };
  }

  async function toggleSafety(state: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED') {
    const res = await fetch('/api/deliveries/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partnerId: activePartnerId,
        safetyState: state,
        speedKmh: state === 'MOVING' ? 22 : 0,
        lat: Number(capLat),
        lng: Number(capLng),
        bearingDeg: Number(capBearing),
      }),
    });
    const data = await res.json();
    setStatusBanner(
      res.ok
        ? `Session safety for ${activePartnerId} set to ${state}.`
        : `Safety update rejected (${res.status}): ${data.error}`
    );
    if (state !== 'SAFELY_PARKED') {
      setActiveCapture(null);
    }
    await loadState();
  }

  async function sendOrderLifecycle(eventType: 'STOP_ACTIVATED' | 'DESTINATION_ARRIVED' | 'DELIVERY_COMPLETED') {
    const res = await fetch('/api/deliveries/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderId: selectedOrder?.id ?? selectedOrderId,
        eventType,
      }),
    });
    const data = await res.json();
    setStatusBanner(
      res.ok
        ? `Order event ${eventType} applied (status: ${data.order?.status ?? eventType}).`
        : `Lifecycle error (${res.status}): ${data.error}`
    );
    await loadState();
    onDataMutated?.();
  }

  async function handleStartServerCapture() {
    setCommitResult(null);
    const res = await fetch('/api/voice/capture/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partnerId: activePartnerId,
        orderId: selectedOrder?.id ?? selectedOrderId,
        lat: Number(capLat),
        lng: Number(capLng),
        accuracyM: Number(capAcc),
        bearingDeg: Number(capBearing),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatusBanner(`Capture start rejected (${res.status}): ${data.error}`);
      return;
    }
    setActiveCapture(data.capture);
    setStatusBanner(
      `Server capture armed (${data.capture.captureId.slice(0, 8)}..., segment=${data.capture.matchedSegmentId ?? 'none'}).`
    );
    textareaRef.current?.focus();
  }

  function startBrowserStt() {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) {
      setStatusBanner('Browser SpeechRecognition is unavailable; use Wispr Flow dictation into the textarea.');
      return;
    }
    const rec = new Ctor();
    rec.lang = sttLang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (ev) => {
      let combined = '';
      for (let i = 0; i < ev.results.length; i += 1) {
        combined += ev.results[i][0]?.transcript ?? '';
      }
      setTranscript(combined.trim());
      setInputSourceType('WEB_SPEECH_API');
    };
    rec.onerror = (ev) => {
      setStatusBanner(`Browser STT error: ${ev.error}`);
      setListening(false);
    };
    rec.onend = () => setListening(false);
    recRef.current = rec;
    rec.start();
    setListening(true);
  }

  async function handlePreviewNlu() {
    const res = await fetch('/api/voice/interpret', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcript }),
    });
    const data = await res.json();
    setInterpretPreview(data);
  }

  async function handleCommitVoiceContribution() {
    if (!activeCapture) {
      setStatusBanner('Start a server voice capture session while SAFELY_PARKED before committing.');
      return;
    }
    const res = await fetch('/api/voice/contribute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        captureId: activeCapture.captureId,
        partnerId: activePartnerId,
        orderId: selectedOrder?.id ?? selectedOrderId,
        sourceType: inputSourceType,
        rawTranscript: transcript,
        languageHint: targetLang,
        currentLat: Number(capLat),
        currentLng: Number(capLng),
        currentAccuracyM: Number(capAcc),
      }),
    });
    const data = await res.json();
    setCommitResult(data);
    if (!res.ok) {
      setStatusBanner(`Contribution blocked (${res.status}): ${data.error}`);
      setActiveCapture(null);
      return;
    }

    setActiveCapture(null);
    setStatusBanner(`Contribution ${data.status}: ${data.confirmationText}`);
    await loadState();
    onDataMutated?.();
    await speakTextWithFallback(data.confirmationText, data.confirmationLanguage ?? targetLang, {
      cueKey: `confirm:${Date.now()}`,
      category: 'CONTRIBUTION_SAVED',
      source: 'RIDER_MEMORY',
    });
  }

  async function runNavigationStep(lat: number, lng: number, acc: number) {
    const orderId = selectedOrder?.id ?? selectedOrderId;
    const res = await fetch('/api/voice/orchestrate/tick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderId,
        partnerId: activePartnerId,
        lat,
        lng,
        speedKmh: 20,
        accuracyM: acc,
        parkedConfirmed: false,
        targetLang,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatusBanner(`Tick failed (${res.status}): ${data.error}`);
      return;
    }

    const tick = data.tick as OrchestrationTickResult;
    setLastTick(tick);

    const queue = queueRef.current;
    queue.setContext(tick.orderId, tick.routeProgressM);
    queue.enqueue(tick.eligibleCues);

    await queue.drain({
      onLifecycle: async (item) => {
        setQueueItems([...queue.getHistory(), ...queue.getPending()]);
        if (['QUEUED', 'PLAYING', 'SPOKEN', 'FAILED', 'EXPIRED'].includes(item.lifecycle)) {
          await fetch('/api/voice/orchestrate/ack', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              orderId: tick.orderId,
              cueKey: item.cue.cueKey,
              outcome: item.lifecycle,
              progressM: tick.routeProgressM,
              failureReason: item.reason ?? null,
            }),
          });
        }
      },
      play: async (cue: OrchestratedCue) =>
        speakTextWithFallback(cue.spokenText, cue.language, {
          cueKey: cue.cueKey,
          category: cue.category,
          source: cue.source,
        }),
    });
    setQueueItems([...queue.getHistory(), ...queue.getPending()]);
    await loadState();
  }

  async function probeTtsRouting(requestedProvider: 'sarvam' | 'auto') {
    const res = await fetch('/api/voice/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lang: targetLang,
        text:
          targetLang === 'ta'
            ? 'கணேஷ் மெடிக்கல் தாண்டியதும் வலது பக்கம் திரும்பவும்.'
            : targetLang === 'hi'
              ? 'गणेश मेडिकल के बाद दाएं मुड़ें।'
              : 'In 45 meters, pass Ganesh Medical and turn right onto 4th Cross Road.',
        requestedProvider,
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      setTtsProbeStatus(`${requestedProvider} -> HTTP ${res.status}: ${body.error}`);
      return;
    }
    const provider = res.headers.get('X-TTS-Provider');
    const fbReason = res.headers.get('X-TTS-Fallback-Reason');
    const dur = res.headers.get('X-Audio-Duration-Seconds');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    setLastWavUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return url;
    });
    setTtsProbeStatus(`${requestedProvider} -> ${provider} (${dur}s, ${blob.size} bytes${fbReason ? `, fallback: ${fbReason}` : ''})`);
  }

  return (
    <section className="space-y-5 rounded-xl border border-emerald-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div>
          <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
            PHASE 3 VOICE PIPELINE &amp; CONTEXTUAL NAVIGATION DIAGNOSTIC
          </span>
          <h2 className="mt-1 text-lg font-semibold text-slate-900">
            Multilingual Voice Capture → Semantic Grounding → Priority Audio Orchestration
          </h2>
          <p className="text-xs text-slate-600">
            NLU:{' '}
            <strong>
              {capabilities.nlu.geminiConfigured
                ? `Gemini (${capabilities.nlu.geminiModel}) + deterministic fallback`
                : 'Deterministic Keyless Engine'}
            </strong>{' '}
            · Neural TTS:{' '}
            <strong>
              {capabilities.speechOutput.neuralTtsConfigured
                ? capabilities.speechOutput.neuralTtsProvider
                : 'Unconfigured (Browser TTS + eSpeak NG fallback)'}
            </strong>
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadState()}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Sync Orders &amp; Sessions
        </button>
      </div>

      {statusBanner && (
        <div className="flex items-center gap-2 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-950">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
          <span>{statusBanner}</span>
        </div>
      )}

      {/* Partner, Order & Language Selector */}
      <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs md:grid-cols-3">
        <div>
          <label className="font-semibold text-slate-700">Active Rider &amp; Order</label>
          <select
            value={selectedOrderId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedOrderId(id);
              const ord = orders.find((o) => o.id === id);
              const sess = ord ? sessions.find((s) => s.partner_id === ord.partnerId) : null;
              if (sess?.preferred_language) setTargetLang(sess.preferred_language);
            }}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5"
          >
            {orders.map((o) => (
              <option key={o.id} value={o.id}>
                {o.externalOrderId} · {o.partnerId} [{o.status}]
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="font-semibold text-slate-700">Target Guidance Language</label>
          <select
            value={targetLang}
            onChange={(e) => setTargetLang(e.target.value as SupportedVoiceLanguage)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5"
          >
            <option value="en">English (en)</option>
            <option value="ta">Tamil (ta)</option>
            <option value="hi">Hindi (hi)</option>
            <option value="tanglish">Tanglish</option>
            <option value="hinglish">Hinglish</option>
          </select>
        </div>

        <div className="space-y-1">
          <div className="font-semibold text-slate-700">
            Session Safety (<code>{activePartnerId}</code>: {activeSession?.safety_state ?? 'UNKNOWN'})
          </div>
          <div className="flex flex-wrap gap-1">
            {(['MOVING', 'STOPPED_IN_TRAFFIC', 'SAFELY_PARKED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => void toggleSafety(st)}
                className={`rounded px-2 py-1 text-[11px] font-medium ${
                  activeSession?.safety_state === st
                    ? 'bg-emerald-700 text-white'
                    : 'border border-slate-300 bg-white text-slate-700'
                }`}
              >
                {st === 'SAFELY_PARKED' ? 'PARKED' : st === 'STOPPED_IN_TRAFFIC' ? 'TRAFFIC' : 'MOVING'}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void sendOrderLifecycle('STOP_ACTIVATED')}
              className="rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-800"
            >
              Activate Stop
            </button>
            <button
              type="button"
              onClick={() => void sendOrderLifecycle('DESTINATION_ARRIVED')}
              className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-900"
            >
              Mark Arrived
            </button>
            <button
              type="button"
              onClick={() => void sendOrderLifecycle('DELIVERY_COMPLETED')}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-800"
            >
              Complete Stop
            </button>
          </div>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Left Column: Voice Capture -> NLU -> Persisted Contribution */}
        <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <ShieldCheck className="h-4 w-4 text-emerald-700" />
            1. Server-Bound Voice Capture &amp; Multilingual NLU Pipeline
          </h3>

          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {CAPTURE_WAYPOINTS.map((wp) => (
              <button
                key={wp.label}
                type="button"
                onClick={() => {
                  setCapLat(String(wp.lat));
                  setCapLng(String(wp.lng));
                  setCapAcc(String(wp.accuracyM));
                  setCapBearing(String(wp.bearingDeg));
                }}
                className="rounded border border-slate-300 bg-white px-2 py-1 hover:bg-slate-100"
              >
                {wp.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-4 gap-2 text-xs">
            <input value={capLat} onChange={(e) => setCapLat(e.target.value)} className="rounded border border-slate-300 bg-white px-2 py-1" placeholder="Lat" />
            <input value={capLng} onChange={(e) => setCapLng(e.target.value)} className="rounded border border-slate-300 bg-white px-2 py-1" placeholder="Lng" />
            <input value={capAcc} onChange={(e) => setCapAcc(e.target.value)} className="rounded border border-slate-300 bg-white px-2 py-1" placeholder="Acc (m)" />
            <input value={capBearing} onChange={(e) => setCapBearing(e.target.value)} className="rounded border border-slate-300 bg-white px-2 py-1" placeholder="Bearing" />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleStartServerCapture()}
              className="inline-flex items-center gap-1.5 rounded bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              <Radio className="h-3.5 w-3.5" /> Start Parked Capture Session
            </button>
            {activeCapture && (
              <span className="rounded bg-emerald-100 px-2 py-1 text-[11px] font-mono text-emerald-950">
                OPEN: {activeCapture.captureId.slice(0, 8)} · seg={activeCapture.matchedSegmentId ?? 'none'} · acc={activeCapture.captureAccuracyM}m
                {activeCapture.poorGpsAccuracyWarning ? ' (POOR GPS WARNING)' : ''}
              </span>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-700">
                Rider Speech Transcript (<code>{inputSourceType}</code>)
              </span>
              <div className="flex items-center gap-1.5">
                <select
                  value={sttLang}
                  onChange={(e) => setSttLang(e.target.value as 'en-IN' | 'ta-IN' | 'hi-IN')}
                  className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px]"
                >
                  <option value="ta-IN">STT ta-IN</option>
                  <option value="hi-IN">STT hi-IN</option>
                  <option value="en-IN">STT en-IN</option>
                </select>
                <button
                  type="button"
                  onClick={() => (listening ? recRef.current?.stop() : startBrowserStt())}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium text-white ${
                    listening ? 'bg-rose-600' : 'bg-slate-800 hover:bg-slate-700'
                  }`}
                >
                  {listening ? <MicOff className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
                  {listening ? 'Stop Mic' : 'Browser Mic'}
                </button>
              </div>
            </div>

            <textarea
              ref={textareaRef}
              rows={2}
              value={transcript}
              onChange={(e) => {
                setTranscript(e.target.value);
                setInputSourceType('WISPR_FLOW_DICTATION');
              }}
              placeholder="Focus here and dictate via Wispr Flow (Ctrl+Win / hotkey) or Browser Mic..."
              className="w-full rounded border border-slate-300 bg-white p-2 text-xs text-slate-900"
            />

            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <span className="self-center font-medium text-slate-500">Test Fixtures:</span>
              <button
                type="button"
                onClick={() => {
                  setTranscript(VERIFIED_PHASE1_TRANSCRIPTS.wisprFlowTamilCodeMixed.rawTranscript);
                  setInputSourceType('SIMULATED_STRUCTURED_FIXTURE');
                }}
                className="rounded border border-slate-300 bg-white px-2 py-0.5 hover:bg-slate-100"
              >
                [Fixture] Phase 1 Wispr TA
              </button>
              <button
                type="button"
                onClick={() => {
                  setTranscript(VERIFIED_PHASE1_TRANSCRIPTS.browserSttTamilCodeMixed.rawTranscript);
                  setInputSourceType('SIMULATED_STRUCTURED_FIXTURE');
                }}
                className="rounded border border-slate-300 bg-white px-2 py-0.5 hover:bg-slate-100"
              >
                [Fixture] Phase 1 STT TA
              </button>
              <button
                type="button"
                onClick={() => {
                  setTranscript('White house with a blue gate on the left.');
                  setInputSourceType('SIMULATED_STRUCTURED_FIXTURE');
                }}
                className="rounded border border-slate-300 bg-white px-2 py-0.5 hover:bg-slate-100"
              >
                [Fixture] House A Entrance
              </button>
              <button
                type="button"
                onClick={() => {
                  setTranscript('Ganesh Medical is two streets ahead.');
                  setInputSourceType('SIMULATED_STRUCTURED_FIXTURE');
                }}
                className="rounded border border-slate-300 bg-white px-2 py-0.5 hover:bg-slate-100"
              >
                [Fixture] Remote Unbound
              </button>
              <button
                type="button"
                onClick={() => {
                  setTranscript("Don't turn right; turn left.");
                  setInputSourceType('SIMULATED_STRUCTURED_FIXTURE');
                }}
                className="rounded border border-slate-300 bg-white px-2 py-0.5 hover:bg-slate-100"
              >
                [Fixture] Negation
              </button>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handlePreviewNlu()}
                className="rounded border border-indigo-300 bg-white px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-50"
              >
                Interpret Transcript (NLU Preview)
              </button>
              <button
                type="button"
                onClick={() => void handleCommitVoiceContribution()}
                className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Commit Grounded Contribution
              </button>
            </div>
          </div>

          {interpretPreview !== null && (
            <pre className="max-h-40 overflow-auto rounded border border-slate-200 bg-white p-2 text-[11px] text-slate-800">
              {JSON.stringify(interpretPreview, null, 2)}
            </pre>
          )}
          {commitResult !== null && (
            <pre className="max-h-44 overflow-auto rounded border border-emerald-200 bg-white p-2 text-[11px] text-slate-800">
              {JSON.stringify(commitResult, null, 2)}
            </pre>
          )}
        </div>

        {/* Right Column: Contextual Navigation Orchestrator & Non-Overlapping Audio Queue */}
        <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Navigation className="h-4 w-4 text-indigo-600" />
            2. Contextual Navigation Tick, Cue Fusion &amp; Audio Queue
          </h3>

          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {ROUTE_STEP_WAYPOINTS.map((pt) => (
              <button
                key={pt.label}
                type="button"
                onClick={() => void runNavigationStep(pt.lat, pt.lng, pt.acc)}
                className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-800 hover:bg-indigo-50"
              >
                {pt.label}
              </button>
            ))}
          </div>

          {lastTick && (
            <div className="rounded border border-slate-200 bg-white p-2.5 text-xs space-y-1">
              <div className="flex flex-wrap gap-2">
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono">
                  navState: {lastTick.navState}
                </span>
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono">
                  progress: {lastTick.routeProgressM}m
                </span>
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono">
                  distToRoute: {lastTick.distanceToRouteM.toFixed(1)}m / tol {lastTick.jitterToleranceM}m
                </span>
                {lastTick.inFinalApproach && (
                  <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">
                    FINAL APPROACH
                  </span>
                )}
              </div>
              {lastTick.suppressedStaleCueKeys.length > 0 && (
                <div className="text-[11px] text-slate-600">
                  Stale Cues Suppressed: {lastTick.suppressedStaleCueKeys.join(', ')}
                </div>
              )}
              {lastTick.suppressedConflictCueKeys.length > 0 && (
                <div className="flex items-center gap-1 text-[11px] text-amber-800">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Conflict Caution Active: {lastTick.suppressedConflictCueKeys.join(', ')}
                </div>
              )}
            </div>
          )}

          {/* TTS Provider Diagnostics */}
          <div className="rounded border border-slate-200 bg-white p-2.5 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                <Volume2 className="h-3.5 w-3.5 text-indigo-600" />
                Routed Speech Output Diagnostics ({targetLang})
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => void probeTtsRouting('auto')}
                  className="rounded border border-slate-300 px-2 py-0.5 text-[11px] hover:bg-slate-100"
                >
                  Test Auto TTS WAV
                </button>
                <button
                  type="button"
                  onClick={() => void probeTtsRouting('sarvam')}
                  className="rounded border border-slate-300 px-2 py-0.5 text-[11px] hover:bg-slate-100"
                >
                  Probe Sarvam Key
                </button>
              </div>
            </div>
            {ttsProbeStatus && <div className="text-[11px] text-slate-700">{ttsProbeStatus}</div>}
            {lastWavUrl && (
              <audio controls src={lastWavUrl} className="h-8 w-full" />
            )}
          </div>

          {/* Spoken Cues History */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
              <span>Spoken Guidance Log ({spokenHistory.length})</span>
              <button
                type="button"
                onClick={() => {
                  queueRef.current.reset();
                  setSpokenHistory([]);
                  setQueueItems([]);
                }}
                className="text-[11px] font-normal text-slate-500 hover:underline"
              >
                Clear Local Log
              </button>
            </div>
            <div className="max-h-56 space-y-2 overflow-auto">
              {spokenHistory.map((item, idx) => (
                <div key={`${item.cueKey}-${idx}`} className="rounded border border-slate-200 bg-white p-2.5 text-xs space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span
                      className={`rounded px-1.5 py-0.5 font-semibold ${
                        item.source === 'FUSED'
                          ? 'bg-emerald-100 text-emerald-900'
                          : item.source === 'RIDER_MEMORY'
                            ? 'bg-violet-100 text-violet-900'
                            : 'bg-slate-100 text-slate-800'
                      }`}
                    >
                      {item.source}
                    </span>
                    <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-indigo-800">
                      {item.language}
                    </span>
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-amber-900">
                      {item.ttsProvider}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700">
                      {item.category}
                    </span>
                  </div>
                  <div className="font-medium text-slate-900">{item.spokenText}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Queue Lifecycle Trace */}
          {queueItems.length > 0 && (
            <div className="rounded border border-slate-200 bg-white p-2 text-[11px] space-y-1">
              <div className="flex items-center gap-1 font-semibold text-slate-700">
                <Activity className="h-3.5 w-3.5 text-emerald-600" />
                Queue Lifecycle Trace
              </div>
              {queueItems.slice(-6).map((q) => (
                <div key={q.cue.cueKey} className="flex items-center justify-between font-mono text-[10px] text-slate-700">
                  <span className="truncate">{q.cue.cueKey}</span>
                  <span>
                    P{q.cue.priority} · {q.lifecycle}
                    {q.reason ? ` (${q.reason})` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
