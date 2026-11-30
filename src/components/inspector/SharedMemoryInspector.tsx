'use client';

import { memo, useMemo, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Database,
  Filter,
  GitBranch,
  MapPin,
  MessageSquare,
} from 'lucide-react';

export interface MemoryInspectData {
  physicalAddresses: Array<{
    id: string;
    canonical_house_num: string;
    canonical_building: string;
    canonical_street: string;
    entrance_confidence: string;
    building_entrance_desc: string | null;
    entrance_lat: number | null;
    entrance_lng: number | null;
  }>;
  landmarks: Array<{
    id: string;
    source_contribution_id: string | null;
    canonical_name: string;
    landmark_category: string;
    status: string;
    verification_count: number;
    unresolved_reason: string | null;
    anchor_lat: number | null;
    anchor_lng: number | null;
  }>;
  routeInstructions: Array<{
    id: string;
    voice_contribution_id: string | null;
    landmark_id: string | null;
    landmark_name: string | null;
    contributor_partner_id: string | null;
    incoming_segment_id: string;
    outgoing_segment_id: string | null;
    traversal_direction: string;
    travel_bearing_deg: number;
    proximal_binding: string;
    action_type: string;
    trigger_offset_m: number;
    reliability_state: string;
    maneuver_lat: number | null;
    maneuver_lng: number | null;
    announce_lat: number | null;
    announce_lng: number | null;
  }>;
  destinationObservations: Array<{
    id: string;
    voice_contribution_id: string | null;
    physical_address_id: string;
    unit_id: string | null;
    contributor_partner_id: string | null;
    observation_scope: string;
    reliability_state: string;
    semantic_payload: Record<string, unknown>;
    raw_transcript: string | null;
    contributor_language: string | null;
    lat: number | null;
    lng: number | null;
    captured_at: string;
  }>;
  memoryValidations: Array<{
    id: string;
    target_type: string;
    target_id: string;
    validator_partner_id: string;
    verdict: string;
    notes: string | null;
    created_at: string;
  }>;
  voiceContributions?: Array<{
    id: string;
    contributor_partner_id: string;
    contributor_name: string;
    source_order_id: string | null;
    raw_transcript: string;
    contributor_language: string;
    nlu_provider: string;
    fallback_used: boolean;
    fallback_reason: string | null;
    source_type: string;
    lisr_payload: Record<string, unknown> | null;
    capture_accuracy_m: number | null;
    captured_at: string;
    incoming_segment_id: string | null;
    outgoing_segment_id: string | null;
    lat: number | null;
    lng: number | null;
  }>;
  retrievalAudit?: {
    orderId: string;
    externalOrderId: string;
    partnerId: string;
    routeAudit: Array<{
      instructionId: string;
      landmarkName: string | null;
      actionType: string;
      status: 'INCLUDED' | 'EXCLUDED';
      reasonCode: string;
      explanation: string;
    }>;
    destinationAudit: Array<{
      observationId: string;
      physicalAddressId: string;
      observationScope: string;
      status: 'INCLUDED' | 'EXCLUDED';
      reasonCode: string;
      explanation: string;
    }>;
  } | null;
}

type InspectorTab = 'all' | 'contributions' | 'route' | 'destination' | 'audit';

function reliabilityBadge(status: string, verificationCount?: number) {
  if (status === 'OUTDATED') return { label: 'Outdated', cls: 'bg-slate-100 text-slate-600' };
  if (status === 'CONFLICTING') return { label: 'Conflicting', cls: 'bg-rose-50 text-rose-800 border border-rose-200' };
  if (status === 'UNRESOLVED_LOCATION' || status === 'REMOTE_UNBOUND')
    return { label: 'Unresolved', cls: 'bg-amber-50 text-amber-800 border border-amber-200' };
  if (status === 'CONFIRMED' || (verificationCount ?? 0) >= 2)
    return { label: 'Confirmed', cls: 'bg-emerald-50 text-emerald-800 border border-emerald-200' };
  return { label: 'Observed', cls: 'bg-teal-50 text-teal-800 border border-teal-200' };
}

function humanObservationScope(scope: string): string {
  const map: Record<string, string> = {
    BUILDING_ENTRANCE: 'Building Entrance',
    UNIT_ACCESS: 'Unit & Floor Access',
    GATE_INFO: 'Gate Instructions',
  };
  return map[scope] ?? scope.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

function humanCategory(cat: string): string {
  const map: Record<string, string> = {
    MEDICAL: 'Medical / Pharmacy',
    SHOP: 'Local Shop',
    TEMPLE: 'Landmark / Temple',
    JUNCTION: 'Road Junction',
    GATE: 'Gate',
    HAZARD: 'Road Caution',
    OTHER: 'Landmark',
  };
  return map[cat] ?? cat.replace(/_/g, ' ');
}

function humanAction(a: string): string {
  const map: Record<string, string> = {
    TURN_RIGHT: 'Turn Right',
    TURN_LEFT: 'Turn Left',
    GO_STRAIGHT: 'Continue',
    U_TURN: 'U-Turn',
    LANDMARK_PASS: 'Landmark',
    LANDMARK_NOTE: 'Note',
  };
  return map[a] ?? a;
}

export interface RecentPersistedIds {
  contributionId?: string | null;
  landmarkId?: string | null;
  instructionIds?: string[];
  destinationObservationIds?: string[];
}

export const SharedMemoryInspector = memo(function SharedMemoryInspector({
  data,
  activePartnerId,
  recentPersistedIds = null,
  onValidateMemory,
}: {
  data: MemoryInspectData | null;
  activePartnerId: string;
  recentPersistedIds?: RecentPersistedIds | null;
  onValidateMemory?: (
    targetType: 'LANDMARK' | 'ROUTE_INSTRUCTION' | 'DESTINATION_OBSERVATION',
    targetId: string,
    verdict: 'CONFIRM' | 'CONFLICT'
  ) => Promise<void>;
}) {
  const [tab, setTab] = useState<InspectorTab>('all');
  const [search, setSearch] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const normSearch = search.trim().toLowerCase();

  const routeAuditMap = useMemo(
    () => new Map((data?.retrievalAudit?.routeAudit ?? []).map((a) => [a.instructionId, a])),
    [data]
  );
  const destAuditMap = useMemo(
    () => new Map((data?.retrievalAudit?.destinationAudit ?? []).map((a) => [a.observationId, a])),
    [data]
  );

  // Detect authentic cross-rider reuse on the current active stop (called unconditionally before early return)
  const reusedContributors = useMemo(() => {
    if (!data?.retrievalAudit) return [];
    const includedIds = new Set([
      ...data.retrievalAudit.routeAudit.filter((r) => r.status === 'INCLUDED').map((r) => r.instructionId),
    ]);
    const includedDestIds = new Set(
      data.retrievalAudit.destinationAudit.filter((d) => d.status === 'INCLUDED').map((d) => d.observationId)
    );
    const names = new Set<string>();
    for (const ri of data.routeInstructions) {
      if (includedIds.has(ri.id) && ri.contributor_partner_id && ri.contributor_partner_id !== activePartnerId) {
        const match = (data.voiceContributions ?? []).find((vc) => vc.contributor_partner_id === ri.contributor_partner_id);
        names.add(match?.contributor_name ?? ri.contributor_partner_id);
      }
    }
    for (const d of data.destinationObservations) {
      if (includedDestIds.has(d.id) && d.contributor_partner_id && d.contributor_partner_id !== activePartnerId) {
        const match = (data.voiceContributions ?? []).find((vc) => vc.contributor_partner_id === d.contributor_partner_id);
        names.add(match?.contributor_name ?? d.contributor_partner_id);
      }
    }
    return Array.from(names);
  }, [data, activePartnerId]);

  if (!data) {
    return (
      <div className="rounded-lg bg-slate-50 p-6 text-center text-sm text-dv-text-secondary">
        Loading shared memory state…
      </div>
    );
  }

  const contributions = (data.voiceContributions ?? []).filter(
    (c) =>
      !normSearch ||
      c.raw_transcript.toLowerCase().includes(normSearch) ||
      c.contributor_name.toLowerCase().includes(normSearch)
  );
  const landmarks = data.landmarks.filter(
    (l) => !normSearch || l.canonical_name.toLowerCase().includes(normSearch)
  );
  const instructions = data.routeInstructions.filter(
    (ri) =>
      !normSearch ||
      (ri.landmark_name ?? '').toLowerCase().includes(normSearch) ||
      ri.incoming_segment_id.toLowerCase().includes(normSearch) ||
      ri.action_type.toLowerCase().includes(normSearch)
  );
  const destObs = data.destinationObservations.filter(
    (d) =>
      !normSearch ||
      (d.raw_transcript ?? '').toLowerCase().includes(normSearch) ||
      String(d.semantic_payload?.accessNote ?? '').toLowerCase().includes(normSearch)
  );

  const totalDynamicCount =
    contributions.length + landmarks.length + instructions.length + destObs.length;

  return (
    <div className="space-y-3">
      {/* Cross-Rider Shared Intelligence Notice */}
      {reusedContributors.length > 0 && (
        <div className="flex items-center gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-3 py-2 text-xs text-dv-text">
          <span className="h-2 w-2 shrink-0 rounded-full bg-dv-teal" />
          <span>
            Reusing geographical knowledge contributed by{' '}
            <strong className="text-dv-teal">{reusedContributors.join(', ')}</strong> on this stop.
          </span>
        </div>
      )}

      {/* Filter & category bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dv-border pb-2.5">
        <div className="flex flex-wrap gap-1 text-xs">
          {([
            ['all', 'All'],
            ['audit', 'Retrieval Audit'],
            ['contributions', `Transcripts (${contributions.length})`],
            ['route', `Landmarks & Routes (${landmarks.length + instructions.length})`],
            ['destination', `Destination (${destObs.length})`],
          ] as Array<[InspectorTab, string]>).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`rounded-lg px-2.5 py-1.5 font-semibold transition-colors ${
                tab === k
                  ? 'bg-dv-primary text-white'
                  : 'text-dv-text-secondary hover:bg-slate-100 hover:text-dv-text'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <Filter className="h-3.5 w-3.5 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter notes…"
            className="h-8 w-36 rounded-lg border border-dv-border bg-dv-surface px-2.5 text-xs text-dv-text focus:border-dv-primary focus:outline-none sm:w-44"
          />
        </div>
      </div>

      {/* Empty state */}
      {totalDynamicCount === 0 && (
        <div className="rounded-lg border border-dashed border-dv-border bg-slate-50 p-6 text-center text-sm text-dv-text-secondary">
          Shared memory is empty. Contribute observations via voice to see records here.
        </div>
      )}

      {/* Retrieval Audit */}
      {(tab === 'audit' || tab === 'all') && data.retrievalAudit && (
        <div className="space-y-2">
          <h4 className="text-xs font-bold text-dv-text">
            Retrieval Audit — {data.retrievalAudit.externalOrderId}
          </h4>
          {data.retrievalAudit.routeAudit.length === 0 &&
          data.retrievalAudit.destinationAudit.length === 0 ? (
            <p className="text-xs text-dv-text-secondary">No contributed records to audit yet.</p>
          ) : (
            <div className="space-y-1">
              {data.retrievalAudit.routeAudit.map((r) => (
                <div
                  key={r.instructionId}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                    r.status === 'INCLUDED'
                      ? 'border-emerald-200 bg-emerald-50'
                      : 'border-dv-border bg-slate-50'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {r.status === 'INCLUDED' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                    )}
                    <span className="font-semibold text-dv-text">
                      {humanAction(r.actionType)}{r.landmarkName ? ` @ ${r.landmarkName}` : ''}
                    </span>
                    <span className="truncate text-dv-text-secondary">{r.explanation}</span>
                  </div>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    r.status === 'INCLUDED'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-200 text-slate-600'
                  }`}>
                    {r.status === 'INCLUDED' ? 'Used' : 'Filtered'}
                  </span>
                </div>
              ))}
              {data.retrievalAudit.destinationAudit.map((d) => (
                <div
                  key={d.observationId}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                    d.status === 'INCLUDED'
                      ? 'border-emerald-200 bg-emerald-50'
                      : 'border-dv-border bg-slate-50'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {d.status === 'INCLUDED' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                    )}
                    <span className="font-semibold text-dv-text">{humanObservationScope(d.observationScope)}</span>
                    <span className="truncate text-dv-text-secondary">{d.explanation}</span>
                  </div>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    d.status === 'INCLUDED'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-200 text-slate-600'
                  }`}>
                    {d.status === 'INCLUDED' ? 'Used' : 'Filtered'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Voice Contributions */}
      {(tab === 'all' || tab === 'contributions') && contributions.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-bold text-dv-text">Voice Contributions</h4>
          {contributions.map((vc) => {
            const expanded = expandedIds.has(vc.id);
            const linkedLm = data.landmarks.filter((l) => l.source_contribution_id === vc.id);
            const linkedInstr = data.routeInstructions.filter((ri) => ri.voice_contribution_id === vc.id);
            const linkedDest = data.destinationObservations.filter((d) => d.voice_contribution_id === vc.id);
            return (
              <div key={vc.id} className="rounded-[var(--radius-card)] border border-dv-border bg-dv-surface overflow-hidden">
                <button
                  type="button"
                  onClick={() => toggleExpand(vc.id)}
                  className="flex w-full items-center justify-between p-3 text-left hover:bg-slate-50 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <MessageSquare className="h-3.5 w-3.5 shrink-0 text-dv-teal" />
                    <span className="text-xs font-semibold text-dv-text truncate">
                      {vc.contributor_name}
                    </span>
                    <span className="text-[10px] text-dv-text-secondary">{vc.contributor_language.toUpperCase()}</span>
                    <span className="text-xs text-dv-text truncate">&ldquo;{vc.raw_transcript}&rdquo;</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="rounded-full bg-teal-50 px-1.5 py-0.5 text-[10px] text-dv-teal">{linkedLm.length} lm</span>
                    <span className="rounded-full bg-blue-50 px-1.5 py-0.5 text-[10px] text-dv-primary">{linkedInstr.length} cue</span>
                    <span className="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700">{linkedDest.length} obs</span>
                    {expanded ? <ChevronDown className="h-3 w-3 text-slate-400" /> : <ChevronRight className="h-3 w-3 text-slate-400" />}
                  </div>
                </button>
                {expanded && (
                  <div className="border-t border-dv-border bg-slate-50 p-3 text-xs space-y-1 text-dv-text-secondary">
                    <div className="flex flex-wrap gap-2 font-mono text-[10px]">
                      <span>NLU: {vc.nlu_provider}</span>
                      <span>Source: {vc.source_type}</span>
                      {vc.capture_accuracy_m && <span>Accuracy: ±{vc.capture_accuracy_m}m</span>}
                      {vc.lat !== null && vc.lng !== null && (
                        <span>@ {vc.lat.toFixed(6)}, {vc.lng.toFixed(6)}</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Landmarks & Route Instructions — connected geographical nodes */}
      {(tab === 'all' || tab === 'route') && (landmarks.length > 0 || instructions.length > 0) && (
        <div className="space-y-2">
          <h4 className="flex items-center gap-1.5 text-xs font-bold text-dv-text">
            <span className="h-2 w-2 rounded-full bg-dv-teal" />
            Connected Landmarks &amp; Route Cues
          </h4>
          <div className="ml-1 border-l-2 border-teal-200/80 pl-3.5 space-y-2.5">
            {landmarks.map((l) => {
              const badge = reliabilityBadge(l.status, l.verification_count);
              const isNewlyAdded = recentPersistedIds?.landmarkId === l.id;
              return (
                <div
                  key={l.id}
                  className={`relative rounded-xl border p-3 text-xs space-y-1.5 transition-colors ${
                    isNewlyAdded
                      ? 'dv-knowledge-arrive border-dv-teal bg-teal-50/40 ring-1 ring-dv-teal/30'
                      : 'border-dv-border bg-dv-surface'
                  }`}
                >
                  <span
                    className={`absolute -left-[21px] top-4 h-2.5 w-2.5 rounded-full border-2 border-white ${
                      isNewlyAdded ? 'bg-dv-teal' : l.verification_count >= 2 ? 'bg-emerald-600' : 'bg-slate-400'
                    }`}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5 text-dv-teal" />
                      <span className="font-bold text-dv-text">{l.canonical_name}</span>
                      <span className="text-dv-text-secondary">{humanCategory(l.landmark_category)}</span>
                      {isNewlyAdded && (
                        <span className="rounded-full bg-dv-teal px-2 py-0.5 text-[10px] font-bold text-white">
                          New
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                        {l.verification_count >= 2
                          ? `${badge.label} (${l.verification_count}×)`
                          : 'Unconfirmed · 1 rider'}
                      </span>
                      {onValidateMemory && (
                        <>
                          <button
                            type="button"
                            onClick={() => void onValidateMemory('LANDMARK', l.id, 'CONFIRM')}
                            className="rounded-lg border border-emerald-200 bg-white px-2 py-1 text-[10px] font-medium text-emerald-800 hover:bg-emerald-50 transition-colors"
                          >
                            ✓ Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => void onValidateMemory('LANDMARK', l.id, 'CONFLICT')}
                            className="rounded-lg border border-rose-200 bg-white px-2 py-1 text-[10px] font-medium text-rose-800 hover:bg-rose-50 transition-colors"
                          >
                            ✗ Conflict
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {l.anchor_lat === null && (
                    <p className="text-[11px] text-amber-700">
                      Unresolved location: {l.unresolved_reason ?? 'Needs clearer GPS fix'}
                    </p>
                  )}
                  <details className="text-[11px] text-dv-text-secondary">
                    <summary className="cursor-pointer hover:text-dv-text">Coordinates &amp; technical metadata</summary>
                    <div className="mt-1 font-mono text-[10px]">
                      {l.anchor_lat !== null && l.anchor_lng !== null
                        ? `Anchor: ${l.anchor_lat.toFixed(6)}, ${l.anchor_lng.toFixed(6)}`
                        : `Unresolved (${l.unresolved_reason ?? 'No GPS anchor'})`}
                    </div>
                  </details>
                </div>
              );
            })}

            {instructions.map((ri) => {
              const audit = routeAuditMap.get(ri.id);
              const badge = reliabilityBadge(
                ri.proximal_binding === 'REMOTE_UNBOUND' ? 'REMOTE_UNBOUND' : ri.reliability_state
              );
              const isNewInstr = recentPersistedIds?.instructionIds?.includes(ri.id);
              const isReused = audit?.status === 'INCLUDED' && ri.contributor_partner_id !== activePartnerId;
              return (
                <div
                  key={ri.id}
                  className={`relative rounded-xl border p-3 text-xs space-y-1.5 transition-colors ${
                    isNewInstr
                      ? 'dv-knowledge-arrive border-dv-primary bg-blue-50/35'
                      : 'border-dv-border bg-dv-surface'
                  }`}
                >
                  <span
                    className={`absolute -left-[21px] top-4 h-2.5 w-2.5 rounded-full border-2 border-white ${
                      audit?.status === 'INCLUDED' ? 'bg-dv-primary' : 'bg-slate-300'
                    }`}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <GitBranch className="h-3.5 w-3.5 text-dv-primary" />
                      <span className="font-bold text-dv-text">{humanAction(ri.action_type)}</span>
                      {ri.landmark_name && <span className="text-dv-teal">at {ri.landmark_name}</span>}
                      {isReused && (
                        <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-semibold text-dv-teal">
                          Reused
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                        {badge.label}
                      </span>
                      {audit && (
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          audit.status === 'INCLUDED'
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-slate-100 text-slate-500'
                        }`}>
                          {audit.status === 'INCLUDED' ? 'Active on Route' : 'Excluded'}
                        </span>
                      )}
                    </div>
                  </div>
                  {audit && <div className="text-[11px] text-dv-text-secondary">{audit.explanation}</div>}
                  <details className="text-[11px] text-dv-text-secondary">
                    <summary className="cursor-pointer hover:text-dv-text">Segment binding details</summary>
                    <div className="mt-1 font-mono text-[10px]">
                      {ri.incoming_segment_id} → {ri.outgoing_segment_id ?? 'pass-through'} ({ri.traversal_direction}, {Math.round(ri.travel_bearing_deg)}°)
                    </div>
                  </details>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Destination Observations */}
      {(tab === 'all' || tab === 'destination') && destObs.length > 0 && (
        <div className="space-y-2">
          <h4 className="flex items-center gap-1.5 text-xs font-bold text-dv-text">
            <span className="h-2 w-2 rounded-full bg-dv-primary" />
            Destination &amp; Entrance Knowledge
          </h4>
          <div className="ml-1 border-l-2 border-blue-200/80 pl-3.5 space-y-2.5">
            {destObs.map((d) => {
              const badge = reliabilityBadge(d.reliability_state);
              const audit = destAuditMap.get(d.id);
              const isNewObs = recentPersistedIds?.destinationObservationIds?.includes(d.id);
              const isReusedObs = audit?.status === 'INCLUDED' && d.contributor_partner_id !== activePartnerId;
              return (
                <div
                  key={d.id}
                  className={`relative rounded-xl border p-3 text-xs space-y-1.5 transition-colors ${
                    isNewObs
                      ? 'dv-knowledge-arrive border-dv-teal bg-teal-50/40 ring-1 ring-dv-teal/30'
                      : 'border-dv-border bg-dv-surface'
                  }`}
                >
                  <span
                    className={`absolute -left-[21px] top-4 h-2.5 w-2.5 rounded-full border-2 border-white ${
                      isNewObs ? 'bg-dv-teal' : audit?.status === 'INCLUDED' ? 'bg-dv-primary' : 'bg-slate-300'
                    }`}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-dv-text">{humanObservationScope(d.observation_scope)}</span>
                      {isNewObs && (
                        <span className="rounded-full bg-dv-teal px-2 py-0.5 text-[10px] font-bold text-white">
                          New
                        </span>
                      )}
                      {isReusedObs && (
                        <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-semibold text-dv-teal">
                          Reused
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                        {badge.label}
                      </span>
                      {onValidateMemory && (
                        <>
                          <button
                            type="button"
                            onClick={() => void onValidateMemory('DESTINATION_OBSERVATION', d.id, 'CONFIRM')}
                            className="rounded-lg border border-emerald-200 bg-white px-2 py-1 text-[10px] font-medium text-emerald-800 hover:bg-emerald-50 transition-colors"
                          >
                            ✓ Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => void onValidateMemory('DESTINATION_OBSERVATION', d.id, 'CONFLICT')}
                            className="rounded-lg border border-rose-200 bg-white px-2 py-1 text-[10px] font-medium text-rose-800 hover:bg-rose-50 transition-colors"
                          >
                            ✗ Conflict
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <p className="text-dv-text">
                    {String(d.semantic_payload?.accessNote ?? d.raw_transcript ?? '')}
                  </p>
                  {audit && (
                    <div className="flex items-center gap-1 text-[11px] text-dv-text-secondary">
                      {audit.status === 'INCLUDED' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      )}
                      <span>{audit.explanation}</span>
                    </div>
                  )}
                  <details className="text-[11px] text-dv-text-secondary">
                    <summary className="cursor-pointer hover:text-dv-text">Coordinates &amp; extracted attributes</summary>
                    <div className="mt-1 flex flex-wrap gap-2 font-mono text-[10px]">
                      {d.semantic_payload?.houseColour ? <span>house: {String(d.semantic_payload.houseColour)}</span> : null}
                      {d.semantic_payload?.gateColour ? <span>gate: {String(d.semantic_payload.gateColour)}</span> : null}
                      {d.lat !== null && d.lng !== null && <span>@ {d.lat.toFixed(6)}, {d.lng.toFixed(6)}</span>}
                    </div>
                  </details>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});
