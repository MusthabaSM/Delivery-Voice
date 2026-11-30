'use client';

import { memo, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  History,
  MapPin,
  Network,
  Radio,
} from 'lucide-react';
import type { OrderRecord } from '@/lib/delivery/lifecycle';
import type { SpokenLogEntry } from '@/lib/voice/audio-controller';
import type { VoiceTraceData } from '@/components/demo/DemoControlCentre';
import type { RecentPersistedKnowledge } from '@/components/rider/RiderModeCockpit';
import {
  SharedMemoryInspector,
  type MemoryInspectData,
} from '@/components/inspector/SharedMemoryInspector';

type LandmarksTab = 'memory' | 'address' | 'nlu' | 'history';

export interface SharedLandmarksWaypointProps {
  activePartnerId: string;
  activeOrder: OrderRecord | null;
  inspectData: MemoryInspectData | null;
  addressEvidence: Record<string, unknown> | null;
  voiceTrace: VoiceTraceData | null;
  spokenHistory: SpokenLogEntry[];
  recentPersistedKnowledge: RecentPersistedKnowledge | null;
  highlighted?: boolean;
  onSelectScenario?: (scenario: 'A' | 'B' | 'C') => Promise<void>;
  onValidateMemory: (
    targetType: 'LANDMARK' | 'ROUTE_INSTRUCTION' | 'DESTINATION_OBSERVATION',
    targetId: string,
    verdict: 'CONFIRM' | 'CONFLICT'
  ) => Promise<void>;
}

const PARTNER_LABELS: Record<string, string> = {
  'partner-a': 'Rider A · Teach',
  'partner-b': 'Rider B · Reuse (HI)',
  'partner-c': 'Rider C · Selective',
};

export const SharedLandmarksWaypoint = memo(function SharedLandmarksWaypoint({
  activePartnerId,
  activeOrder,
  inspectData,
  addressEvidence,
  voiceTrace,
  spokenHistory,
  recentPersistedKnowledge,
  highlighted = false,
  onValidateMemory,
}: SharedLandmarksWaypointProps) {
  const [tab, setTab] = useState<LandmarksTab>('memory');

  const landmarkCount = inspectData?.landmarks.length ?? 0;
  const routeCueCount = inspectData?.routeInstructions.length ?? 0;
  const entranceCount = inspectData?.destinationObservations.length ?? 0;

  return (
    <div
      id="landmarks-waypoint"
      className={`dv-nav-card rounded-3xl border p-5 transition-all duration-300 sm:p-6 ${
        highlighted
          ? 'border-dv-teal ring-2 ring-teal-200/80'
          : 'border-slate-200/90'
      }`}
    >
      {/* Waypoint Header: Pin + Counts + Active Context Pill */}
      <div className="flex flex-col gap-4 border-b border-slate-200/80 pb-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-3">
          <span
            data-route-anchor="true"
            aria-hidden="true"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-teal-300 bg-teal-50 text-dv-teal shadow-xs"
          >
            <Network className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-bold text-dv-text">Shared Geographical Memory</h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-dv-text-secondary">
              <span className="font-mono font-semibold text-dv-teal">{landmarkCount} landmarks</span>
              <span>·</span>
              <span className="font-mono font-semibold text-dv-primary">{routeCueCount} cues</span>
              <span>·</span>
              <span className="font-mono font-semibold text-dv-text">{entranceCount} entrances</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-slate-50 px-3 py-1.5 font-semibold text-dv-text">
            {PARTNER_LABELS[activePartnerId] ?? activePartnerId}
            {activeOrder ? ` · ${activeOrder.externalOrderId}` : ''}
          </span>
          <a
            href="#map-waypoint"
            className="inline-flex items-center rounded-xl border border-blue-200/80 bg-blue-50/70 px-3 py-1.5 font-semibold text-dv-primary hover:bg-blue-100/70"
          >
            Navigation Cockpit ↑
          </a>
        </div>
      </div>

      {/* Arrival Banner for Persisted Voice Knowledge */}
      {recentPersistedKnowledge && (
        <div className="dv-knowledge-arrive mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50/80 px-3.5 py-2.5 text-xs text-teal-950">
          <span className="inline-flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-dv-teal" />
            Saved to shared memory: {recentPersistedKnowledge.summary}
          </span>
          <a href="#map-waypoint" className="font-bold text-dv-primary hover:underline">
            View pin on map ↑
          </a>
        </div>
      )}

      {/* Compact Audit View Selector */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap gap-1 rounded-xl border border-slate-200/80 bg-slate-50 p-1">
          {(
            [
              ['memory', 'Shared Landmarks', Brain],
              ['address', 'Address Match', MapPin],
              ['nlu', 'Voice Trace', Radio],
              ['history', `Spoken Log (${spokenHistory.length})`, History],
            ] as const
          ).map(([id, label, Icon]) => {
            const selected = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                  selected
                    ? 'bg-white text-dv-primary shadow-xs ring-1 ring-slate-200/80'
                    : 'text-dv-text-secondary hover:text-dv-text'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            );
          })}
        </div>

        {activeOrder && (
          <span className="font-mono text-[11px] font-medium text-dv-text-secondary">
            {activeOrder.externalOrderId}
          </span>
        )}
      </div>

      <div className="mt-4">
        {tab === 'memory' && (
          <SharedMemoryInspector
            data={inspectData}
            activePartnerId={activePartnerId}
            recentPersistedIds={recentPersistedKnowledge}
            onValidateMemory={onValidateMemory}
          />
        )}

        {tab === 'address' && (
          <div className="rounded-2xl border border-slate-200 bg-slate-50/75 p-4 text-xs">
            {addressEvidence ? (() => {
              const parsed = (addressEvidence.parsed ?? {}) as { rawText?: string; rawUnitText?: string | null };
              const candidates = (addressEvidence.candidates ?? []) as Array<{
                displayText?: string;
                minDistM?: number | null;
                trgmSim?: number;
              }>;
              const top = candidates[0] ?? null;
              const factors = (addressEvidence.matchedFactors ?? {}) as {
                trgmSim?: number;
                minDistM?: number | null;
                houseMatch?: boolean;
              };
              const band = String(addressEvidence.band ?? 'UNKNOWN');
              return (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-dv-text">
                      {parsed.rawText ?? 'Address Resolution'}
                      {parsed.rawUnitText ? ` · ${parsed.rawUnitText}` : ''}
                    </span>
                    <span className="rounded-full bg-white px-2.5 py-0.5 font-mono font-semibold text-dv-primary border border-blue-200">
                      {band} · {Number(addressEvidence.score ?? 0).toFixed(3)}
                    </span>
                  </div>
                  {top?.displayText && (
                    <div className="rounded-xl bg-blue-50/80 px-3 py-2 text-dv-text border border-blue-100">
                      Building Match: <strong>{top.displayText}</strong>
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-2 font-mono">
                    <div className="rounded-xl bg-white p-2.5 border border-slate-200">
                      Similarity: {((factors.trgmSim ?? top?.trgmSim ?? 0) * 100).toFixed(0)}%
                    </div>
                    <div className="rounded-xl bg-white p-2.5 border border-slate-200">
                      Pin Offset: {factors.minDistM != null ? `${Number(factors.minDistM).toFixed(1)}m` : '—'}
                    </div>
                    <div className="rounded-xl bg-white p-2.5 border border-slate-200">
                      Memory: {addressEvidence.memoryExposureBlocked ? 'Blocked' : 'Allowed'}
                    </div>
                  </div>
                  <details>
                    <summary className="cursor-pointer font-semibold text-dv-primary">Raw JSON</summary>
                    <pre className="mt-2 max-h-48 overflow-auto rounded-xl bg-white p-3 text-[11px] border border-slate-200">
                      {JSON.stringify(addressEvidence, null, 2)}
                    </pre>
                  </details>
                </div>
              );
            })() : (
              <span className="text-dv-text-secondary">Select an active delivery to view resolution evidence.</span>
            )}
          </div>
        )}

        {tab === 'nlu' && (
          <div className="rounded-2xl border border-slate-200 bg-slate-50/75 p-4 text-xs">
            {voiceTrace ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-dv-text">“{voiceTrace.rawTranscript}”</span>
                  <span className="rounded-full bg-teal-50 px-2.5 py-0.5 font-semibold text-dv-teal border border-teal-200">
                    {voiceTrace.nluProvider ?? voiceTrace.sourceType}
                  </span>
                </div>
                <pre className="max-h-52 overflow-auto rounded-xl bg-white p-3 text-[11px] border border-slate-200">
                  {JSON.stringify(
                    {
                      status: voiceTrace.status,
                      observations: voiceTrace.observations,
                      persistedIds: voiceTrace.persistedIds,
                      confirmationText: voiceTrace.confirmationText,
                    },
                    null,
                    2
                  )}
                </pre>
              </div>
            ) : (
              <span className="text-dv-text-secondary">No voice observation processed yet in this session.</span>
            )}
          </div>
        )}

        {tab === 'history' && (
          <div className="grid max-h-64 gap-2 overflow-auto sm:grid-cols-2">
            {spokenHistory.length === 0 ? (
              <div className="col-span-full rounded-2xl border border-slate-200 bg-slate-50/75 p-4 text-xs text-dv-text-secondary">
                No guidance spoken yet. Start a delivery and begin GPS playback.
              </div>
            ) : (
              spokenHistory.map((item) => (
                <div key={item.id} className="rounded-2xl border border-slate-200 bg-slate-50/90 p-3 text-xs">
                  <div className="flex items-center justify-between text-[10px] font-semibold text-dv-text-secondary">
                    <span className="text-dv-teal">{item.source} · {item.language.toUpperCase()}</span>
                    <span className="font-mono">@{Math.round(item.progressM)}m</span>
                  </div>
                  <p className="mt-1 font-medium text-dv-text">{item.spokenText}</p>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
});
