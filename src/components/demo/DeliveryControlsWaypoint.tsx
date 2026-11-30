'use client';

import { memo, useState } from 'react';
import {
  ChevronDown,
  FastForward,
  Sliders,
  Trash2,
  WifiOff,
} from 'lucide-react';
import type { SystemCapabilities } from '@/lib/config/capabilities';
import type { OrderRecord } from '@/lib/delivery/lifecycle';
import type { OrchestrationTickResult } from '@/lib/voice/orchestrator/decision-engine';

export interface DeliveryControlsWaypointProps {
  capabilities: SystemCapabilities;
  mapEngineStatus: 'online-tiles' | 'offline-geojson' | 'webgl-unavailable';
  activeOrder: OrderRecord | null;
  accuracyM: number;
  jitterEnabled: boolean;
  offRouteEnabled: boolean;
  forceOfflineGeoJson: boolean;
  lastTick: OrchestrationTickResult | null;
  resetLoading: boolean;
  replayLoading: 'restart' | 'approach' | null;
  resetMessage: string | null;
  highlighted?: boolean;
  onSetAccuracyMode: (accuracyM: number, jitter: boolean) => void;
  onTriggerLargeJump: () => void;
  onToggleOffRoute: () => void;
  onToggleOfflineMap: () => void;
  onDemoReset: () => Promise<void>;
}

/**
 * Progressively disclosed advanced technical diagnostics & destructive demo reset panel.
 * Primary simulation, scenario, safety, and replay controls live directly inside RiderModeCockpit.
 */
export const DeliveryControlsWaypoint = memo(function DeliveryControlsWaypoint({
  capabilities,
  mapEngineStatus,
  activeOrder,
  accuracyM,
  jitterEnabled,
  offRouteEnabled,
  forceOfflineGeoJson,
  lastTick,
  resetLoading,
  replayLoading,
  resetMessage,
  highlighted = false,
  onSetAccuracyMode,
  onTriggerLargeJump,
  onToggleOffRoute,
  onToggleOfflineMap,
  onDemoReset,
}: DeliveryControlsWaypointProps) {
  const [confirmDestructiveReset, setConfirmDestructiveReset] = useState(false);
  const canMoveGps =
    activeOrder?.status === 'STOP_ACTIVATED' || activeOrder?.status === 'DESTINATION_ARRIVED';
  const demoBusy = resetLoading || replayLoading !== null;

  return (
    <div
      id="controls-waypoint"
      className={`dv-nav-card rounded-3xl border p-4 transition-all duration-300 sm:p-5 ${
        highlighted
          ? 'border-dv-primary ring-2 ring-blue-200/80'
          : 'border-slate-200/90'
      }`}
    >
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span
              data-route-anchor="true"
              aria-hidden="true"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-blue-200 bg-blue-50 text-dv-primary shadow-xs"
            >
              <Sliders className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-dv-text">
                Advanced Diagnostics &amp; Full Database Reset
              </h2>
              <p className="text-xs text-dv-text-secondary">
                GPS fault injection, telemetry readout, offline vector toggle, and destructive baseline reset
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {resetMessage && (
              <span className="rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-medium text-dv-teal">
                {resetMessage}
              </span>
            )}
            <span className="inline-flex items-center gap-1 rounded-xl border border-slate-200/90 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-dv-text-secondary group-hover:text-dv-text">
              Diagnostics
              <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
            </span>
          </div>
        </summary>

        <div className="mt-4 space-y-4 border-t border-slate-200/80 pt-4 text-xs">
          {/* Technical Signal & Route Condition Injections */}
          <div className="flex flex-wrap items-center gap-2">
            {[
              { label: '±6m Clean', acc: 6, jit: false },
              { label: '±14m Jitter', acc: 14, jit: true },
              { label: '±42m Weak', acc: 42, jit: false },
            ].map((opt) => {
              const selected = accuracyM === opt.acc && jitterEnabled === opt.jit;
              return (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => onSetAccuracyMode(opt.acc, opt.jit)}
                  className={`h-8 rounded-lg px-3 font-semibold transition ${
                    selected
                      ? 'dv-tactile-cap-teal'
                      : 'border border-slate-200 bg-white text-dv-text-secondary hover:text-dv-text'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}

            <button
              type="button"
              onClick={onTriggerLargeJump}
              disabled={!canMoveGps}
              className="dv-tactile-cap inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-3 font-semibold text-dv-text disabled:opacity-45"
            >
              <FastForward className="h-3.5 w-3.5 text-amber-600" />
              +110m Jump
            </button>

            <button
              type="button"
              onClick={onToggleOffRoute}
              disabled={!canMoveGps}
              className={`h-8 rounded-lg px-3 font-semibold transition ${
                offRouteEnabled
                  ? 'bg-amber-600 text-white'
                  : 'border border-slate-200 bg-white text-dv-text hover:bg-slate-50 disabled:opacity-45'
              }`}
            >
              {offRouteEnabled ? 'Off-Route: ON' : 'Simulate Off-Route'}
            </button>

            <button
              type="button"
              onClick={onToggleOfflineMap}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 font-semibold transition ${
                forceOfflineGeoJson
                  ? 'dv-tactile-cap-blue'
                  : 'border border-slate-200 bg-white text-dv-text hover:bg-slate-50'
              }`}
            >
              <WifiOff className="h-3.5 w-3.5" />
              {forceOfflineGeoJson ? 'Offline Map: ON' : 'Offline Vector Map'}
            </button>
          </div>

          {/* Live Engine Telemetry & Explicit Destructive Reset */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-dv-text-secondary">
              <span>State: {lastTick?.navState ?? 'IDLE'}</span>
              {lastTick && (
                <span>
                  Cross-Track: {lastTick.distanceToRouteM.toFixed(1)}m / tol {lastTick.jitterToleranceM}m
                </span>
              )}
              <span>Map: {mapEngineStatus}</span>
              <span>NLU: {capabilities.nlu.geminiConfigured ? 'Gemini+Fallback' : 'Deterministic'}</span>
              <span>
                TTS:{' '}
                {capabilities.speechOutput.neuralTtsConfigured
                  ? capabilities.speechOutput.neuralTtsProvider
                  : 'Browser/eSpeak'}
              </span>
            </div>

            {!confirmDestructiveReset ? (
              <button
                type="button"
                onClick={() => setConfirmDestructiveReset(true)}
                disabled={demoBusy}
                title="Erase all contributed landmarks & observations and restore clean database baseline"
                className="dv-tactile-cap inline-flex h-8 items-center gap-1.5 rounded-xl border border-rose-200/90 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
              >
                <Trash2 className={`h-3.5 w-3.5 ${resetLoading ? 'animate-spin' : ''}`} />
                {resetLoading ? 'Resetting All…' : 'Reset All Demo Data'}
              </button>
            ) : (
              <div className="inline-flex flex-wrap items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-2.5 py-1 text-xs">
                <span className="font-semibold text-rose-900">Erase shared memories &amp; reset?</span>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDestructiveReset(false);
                    void onDemoReset();
                  }}
                  disabled={demoBusy}
                  className="rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  Confirm Reset All
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDestructiveReset(false)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-dv-text-secondary hover:text-dv-text"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>
      </details>
    </div>
  );
});
