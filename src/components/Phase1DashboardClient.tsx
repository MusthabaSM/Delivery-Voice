'use client';

import { useState } from 'react';
import { Database, RefreshCw, ShieldCheck, Globe } from 'lucide-react';
import type { SystemCapabilities } from '@/lib/config/capabilities';
import { VoiceFeasibilityPanel } from '@/components/VoiceFeasibilityPanel';
import { Phase2DiagnosticPanel } from '@/components/Phase2DiagnosticPanel';
import { Phase3VoicePipelinePanel } from '@/components/Phase3VoicePipelinePanel';

export interface HealthData {
  status: string;
  database: {
    connected: boolean;
    databaseName?: string | null;
    postgresVersion?: string | null;
    extensions?: Record<string, string>;
    appliedMigrations?: number;
    appMetadata?: Record<string, string>;
    counts?: {
      road_nodes: number;
      road_segments: number;
      delivery_partners: number;
      physical_addresses: number;
      delivery_orders: number;
      landmarks: number;
      route_instructions: number;
      destination_observations: number;
    };
    error?: string;
  };
  espeakNg: { available: boolean; version: string | null };
  capabilities: SystemCapabilities;
  checkedAt: string;
}

export function Phase1DashboardClient({ initialHealth }: { initialHealth: HealthData }) {
  const [health, setHealth] = useState<HealthData>(initialHealth);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  async function refreshHealth() {
    const res = await fetch('/api/health', { cache: 'no-store' });
    const data = (await res.json()) as HealthData;
    setHealth(data);
  }

  async function handleDemoReset() {
    setResetLoading(true);
    setResetMessage(null);
    try {
      const res = await fetch('/api/demo/reset', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setResetMessage(`Blocked (${res.status}): ${data.error}`);
      } else {
        setResetMessage(`Demo database reset at ${data.resetAt}.`);
        await refreshHealth();
      }
    } catch (err) {
      setResetMessage(err instanceof Error ? err.message : 'Reset request failed');
    } finally {
      setResetLoading(false);
    }
  }

  const caps = health.capabilities;
  const counts = health.database.counts;

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      {/* Header & Mode Banner */}
      <header className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
              Team Next Gen · Scaler × Wispr Flow Hackathon · Phase 1 Foundation
            </p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">
              DeliveryVoice — Shared Geographical Memory Layer
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Platform-independent, multilingual, voice-first route &amp; entrance memory alongside conventional navigation.
            </p>
          </div>
          <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-right">
            <div className="text-xs font-medium text-indigo-700">Active Configuration</div>
            <div className="text-sm font-bold text-indigo-950">{caps.operationalModeLabel}</div>
          </div>
        </div>

        {/* Independent Capability Badges */}
        <div className="mt-4 flex flex-wrap gap-2 text-xs">
          <span className="rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-800">
            DB: {caps.database.mode} {caps.database.tlsVerified ? '(Verified TLS)' : '(Internal Bridge)'}
          </span>
          <span className="rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-800">
            NLU: {caps.nlu.provider} ({caps.nlu.mode}) · Zod validated
          </span>
          <span className="rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-800">
            Phrasing: {caps.phrasing.provider}
          </span>
          <span className="rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-800">
            Wispr Flow: OS Dictation Supported (Verify Below)
          </span>
          <span
            className={`rounded-md px-2.5 py-1 font-medium ${
              health.espeakNg.available
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-rose-100 text-rose-800'
            }`}
          >
            eSpeak NG: {health.espeakNg.available ? 'Ready' : 'Missing'}
          </span>
          <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-800">
            <Globe className="h-3.5 w-3.5" /> Map: {caps.mapTiles.mode} ({caps.mapTiles.attribution})
          </span>
        </div>
      </header>

      {/* Live Database & Indiranagar Baseline Verification */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <Database className="h-5 w-5 text-indigo-600" />
            <h2 className="text-lg font-semibold text-slate-900">
              PostgreSQL + PostGIS &amp; Indiranagar Baseline Verification
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={refreshHealth}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh Health
            </button>
            <button
              type="button"
              disabled={resetLoading}
              onClick={handleDemoReset}
              className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {resetLoading ? 'Resetting...' : 'Reset Demo Data'}
            </button>
          </div>
        </div>

        {resetMessage && (
          <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800">
            {resetMessage}
          </div>
        )}

        {health.database.connected ? (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div className="rounded-lg bg-slate-50 p-3.5 text-xs text-slate-700 space-y-1">
              <div>Status: <strong className="text-emerald-700">{health.status.toUpperCase()}</strong> ({health.database.databaseName})</div>
              <div>PostGIS: <strong>{health.database.extensions?.postgis ?? 'missing'}</strong> · pg_trgm: <strong>{health.database.extensions?.pg_trgm ?? 'missing'}</strong></div>
              <div>Applied Migrations: <strong>{health.database.appliedMigrations}</strong></div>
              <div>Demo Sandbox Sentinel: <strong>{health.database.appMetadata?.demo_sandbox ?? 'false'}</strong> ({health.database.appMetadata?.demo_geography ?? 'unset'})</div>
            </div>
            <div className="grid grid-cols-4 gap-2 text-center text-xs">
              <div className="rounded-lg bg-slate-50 p-2.5">
                <div className="text-lg font-bold text-slate-900">{counts?.road_nodes ?? 0}</div>
                <div className="text-slate-600">Road Nodes</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5">
                <div className="text-lg font-bold text-slate-900">{counts?.road_segments ?? 0}</div>
                <div className="text-slate-600">Segments</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5">
                <div className="text-lg font-bold text-slate-900">{counts?.delivery_partners ?? 0}</div>
                <div className="text-slate-600">Partners</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5">
                <div className="text-lg font-bold text-slate-900">{counts?.delivery_orders ?? 0}</div>
                <div className="text-slate-600">Demo Orders</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5">
                <div className="text-lg font-bold text-slate-900">{counts?.physical_addresses ?? 0}</div>
                <div className="text-slate-600">Addresses</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5">
                <div className="text-lg font-bold text-slate-900">{counts?.landmarks ?? 0}</div>
                <div className="text-slate-600">Landmarks</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5">
                <div className="text-lg font-bold text-slate-900">{counts?.route_instructions ?? 0}</div>
                <div className="text-slate-600">Route Cues</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5">
                <div className="text-lg font-bold text-slate-900">{counts?.destination_observations ?? 0}</div>
                <div className="text-slate-600">Dest Notes</div>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            Database unavailable: {health.database.error}
          </div>
        )}
      </section>

      {/* Phase 3 Multilingual Voice Pipeline & Contextual Navigation Diagnostic */}
      <Phase3VoicePipelinePanel
        capabilities={health.capabilities}
        onDataMutated={() => void refreshHealth()}
      />

      {/* Phase 2 Geographical Intelligence & Delivery Backend Diagnostic */}
      <Phase2DiagnosticPanel onDataMutated={() => void refreshHealth()} />

      {/* Dev-Only Phase 1 Voice Feasibility Panel */}
      <VoiceFeasibilityPanel />
    </main>
  );
}
