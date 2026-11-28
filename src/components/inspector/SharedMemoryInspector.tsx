'use client';

import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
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

type InspectorTab =
  | 'all'
  | 'contributions'
  | 'route'
  | 'destination'
  | 'audit';

function reliabilityBadge(status: string, verificationCount?: number) {
  if (status === 'OUTDATED') {
    return { label: 'Outdated', cls: 'bg-slate-200 text-slate-700' };
  }
  if (status === 'CONFLICTING') {
    return { label: 'Conflicting', cls: 'bg-rose-100 text-rose-900' };
  }
  if (status === 'UNRESOLVED_LOCATION' || status === 'REMOTE_UNBOUND') {
    return { label: 'Unresolved / Remote', cls: 'bg-amber-100 text-amber-900' };
  }
  if (status === 'CONFIRMED' || (verificationCount ?? 0) >= 2) {
    return { label: 'Independently Confirmed', cls: 'bg-emerald-100 text-emerald-900' };
  }
  return { label: 'Rider-Observed (Unconfirmed)', cls: 'bg-teal-50 text-teal-900 border border-teal-200' };
}

export function SharedMemoryInspector({
  data,
  activePartnerId,
  onValidateMemory,
}: {
  data: MemoryInspectData | null;
  activePartnerId: string;
  onValidateMemory?: (
    targetType: 'LANDMARK' | 'ROUTE_INSTRUCTION' | 'DESTINATION_OBSERVATION',
    targetId: string,
    verdict: 'CONFIRM' | 'CONFLICT'
  ) => Promise<void>;
}) {
  const [tab, setTab] = useState<InspectorTab>('all');
  const [search, setSearch] = useState('');

  const normSearch = search.trim().toLowerCase();

  const routeAuditMap = useMemo(
    () =>
      new Map(
        (data?.retrievalAudit?.routeAudit ?? []).map((a) => [a.instructionId, a])
      ),
    [data]
  );

  const destAuditMap = useMemo(
    () =>
      new Map(
        (data?.retrievalAudit?.destinationAudit ?? []).map((a) => [a.observationId, a])
      ),
    [data]
  );

  if (!data) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-4 text-xs text-slate-600">
        Loading real PostgreSQL shared-memory state...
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
      {/* Header Stats & Search */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-800">
            <Database className="h-3 w-3 text-emerald-700" />
            Contributions: {data.voiceContributions?.length ?? 0}
          </span>
          <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
            Landmarks: {data.landmarks.length}
          </span>
          <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
            Route Cues: {data.routeInstructions.length}
          </span>
          <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
            Entrance/Unit: {data.destinationObservations.length}
          </span>
          <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
            Validations: {data.memoryValidations.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <Filter className="h-3.5 w-3.5 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search transcript, landmark, segment..."
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
          />
        </div>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200 pb-2 text-xs">
        {(
          [
            ['all', 'All Records'],
            ['audit', `Active Retrieval Audit (${data.retrievalAudit?.externalOrderId ?? 'none'})`],
            ['contributions', `Voice Transcripts (${contributions.length})`],
            ['route', `Landmarks & Route (${landmarks.length + instructions.length})`],
            ['destination', `Destination & Unit (${destObs.length})`],
          ] as Array<[InspectorTab, string]>
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`rounded-md px-2.5 py-1 font-medium ${
              tab === k
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {totalDynamicCount === 0 && (
        <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-600">
          Shared memory is currently empty (clean Indiranagar baseline). Activate Order 1 as Partner A and contribute an observation via Voice to populate live records.
        </div>
      )}

      {/* Active Retrieval vs Exclusion Audit */}
      {(tab === 'audit' || tab === 'all') && data.retrievalAudit && (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-xs font-semibold text-slate-900">
            Active Retrieval / Exclusion Audit for {data.retrievalAudit.externalOrderId} ({data.retrievalAudit.partnerId})
          </div>
          {data.retrievalAudit.routeAudit.length === 0 &&
          data.retrievalAudit.destinationAudit.length === 0 ? (
            <div className="text-[11px] text-slate-600">
              No contributed route or destination records in PostgreSQL yet to audit.
            </div>
          ) : (
            <div className="space-y-1.5 text-[11px]">
              {data.retrievalAudit.routeAudit.map((r) => (
                <div
                  key={r.instructionId}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded border px-2.5 py-1.5 ${
                    r.status === 'INCLUDED'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  <div>
                    <span className="font-semibold">
                      {r.status === 'INCLUDED' ? 'RETRIEVED' : 'EXCLUDED'} · {r.actionType}
                      {r.landmarkName ? ` (${r.landmarkName})` : ''}
                    </span>
                    <span className="ml-2 text-slate-600">{r.explanation}</span>
                  </div>
                  <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px]">
                    {r.reasonCode}
                  </span>
                </div>
              ))}
              {data.retrievalAudit.destinationAudit.map((d) => (
                <div
                  key={d.observationId}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded border px-2.5 py-1.5 ${
                    d.status === 'INCLUDED'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  <div>
                    <span className="font-semibold">
                      {d.status === 'INCLUDED' ? 'RETRIEVED' : 'EXCLUDED'} · {d.observationScope}
                    </span>
                    <span className="ml-2 text-slate-600">{d.explanation}</span>
                  </div>
                  <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px]">
                    {d.reasonCode}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Voice Contributions with LISR Multi-Observation Provenance */}
      {(tab === 'all' || tab === 'contributions') && contributions.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-800">Voice Contributions</div>
          {contributions.map((vc) => {
            const linkedLm = data.landmarks.filter((l) => l.source_contribution_id === vc.id);
            const linkedInstr = data.routeInstructions.filter((ri) => ri.voice_contribution_id === vc.id);
            const linkedDest = data.destinationObservations.filter((d) => d.voice_contribution_id === vc.id);
            return (
              <div key={vc.id} className="rounded-lg border border-slate-200 bg-white p-3 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
                    <MessageSquare className="h-3.5 w-3.5 text-emerald-700" />
                    {vc.contributor_name} ({vc.contributor_language})
                  </span>
                  <div className="flex flex-wrap gap-1 text-[10px]">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{vc.source_type}</span>
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-blue-800">
                      NLU: {vc.nlu_provider}
                    </span>
                    {vc.capture_accuracy_m && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">
                        ±{vc.capture_accuracy_m}m
                      </span>
                    )}
                  </div>
                </div>
                <div className="rounded bg-slate-50 px-2.5 py-1.5 font-medium text-slate-900">
                  &ldquo;{vc.raw_transcript}&rdquo;
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-600">
                  <span>Multi-observation links:</span>
                  <span className="rounded bg-teal-50 px-1.5 py-0.5 text-teal-900">
                    {linkedLm.length} landmark(s)
                  </span>
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-900">
                    {linkedInstr.length} route instruction(s)
                  </span>
                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-900">
                    {linkedDest.length} entrance/unit obs
                  </span>
                  {vc.lat !== null && vc.lng !== null && (
                    <span className="font-mono">
                      @ {vc.lat.toFixed(6)}, {vc.lng.toFixed(6)}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Landmarks & Route Instructions */}
      {(tab === 'all' || tab === 'route') && (landmarks.length > 0 || instructions.length > 0) && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-800">
            Landmarks &amp; Route-Specific Instructions
          </div>
          {landmarks.map((l) => {
            const badge = reliabilityBadge(l.status, l.verification_count);
            return (
              <div key={l.id} className="rounded-lg border border-slate-200 bg-white p-2.5 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
                    <MapPin className="h-3.5 w-3.5 text-teal-700" />
                    {l.canonical_name} ({l.landmark_category})
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold text-teal-900">
                      Rider Contributed
                    </span>
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                      {badge.label} (v={l.verification_count})
                    </span>
                    {onValidateMemory && (
                      <>
                        <button
                          type="button"
                          onClick={() => void onValidateMemory('LANDMARK', l.id, 'CONFIRM')}
                          className="rounded border border-emerald-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 hover:bg-emerald-50"
                        >
                          Confirm ({activePartnerId})
                        </button>
                        <button
                          type="button"
                          onClick={() => void onValidateMemory('LANDMARK', l.id, 'CONFLICT')}
                          className="rounded border border-rose-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-rose-800 hover:bg-rose-50"
                        >
                          Flag Conflict
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <div className="font-mono text-[11px] text-slate-600">
                  {l.anchor_lat !== null && l.anchor_lng !== null
                    ? `Anchor: ${l.anchor_lat.toFixed(6)}, ${l.anchor_lng.toFixed(6)}`
                    : `Unresolved / Remote: ${l.unresolved_reason ?? 'No GPS anchor bound'}`}
                </div>
              </div>
            );
          })}

          {instructions.map((ri) => {
            const audit = routeAuditMap.get(ri.id);
            const badge = reliabilityBadge(
              ri.proximal_binding === 'REMOTE_UNBOUND' ? 'REMOTE_UNBOUND' : ri.reliability_state
            );
            return (
              <div key={ri.id} className="rounded-lg border border-slate-200 bg-white p-2.5 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
                    <GitBranch className="h-3.5 w-3.5 text-blue-600" />
                    {ri.action_type}
                    {ri.landmark_name ? ` @ ${ri.landmark_name}` : ''}
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                      {badge.label}
                    </span>
                    {audit && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          audit.status === 'INCLUDED'
                            ? 'bg-emerald-100 text-emerald-900'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {audit.status}
                      </span>
                    )}
                  </div>
                </div>
                <div className="font-mono text-[11px] text-slate-600">
                  {ri.incoming_segment_id} → {ri.outgoing_segment_id ?? 'pass-through'} ({ri.traversal_direction},{' '}
                  {Math.round(ri.travel_bearing_deg)}°)
                </div>
                <div className="flex flex-wrap gap-3 font-mono text-[10px] text-slate-500">
                  {ri.maneuver_lat !== null && ri.maneuver_lng !== null && (
                    <span>
                      Maneuver: {ri.maneuver_lat.toFixed(5)}, {ri.maneuver_lng.toFixed(5)}
                    </span>
                  )}
                  {ri.announce_lat !== null && ri.announce_lng !== null && (
                    <span>
                      Announce (-{ri.trigger_offset_m}m): {ri.announce_lat.toFixed(5)}, {ri.announce_lng.toFixed(5)}
                    </span>
                  )}
                </div>
                {audit && <div className="text-[11px] text-slate-600">{audit.explanation}</div>}
              </div>
            );
          })}
        </div>
      )}

      {/* Destination & Unit Observations */}
      {(tab === 'all' || tab === 'destination') && destObs.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-800">Destination Entrance &amp; Unit Notes</div>
          {destObs.map((d) => {
            const badge = reliabilityBadge(d.reliability_state);
            const audit = destAuditMap.get(d.id);
            return (
              <div key={d.id} className="rounded-lg border border-slate-200 bg-white p-2.5 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">
                    {d.observation_scope} · Address {d.physical_address_id.slice(-4)}
                    {d.unit_id ? ` · Unit ${d.unit_id.slice(-4)}` : ''}
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                      {badge.label}
                    </span>
                    {onValidateMemory && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void onValidateMemory('DESTINATION_OBSERVATION', d.id, 'CONFIRM')
                          }
                          className="rounded border border-emerald-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 hover:bg-emerald-50"
                        >
                          Confirm ({activePartnerId})
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void onValidateMemory('DESTINATION_OBSERVATION', d.id, 'CONFLICT')
                          }
                          className="rounded border border-rose-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-rose-800 hover:bg-rose-50"
                        >
                          Flag Conflict
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <div className="text-slate-800">
                  {String(d.semantic_payload?.accessNote ?? d.raw_transcript ?? '')}
                </div>
                <div className="flex flex-wrap gap-2 font-mono text-[10px] text-slate-500">
                  {d.semantic_payload?.houseColour ? (
                    <span>house: {String(d.semantic_payload.houseColour)}</span>
                  ) : null}
                  {d.semantic_payload?.gateColour ? (
                    <span>gate: {String(d.semantic_payload.gateColour)}</span>
                  ) : null}
                  {d.lat !== null && d.lng !== null && (
                    <span>
                      entrance: {d.lat.toFixed(6)}, {d.lng.toFixed(6)}
                    </span>
                  )}
                </div>
                {audit && (
                  <div className="flex items-center gap-1 text-[11px] text-slate-600">
                    {audit.status === 'INCLUDED' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                    )}
                    <span>{audit.explanation}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
