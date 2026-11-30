'use client';

import { useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Database,
  FastForward,
  FileSearch,
  MapPin,
  MessageSquare,
  Navigation,
  Pause,
  Play,
  RotateCcw,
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
  type RecentPersistedIds,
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

const SCENARIOS = [
  { key: 'A' as const, label: 'Teach', partner: 'partner-a', desc: 'Partner A teaches landmarks & turns via voice.' },
  { key: 'B' as const, label: 'Reuse', partner: 'partner-b', desc: 'Partner B receives A\'s knowledge in Hindi.' },
  { key: 'C' as const, label: 'Selective', partner: 'partner-c', desc: 'Partner C gets shared landmarks, incompatible turns excluded.' },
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
  recentPersistedIds = null,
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
  recentPersistedIds?: RecentPersistedIds | null;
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
  const [activeTab, setActiveTab] = useState<DemoEvidenceTab>('inspector');
  const [simOpen, setSimOpen] = useState(true);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  return (
    <div className="flex flex-col gap-4">
      {/* ═══ Scenario Selection & GPS Simulation ═══ */}
      <div className="divide-y divide-dv-border rounded-2xl border border-dv-border bg-dv-surface overflow-hidden">
        {/* Scenario Section */}
        <div className="p-4 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-dv-text">Demonstration Control</h2>
              <p className="text-xs text-dv-text-secondary">Scenarios &amp; GPS playback</p>
            </div>
            <button
              type="button"
              disabled={resetLoading}
              onClick={() => void onDemoReset()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-60 transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {resetLoading ? 'Resetting…' : 'Reset Demo'}
            </button>
          </div>

          {resetMessage && (
            <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-dv-text-secondary border border-dv-border">
              {resetMessage}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {SCENARIOS.map((sc) => {
              const selected =
                (sc.key === 'A' && activePartnerId === 'partner-a') ||
                (sc.key === 'B' && activePartnerId === 'partner-b') ||
                (sc.key === 'C' && activePartnerId === 'partner-c');
              return (
                <button
                  key={sc.key}
                  type="button"
                  onClick={() => void onSelectScenario(sc.key)}
                  className={`rounded-lg border p-2.5 text-left transition-colors ${
                    selected
                      ? 'border-dv-primary bg-blue-50/80 ring-1 ring-dv-primary'
                      : 'border-dv-border bg-slate-50 hover:bg-slate-100'
                  }`}
                >
                  <div className="text-xs font-bold text-dv-text">
                    {sc.key} · {sc.label}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-dv-text-secondary">{sc.desc}</p>
                </button>
              );
            })}
          </div>

          {/* Scenario Activity Progress */}
          {(() => {
            const isA = activePartnerId === 'partner-a';
            const isB = activePartnerId === 'partner-b';
            const stopActive =
              activeOrder && ['STOP_ACTIVATED', 'DESTINATION_ARRIVED', 'DELIVERY_COMPLETED'].includes(activeOrder.status);
            const hasMemory = (inspectData?.voiceContributions?.length ?? 0) > 0;
            const steps = isA
              ? [
                  { label: '1. Activate Stop', done: Boolean(stopActive) },
                  { label: '2. Advance Route', done: progressM >= 60 || hasMemory },
                  { label: '3. Park Safely', done: safetyState === 'SAFELY_PARKED' || hasMemory },
                  { label: '4. Contribute Note', done: hasMemory },
                ]
              : isB
                ? [
                    { label: '1. Address Matched', done: Boolean(addressEvidence) },
                    { label: '2. Activate Stop', done: Boolean(stopActive) },
                    {
                      label: '3. Hindi Reuse',
                      done:
                        spokenHistory.some((s) => s.language === 'hi' && s.source !== 'BASELINE_ROUTING') ||
                        progressM >= 150,
                    },
                  ]
                : [
                    { label: '1. Activate Stop', done: Boolean(stopActive) },
                    {
                      label: '2. Landmark Shared',
                      done:
                        spokenHistory.some((s) => s.source !== 'BASELINE_ROUTING') || progressM >= 150,
                    },
                    {
                      label: '3. Wrong Turn Excluded',
                      done: inspectData?.retrievalAudit?.routeAudit?.some((r) => r.status === 'EXCLUDED') ?? false,
                    },
                  ];
            return (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                {steps.map((st, idx) => (
                  <span key={st.label} className="inline-flex items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold transition-colors ${
                        st.done
                          ? 'bg-teal-50 text-dv-teal ring-1 ring-teal-200'
                          : 'bg-slate-100 text-dv-text-secondary'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          st.done ? 'bg-dv-teal' : 'bg-slate-400'
                        }`}
                      />
                      {st.label}
                    </span>
                    {idx < steps.length - 1 && (
                      <span className={`h-[2px] w-3 rounded-full ${st.done ? 'bg-dv-teal/60' : 'bg-slate-200'}`} />
                    )}
                  </span>
                ))}
              </div>
            );
          })()}
        </div>

        {/* Essential GPS Playback Controls */}
        <div>
          <button
            type="button"
            onClick={() => setSimOpen(!simOpen)}
            className="flex w-full items-center justify-between px-4 py-3 text-left"
          >
            <div className="flex items-center gap-2 text-sm font-bold text-dv-text">
              <Navigation className="h-4 w-4 text-dv-primary" />
              GPS Controls
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-dv-text-secondary">
                {totalLengthM > 0 ? `${Math.round(progressM)} / ${Math.round(totalLengthM)} m` : 'Awaiting route'}
              </span>
            </div>
            {simOpen ? <ChevronUp className="h-4 w-4 text-slate-400" /> : <ChevronDown className="h-4 w-4 text-slate-400" />}
          </button>

          {simOpen && (
            <div className="px-4 pb-4 space-y-3">
              {/* Scrubber */}
              <input
                type="range"
                min={0}
                max={Math.max(10, Math.round(totalLengthM))}
                value={Math.round(progressM)}
              disabled={!activeOrder?.route}
              onChange={(e) => onScrubProgress(Number(e.target.value))}
              className="w-full"
            />

            {/* Primary transport */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!activeOrder?.route}
                onClick={onTogglePlayPause}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-dv-primary px-4 py-2 text-sm font-bold text-white hover:bg-dv-primary-hover disabled:opacity-50 transition-colors"
              >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                {isPlaying ? 'Pause' : progressM > 0 ? 'Resume' : 'Play'}
              </button>

              <div className="flex items-center gap-1 rounded-lg border border-dv-border bg-slate-50 p-0.5">
                <button
                  type="button"
                  disabled={!activeOrder?.route}
                  onClick={() => onStepProgress(-25)}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-dv-text hover:bg-white disabled:opacity-50 transition-colors"
                >
                  <StepBack className="h-3.5 w-3.5" /> −25m
                </button>
                <button
                  type="button"
                  disabled={!activeOrder?.route}
                  onClick={() => onStepProgress(25)}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-dv-text hover:bg-white disabled:opacity-50 transition-colors"
                >
                  +25m <StepForward className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Speed selector */}
              <div className="flex items-center gap-1 rounded-lg border border-dv-border bg-slate-50 p-0.5 text-xs">
                {([0.5, 1, 2, 4] as SimulatorSpeed[]).map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => onChangeSpeed(spd)}
                    className={`min-h-[32px] rounded-md px-2 py-1 font-mono font-semibold transition-colors ${speed === spd
                      ? 'bg-dv-primary text-white'
                      : 'text-dv-text-secondary hover:bg-white'
                      }`}
                  >
                    {spd}×
                  </button>
                ))}
              </div>
            </div>

            {/* Safety state */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-dv-text-secondary">Safety:</span>
              {(['MOVING', 'STOPPED_IN_TRAFFIC', 'SAFELY_PARKED'] as const).map((st) => {
                const labels: Record<string, string> = {
                  MOVING: 'Moving',
                  STOPPED_IN_TRAFFIC: 'In Traffic',
                  SAFELY_PARKED: 'Parked',
                };
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => void onSetSafetyState(st)}
                    className={`min-h-[32px] rounded-lg px-3 py-1 font-semibold transition-colors ${safetyState === st
                      ? st === 'SAFELY_PARKED'
                        ? 'bg-emerald-600 text-white'
                        : st === 'STOPPED_IN_TRAFFIC'
                          ? 'bg-amber-500 text-white'
                          : 'bg-rose-500 text-white'
                      : 'bg-slate-100 text-dv-text-secondary hover:bg-slate-200'
                      }`}
                  >
                    {labels[st]}
                  </button>
                );
              })}
            </div>

            {/* Advanced controls (collapsible) */}
            <button
              type="button"
              onClick={() => setAdvancedOpen(!advancedOpen)}
              className="flex items-center gap-1 text-xs font-medium text-dv-text-secondary hover:text-dv-text transition-colors"
            >
              {advancedOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              Advanced Simulation
            </button>

            {advancedOpen && (
              <div className="space-y-2 rounded-lg bg-slate-50 p-3 border border-dv-border">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-dv-text-secondary">GPS Accuracy:</span>
                  {[
                    { label: 'Clean (±6m)', acc: 6, jitter: false },
                    { label: 'Wobble (±14m)', acc: 14, jitter: true },
                    { label: 'Poor (±42m)', acc: 42, jitter: false },
                  ].map((mode) => (
                    <button
                      key={mode.label}
                      type="button"
                      onClick={() => onSetAccuracyMode(mode.acc, mode.jitter)}
                      className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${accuracyM === mode.acc && jitterEnabled === mode.jitter
                        ? 'bg-slate-800 text-white'
                        : 'bg-white text-dv-text-secondary border border-dv-border hover:bg-slate-100'
                        }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={!activeOrder?.route}
                    onClick={onTriggerLargeJump}
                    className="inline-flex items-center gap-1 rounded-lg border border-dv-border bg-white px-2.5 py-1.5 font-medium text-dv-text hover:bg-slate-50 disabled:opacity-50 transition-colors"
                  >
                    <FastForward className="h-3.5 w-3.5 text-amber-600" /> Jump +110m
                  </button>
                  <button
                    type="button"
                    disabled={!activeOrder?.route}
                    onClick={onToggleOffRoute}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-semibold transition-colors ${offRouteEnabled
                      ? 'border-rose-500 bg-rose-500 text-white'
                      : 'border-dv-border bg-white text-dv-text hover:bg-slate-50'
                      } disabled:opacity-50`}
                  >
                    Off-Route (~70m)
                  </button>
                  <button
                    type="button"
                    onClick={onToggleOfflineMap}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-semibold transition-colors ${forceOfflineGeoJson
                      ? 'border-amber-500 bg-amber-100 text-amber-900'
                      : 'border-dv-border bg-white text-dv-text hover:bg-slate-50'
                      }`}
                  >
                    <WifiOff className="h-3.5 w-3.5" /> Offline Map
                  </button>
                </div>

                {/* Nav tick telemetry */}
                {lastTick && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-dv-text-secondary font-mono">
                    <span>nav: {lastTick.navState}</span>
                    <span>dist: {lastTick.distanceToRouteM.toFixed(1)}m / tol {lastTick.jitterToleranceM}m</span>
                    <span>epoch: {lastTick.contextEpoch}</span>
                    {lastTick.suppressedStaleCueKeys.length > 0 && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-900">
                        stale: {lastTick.suppressedStaleCueKeys.length}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
            </div>
          )}
        </div>
      </div>

      {/* ═══ Evidence & Shared Knowledge Panel ═══ */}
      <div className="overflow-hidden rounded-2xl border border-dv-border bg-dv-surface">
        <div className="flex flex-wrap gap-1 border-b border-dv-border p-2">
          {([
            ['inspector', 'Shared Knowledge', Database],
            ['address', 'Address Match', FileSearch],
            ['nlu', 'Voice Activity', MessageSquare],
            ['history', `Spoken Log (${spokenHistory.length})`, Activity],
          ] as const).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${activeTab === id
                ? 'bg-dv-primary text-white'
                : 'text-dv-text-secondary hover:bg-slate-100'
                }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        <div className="p-4">
          {/* Tab 1: Address */}
          {activeTab === 'address' && (
            <div className="space-y-3">
              {addressEvidence ? (() => {
                const parsed = (addressEvidence.parsed ?? {}) as { rawText?: string; rawUnitText?: string | null };
                const candidates = (addressEvidence.candidates ?? []) as Array<{
                  displayText?: string;
                  minDistM?: number | null;
                  trgmSim?: number;
                  houseMatch?: boolean;
                  totalScore?: number;
                }>;
                const topCandidate = candidates[0] ?? null;
                const factors = (addressEvidence.matchedFactors ?? {}) as {
                  trgmSim?: number;
                  minDistM?: number | null;
                  houseMatch?: boolean;
                  postalMatch?: boolean;
                };
                const band = String(addressEvidence.band ?? 'UNKNOWN');
                const bandLabel =
                  band === 'AUTO_MATCH'
                    ? 'Auto-Matched'
                    : band === 'NEEDS_CONFIRMATION'
                      ? 'Needs Confirmation'
                      : 'New Address';
                const reasonLabel = (r: string) => {
                  const map: Record<string, string> = {
                    EXACT_CANONICAL_UNPINNED_MATCH: 'Exact canonical address match',
                    SPATIAL_AND_STRUCTURAL_AUTO_MATCH: 'Spatial & structural match verified',
                    REJECTED_2_STRUCTURAL_CONFLICTS: '2 mismatched house/unit candidates filtered',
                    REJECTED_1_STRUCTURAL_CONFLICT: '1 mismatched candidate filtered',
                    BELOW_AUTO_MATCH_CONFIDENCE: 'Below auto-match threshold (requires confirmation)',
                  };
                  if (map[r]) return map[r];
                  return r.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
                };
                const reasons = (addressEvidence.reasons ?? []) as string[];

                return (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-semibold text-dv-text">
                        <MapPin className="h-4 w-4 text-dv-primary" />
                        Address Match ({activeOrder?.externalOrderId ?? 'Stop'})
                      </div>
                      <div className="flex items-center gap-1.5 text-xs">
                        <span
                          className={`rounded-full px-2.5 py-0.5 font-bold ${band === 'AUTO_MATCH'
                            ? 'bg-emerald-50 text-emerald-800'
                            : band === 'NEEDS_CONFIRMATION'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-slate-100 text-dv-text-secondary'
                            }`}
                        >
                          {bandLabel}
                        </span>
                        <span className="text-dv-text-secondary">
                          Score {Number(addressEvidence.score ?? 0).toFixed(3)}
                        </span>
                      </div>
                    </div>

                    <div className="space-y-2 text-xs">
                      {parsed.rawText && (
                        <div className="rounded-lg bg-slate-50 p-2.5 border border-dv-border">
                          <div className="text-[11px] font-semibold text-dv-text-secondary">Original Address</div>
                          <div className="mt-0.5 text-dv-text font-medium">
                            {parsed.rawText}
                            {parsed.rawUnitText ? ` · ${parsed.rawUnitText}` : ''}
                          </div>
                        </div>
                      )}
                      {topCandidate?.displayText && (
                        <div className="rounded-lg bg-blue-50/70 p-2.5 border border-blue-100">
                          <div className="text-[11px] font-semibold text-dv-primary">Matched Physical Building</div>
                          <div className="mt-0.5 text-dv-text font-medium">{topCandidate.displayText}</div>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <div className="rounded-lg bg-slate-50 p-2 border border-dv-border">
                          <div className="text-[10px] text-dv-text-secondary">Text Similarity</div>
                          <div className="font-mono font-semibold text-dv-text">
                            {((factors.trgmSim ?? topCandidate?.trgmSim ?? 0) * 100).toFixed(0)}%
                          </div>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-2 border border-dv-border">
                          <div className="text-[10px] text-dv-text-secondary">Pin Distance</div>
                          <div className="font-mono font-semibold text-dv-text">
                            {factors.minDistM != null ? `${Number(factors.minDistM).toFixed(1)} m` : '—'}
                          </div>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-2 border border-dv-border">
                          <div className="text-[10px] text-dv-text-secondary">House Match</div>
                          <div className="font-semibold text-dv-text">
                            {factors.houseMatch ? 'Yes' : 'No'}
                          </div>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-2 border border-dv-border">
                          <div className="text-[10px] text-dv-text-secondary">Shared Memory</div>
                          <div className="font-semibold text-dv-text">
                            {addressEvidence.memoryExposureBlocked ? 'Blocked' : 'Allowed'}
                          </div>
                        </div>
                      </div>

                      {reasons.length > 0 && (
                        <div className="text-[11px] text-dv-text-secondary">
                          {reasons.map(reasonLabel).join(' · ')}
                        </div>
                      )}
                    </div>

                    <details className="text-xs">
                      <summary className="cursor-pointer font-medium text-dv-text-secondary hover:text-dv-text">
                        Raw JSON response
                      </summary>
                      <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-slate-50 p-3 text-[11px] text-dv-text-secondary border border-dv-border">
                        {JSON.stringify(addressEvidence, null, 2)}
                      </pre>
                    </details>
                  </>
                );
              })() : (
                <div className="text-sm text-dv-text-secondary">
                  Select an order to inspect address resolution.
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Voice & NLU */}
          {activeTab === 'nlu' && (
            <div className="space-y-3">
              {voiceTrace ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-dv-text">Last Voice Interpretation</span>
                    <div className="flex flex-wrap gap-1.5">
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-dv-text-secondary">
                        {voiceTrace.sourceType === 'WISPR_FLOW_DICTATION' ? 'Wispr Flow' : 'Browser Mic'}
                      </span>
                      {voiceTrace.nluProvider && (
                        <span className="rounded-full bg-blue-50 px-2 py-0.5 text-dv-primary">{voiceTrace.nluProvider}</span>
                      )}
                      <span
                        className={`rounded-full px-2 py-0.5 font-semibold ${voiceTrace.status === 'NEEDS_CLARIFICATION'
                          ? 'bg-amber-50 text-amber-800'
                          : 'bg-emerald-50 text-emerald-800'
                          }`}
                      >
                        {voiceTrace.status === 'NEEDS_CLARIFICATION' ? 'Needs Clarification' : 'Saved'}
                      </span>
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 p-3 text-sm font-medium text-dv-text border border-dv-border">
                    &ldquo;{voiceTrace.rawTranscript}&rdquo;
                  </div>
                  {voiceTrace.driftCheck && (
                    <div className="text-xs font-mono text-dv-text-secondary">
                      Drift: {voiceTrace.driftCheck.driftM}m / allowed {voiceTrace.driftCheck.allowedDriftM}m
                    </div>
                  )}
                  <details className="text-xs">
                    <summary className="cursor-pointer font-medium text-dv-text-secondary hover:text-dv-text">
                      Interpretation details
                    </summary>
                    <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-slate-50 p-3 text-[11px] text-dv-text-secondary border border-dv-border">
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
                  </details>
                </>
              ) : (
                <div className="text-sm text-dv-text-secondary">
                  No voice submission yet. Park safely and tap Contribute in Rider Mode.
                </div>
              )}
            </div>
          )}

          {/* Tab 3: Instruction History */}
          {activeTab === 'history' && (
            <div className="max-h-72 space-y-1.5 overflow-auto">
              {spokenHistory.length === 0 ? (
                <div className="text-sm text-dv-text-secondary">
                  No cues dispatched yet. Activate a delivery and play the simulation.
                </div>
              ) : (
                spokenHistory.map((item) => (
                  <div key={item.id} className="rounded-lg border border-dv-border bg-slate-50 p-2.5 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${item.source === 'FUSED' ? 'bg-emerald-100 text-emerald-800'
                          : item.source === 'RIDER_MEMORY' ? 'bg-teal-100 text-teal-800'
                            : 'bg-blue-100 text-blue-800'
                          }`}>
                          {item.source === 'FUSED' ? 'Fused' : item.source === 'RIDER_MEMORY' ? 'Shared' : 'Route'}
                        </span>
                        <span className="text-dv-text-secondary">{item.language.toUpperCase()}</span>
                        <span className="text-dv-text-secondary">{item.ttsProvider}</span>
                      </div>
                      <span className="font-mono text-dv-text-secondary">
                        @{Math.round(item.progressM)}m · {item.outcome === 'SPOKEN' ? '✓' : item.outcome}
                      </span>
                    </div>
                    <p className="font-medium text-dv-text">{item.spokenText}</p>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Tab 4: Shared Memory */}
          {activeTab === 'inspector' && (
            <SharedMemoryInspector
              data={inspectData}
              activePartnerId={activePartnerId}
              recentPersistedIds={recentPersistedIds}
              onValidateMemory={onValidateMemory}
            />
          )}
        </div>

        {/* Technical Capabilities & Runtime Metadata — collapsed by default */}
        <details className="border-t border-dv-border px-4 py-2.5 text-xs">
          <summary className="cursor-pointer font-medium text-dv-text-secondary hover:text-dv-text">
            System &amp; technical status
          </summary>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-dv-text-secondary">
              {capabilities.operationalModeLabel}
            </span>
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-800 border border-emerald-200">
              NLU: {capabilities.nlu.geminiConfigured ? 'Gemini + Fallback' : 'Deterministic'}
            </span>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-dv-text-secondary">
              TTS: {capabilities.speechOutput.neuralTtsConfigured ? capabilities.speechOutput.neuralTtsProvider : 'Browser + eSpeak'}
            </span>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-dv-text-secondary">
              Map: {mapEngineStatus}
            </span>
          </div>
        </details>
      </div>
    </div>
  );
}
