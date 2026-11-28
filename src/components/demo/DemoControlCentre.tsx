'use client';

import { useState } from 'react';
import {
  Activity,
  Database,
  FastForward,
  FileSearch,
  MapPin,
  MessageSquare,
  Navigation,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  StepBack,
  StepForward,
  WifiOff,
} from 'lucide-react';
import type { SystemCapabilities } from '@/lib/config/capabilities';
import type { OrderRecord } from '@/lib/delivery/lifecycle';
import type { SimulatorSpeed } from '@/lib/sim/gps-simulator';
import type { SpokenLogEntry } from '@/lib/voice/audio-controller';
import type { OrchestrationTickResult } from '@/lib/voice/orchestrator/decision-engine';
import {
  SharedMemoryInspector,
  type MemoryInspectData,
} from '@/components/inspector/SharedMemoryInspector';

export type DemoEvidenceTab = 'address' | 'nlu' | 'history' | 'inspector';

export interface VoiceTraceData {
  at: string;
  rawTranscript: string;
  sourceType: string;
  status: string;
  nluProvider?: string;
  fallbackUsed?: boolean;
  fallbackReason?: string | null;
  observations?: unknown[];
  driftCheck?: { driftM: number; allowedDriftM: number };
  persistedIds?: {
    contributionId?: string | null;
    landmarkId?: string | null;
    instructionIds?: string[];
    destinationObservationIds?: string[];
  };
  confirmationText?: string;
  clarificationPrompt?: string | null;
}

const SCENARIO_CARDS = [
  {
    key: 'A' as const,
    title: 'Scenario A — Teach the System',
    subtitle: 'Partner A · House A (DEMO-ORD-001)',
    description:
      'Activate Order 1, play along 9th Main Rd toward Ganesh Medical, pause & mark SAFELY_PARKED, then dictate natural speech via Wispr Flow or Browser Mic to teach landmark, turn & entrance cues.',
  },
  {
    key: 'B' as const,
    title: 'Scenario B — Cross-Language Reuse',
    subtitle: 'Partner B · House A Typo (DEMO-ORD-002)',
    description:
      'Demonstrates deterministic fuzzy + PostGIS matching on "42 Lotus Residenzy" + displaced pin, retrieving Partner A’s fused turn cue & entrance note in Hindi prior to arrival.',
  },
  {
    key: 'C' as const,
    title: 'Scenario C — Selective Reuse',
    subtitle: 'Partner C · House B on 8th Main (DEMO-ORD-003)',
    description:
      'Approaches via 9th Main Rd where Partner C receives Ganesh Medical in Tamil while Partner A’s incompatible RIGHT turn and House A’s private entrance remain strictly excluded.',
  },
] as const;

export function DemoControlCentre({
  capabilities,
  mapEngineStatus,
  activePartnerId,
  activeOrder,
  safetyState,
  isPlaying,
  speed,
  progressM,
  totalLengthM,
  accuracyM,
  jitterEnabled,
  offRouteEnabled,
  forceOfflineGeoJson,
  lastTick,
  addressEvidence,
  voiceTrace,
  spokenHistory,
  inspectData,
  resetLoading,
  resetMessage,
  onSelectScenario,
  onTogglePlayPause,
  onChangeSpeed,
  onScrubProgress,
  onStepProgress,
  onSetSafetyState,
  onSetAccuracyMode,
  onTriggerLargeJump,
  onToggleOffRoute,
  onToggleOfflineMap,
  onValidateMemory,
  onDemoReset,
}: {
  capabilities: SystemCapabilities;
  mapEngineStatus: 'online-tiles' | 'offline-geojson' | 'webgl-unavailable';
  activePartnerId: string;
  activeOrder: OrderRecord | null;
  safetyState: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
  isPlaying: boolean;
  speed: SimulatorSpeed;
  progressM: number;
  totalLengthM: number;
  accuracyM: number;
  jitterEnabled: boolean;
  offRouteEnabled: boolean;
  forceOfflineGeoJson: boolean;
  lastTick: OrchestrationTickResult | null;
  addressEvidence: Record<string, unknown> | null;
  voiceTrace: VoiceTraceData | null;
  spokenHistory: SpokenLogEntry[];
  inspectData: MemoryInspectData | null;
  resetLoading: boolean;
  resetMessage: string | null;
  onSelectScenario: (scenario: 'A' | 'B' | 'C') => Promise<void>;
  onTogglePlayPause: () => void;
  onChangeSpeed: (s: SimulatorSpeed) => void;
  onScrubProgress: (m: number) => void;
  onStepProgress: (deltaM: number) => void;
  onSetSafetyState: (state: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED') => Promise<void>;
  onSetAccuracyMode: (accuracyM: number, jitter: boolean) => void;
  onTriggerLargeJump: () => void;
  onToggleOffRoute: () => void;
  onToggleOfflineMap: () => void;
  onValidateMemory: (
    targetType: 'LANDMARK' | 'ROUTE_INSTRUCTION' | 'DESTINATION_OBSERVATION',
    targetId: string,
    verdict: 'CONFIRM' | 'CONFLICT'
  ) => Promise<void>;
  onDemoReset: () => Promise<void>;
}) {
  const [activeTab, setActiveTab] = useState<DemoEvidenceTab>('address');

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      {/* Explicit Demo Sandbox Disclaimer & Reset Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-950 border border-amber-300">
            <ShieldAlert className="h-3 w-3" /> SIMULATED DEMONSTRATION CONTROL CENTRE
          </span>
          <p className="mt-1 text-xs text-slate-600">
            Fictional Indiranagar sandbox &amp; PostgreSQL/PostGIS inspector — never implies live marketplace or live GPS hardware feeds.
          </p>
        </div>

        <button
          type="button"
          disabled={resetLoading}
          onClick={() => void onDemoReset()}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-900 hover:bg-rose-100 disabled:opacity-60"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {resetLoading ? 'Resetting...' : 'Reset Demo'}
        </button>
      </div>

      {resetMessage && (
        <div className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-800">
          {resetMessage}
        </div>
      )}

      {/* Judge-Friendly Scenario Switcher (Prepares context ONLY — never fabricates contributions!) */}
      <div className="grid gap-2 sm:grid-cols-3">
        {SCENARIO_CARDS.map((sc) => {
          const selected =
            (sc.key === 'A' && activePartnerId === 'partner-a') ||
            (sc.key === 'B' && activePartnerId === 'partner-b') ||
            (sc.key === 'C' && activePartnerId === 'partner-c');
          return (
            <button
              key={sc.key}
              type="button"
              onClick={() => void onSelectScenario(sc.key)}
              className={`rounded-lg border p-2.5 text-left transition ${
                selected
                  ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600'
                  : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
              }`}
            >
              <div className="text-xs font-bold text-slate-900">{sc.title}</div>
              <div className="mt-0.5 text-[11px] font-semibold text-blue-800">{sc.subtitle}</div>
              <p className="mt-1 text-[11px] leading-snug text-slate-600">{sc.description}</p>
            </button>
          );
        })}
      </div>

      {/* Route-Geometry GPS Playback Simulator */}
      <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
            <Navigation className="h-4 w-4 text-blue-600" />
            <span>Simulated Route-Geometry GPS Playback</span>
            <span className="rounded bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700 border border-slate-200">
              {Math.round(progressM)} / {Math.round(totalLengthM)} m
            </span>
          </div>

          <div className="flex items-center gap-1 text-[11px]">
            <span className="font-medium text-slate-600">Speed:</span>
            {([0.5, 1, 2, 4] as SimulatorSpeed[]).map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => onChangeSpeed(spd)}
                className={`rounded px-2 py-1 font-mono font-semibold ${
                  speed === spd
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>
        </div>

        {/* Scrubber Bar */}
        <input
          type="range"
          min={0}
          max={Math.max(10, Math.round(totalLengthM))}
          value={Math.round(progressM)}
          disabled={!activeOrder?.route}
          onChange={(e) => onScrubProgress(Number(e.target.value))}
          className="w-full accent-blue-600"
        />

        {/* Primary Simulation Transport + Edge Condition Triggers */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            disabled={!activeOrder?.route}
            onClick={onTogglePlayPause}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 font-bold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {isPlaying ? 'Pause Playback' : progressM > 0 ? 'Resume' : 'Play Route'}
          </button>

          <button
            type="button"
            disabled={!activeOrder?.route}
            onClick={() => onStepProgress(-25)}
            className="inline-flex min-h-[38px] items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
          >
            <StepBack className="h-3.5 w-3.5" /> -25m
          </button>
          <button
            type="button"
            disabled={!activeOrder?.route}
            onClick={() => onStepProgress(25)}
            className="inline-flex min-h-[38px] items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
          >
            +25m <StepForward className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={!activeOrder?.route}
            onClick={onTriggerLargeJump}
            className="inline-flex min-h-[38px] items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
          >
            <FastForward className="h-3.5 w-3.5 text-amber-600" /> Large Jump (+110m)
          </button>

          <button
            type="button"
            disabled={!activeOrder?.route}
            onClick={onToggleOffRoute}
            className={`inline-flex min-h-[38px] items-center gap-1 rounded-md border px-2.5 py-1.5 font-semibold ${
              offRouteEnabled
                ? 'border-rose-600 bg-rose-600 text-white'
                : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-100'
            } disabled:opacity-50`}
          >
            Off-Route (~70m)
          </button>

          <button
            type="button"
            onClick={onToggleOfflineMap}
            className={`inline-flex min-h-[38px] items-center gap-1 rounded-md border px-2.5 py-1.5 font-semibold ${
              forceOfflineGeoJson
                ? 'border-amber-600 bg-amber-100 text-amber-950'
                : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-100'
            }`}
          >
            <WifiOff className="h-3.5 w-3.5" /> Offline Map Fallback
          </button>
        </div>

        {/* Explicit Safety State & GPS Accuracy Controls (decoupled from Pause!) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1">
            <span className="font-semibold text-slate-700 mr-1">Server Safety State:</span>
            {(['MOVING', 'STOPPED_IN_TRAFFIC', 'SAFELY_PARKED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => void onSetSafetyState(st)}
                className={`min-h-[32px] rounded px-2.5 py-1 font-semibold ${
                  safetyState === st
                    ? st === 'SAFELY_PARKED'
                      ? 'bg-emerald-700 text-white'
                      : st === 'STOPPED_IN_TRAFFIC'
                        ? 'bg-amber-600 text-white'
                        : 'bg-rose-600 text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <span className="font-semibold text-slate-700 mr-1">Simulated GPS Accuracy:</span>
            {[
              { label: 'Clean (±6m)', acc: 6, jitter: false },
              { label: 'Wobble (±14m)', acc: 14, jitter: true },
              { label: 'Poor GPS (±42m)', acc: 42, jitter: false },
            ].map((mode) => (
              <button
                key={mode.label}
                type="button"
                onClick={() => onSetAccuracyMode(mode.acc, mode.jitter)}
                className={`rounded px-2 py-1 font-medium ${
                  accuracyM === mode.acc && jitterEnabled === mode.jitter
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        {lastTick && (
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
            <span className="font-mono">navState: {lastTick.navState}</span>
            <span>·</span>
            <span className="font-mono">
              distToRoute: {lastTick.distanceToRouteM.toFixed(1)}m / tol {lastTick.jitterToleranceM}m
            </span>
            <span>·</span>
            <span className="font-mono">epoch: {lastTick.contextEpoch}</span>
            {lastTick.suppressedStaleCueKeys.length > 0 && (
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-950">
                Stale suppressed: {lastTick.suppressedStaleCueKeys.length}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Capability Status Badges */}
      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
        <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-800">
          Mode: {capabilities.operationalModeLabel}
        </span>
        <span className="rounded bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-900 border border-emerald-200">
          NLU: {capabilities.nlu.geminiConfigured ? `Gemini (${capabilities.nlu.geminiModel}) + Fallback` : 'Deterministic Keyless'}
        </span>
        <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-700">
          Neural TTS: {capabilities.speechOutput.neuralTtsConfigured ? capabilities.speechOutput.neuralTtsProvider : 'Unconfigured (Browser TTS + eSpeak NG)'}
        </span>
        <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-700">
          Map Engine: {mapEngineStatus}
        </span>
      </div>

      {/* 4 Structured Evidence Tabs */}
      <div className="space-y-3">
        <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2 text-xs">
          {(
            [
              ['address', 'Address Evidence', FileSearch],
              ['nlu', 'Voice & NLU Trace', MessageSquare],
              ['history', `Spoken Log (${spokenHistory.length})`, Activity],
              ['inspector', 'Shared Memory Inspector', Database],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold ${
                activeTab === id
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        {/* Tab 1: Address Resolution Evidence */}
        {activeTab === 'address' && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-bold text-slate-900">
                <MapPin className="h-3.5 w-3.5 text-blue-600" />
                Live Address Resolution Evidence ({activeOrder?.externalOrderId ?? 'none'})
              </span>
              {addressEvidence && (
                <span className="rounded bg-blue-100 px-2 py-0.5 font-mono text-[11px] font-bold text-blue-900">
                  {String(addressEvidence.band ?? '')} · score {Number(addressEvidence.score ?? 0).toFixed(3)}
                </span>
              )}
            </div>
            {addressEvidence ? (
              <pre className="max-h-64 overflow-auto rounded border border-slate-200 bg-white p-2.5 text-[11px] text-slate-800">
                {JSON.stringify(addressEvidence, null, 2)}
              </pre>
            ) : (
              <div className="text-slate-600">Select an order to inspect live address resolution.</div>
            )}
          </div>
        )}

        {/* Tab 2: Voice & NLU Trace */}
        {activeTab === 'nlu' && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            {voiceTrace ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">Last Voice Interpretation Trace</span>
                  <div className="flex flex-wrap gap-1.5 text-[10px]">
                    <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono">{voiceTrace.sourceType}</span>
                    {voiceTrace.nluProvider && (
                      <span className="rounded bg-blue-100 px-1.5 py-0.5 font-mono text-blue-900">
                        {voiceTrace.nluProvider}
                      </span>
                    )}
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-emerald-900">
                      {voiceTrace.status}
                    </span>
                  </div>
                </div>
                <div className="rounded border border-slate-200 bg-white p-2 font-medium text-slate-900">
                  &ldquo;{voiceTrace.rawTranscript}&rdquo;
                </div>
                {voiceTrace.driftCheck && (
                  <div className="font-mono text-[11px] text-slate-700">
                    Accuracy-bounded stationary drift: {voiceTrace.driftCheck.driftM}m / allowed {voiceTrace.driftCheck.allowedDriftM}m
                  </div>
                )}
                <pre className="max-h-56 overflow-auto rounded border border-slate-200 bg-white p-2 text-[11px] text-slate-800">
                  {JSON.stringify(
                    {
                      observations: voiceTrace.observations,
                      persistedIds: voiceTrace.persistedIds,
                      confirmationText: voiceTrace.confirmationText,
                      clarificationPrompt: voiceTrace.clarificationPrompt,
                    },
                    null,
                    2
                  )}
                </pre>
              </>
            ) : (
              <div className="text-slate-600">
                No live voice submission in this session yet. Park safely in Rider Mode and tap Contribute by Voice.
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Spoken History Log */}
        {activeTab === 'history' && (
          <div className="max-h-72 space-y-1.5 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3">
            {spokenHistory.length === 0 ? (
              <div className="text-xs text-slate-600">
                No cues dispatched yet. Activate a delivery stop and run simulation steps.
              </div>
            ) : (
              spokenHistory.map((item) => (
                <div key={item.id} className="rounded border border-slate-200 bg-white p-2 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="rounded bg-blue-50 px-1.5 py-0.5 font-semibold text-blue-900">
                        {item.source}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{item.language}</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{item.ttsProvider}</span>
                    </div>
                    <span className="font-mono text-slate-500">
                      @{Math.round(item.progressM)}m · {item.outcome}
                    </span>
                  </div>
                  <div className="font-medium text-slate-900">{item.spokenText}</div>
                  {item.reason && (
                    <div className="text-[10px] text-slate-500">{item.reason}</div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* Tab 4: Shared Memory Inspector */}
        {activeTab === 'inspector' && (
          <SharedMemoryInspector
            data={inspectData}
            activePartnerId={activePartnerId}
            onValidateMemory={onValidateMemory}
          />
        )}
      </div>
    </div>
  );
}
