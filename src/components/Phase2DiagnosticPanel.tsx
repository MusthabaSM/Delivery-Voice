'use client';

import { useCallback, useEffect, useState } from 'react';
import { Compass, MapPin, PackageCheck, ShieldAlert, Layers, RefreshCw } from 'lucide-react';

interface OrderItem {
  id: string;
  externalOrderId: string;
  partnerId: string;
  status: string;
  rawAddressText: string;
  rawUnitText: string | null;
  resolvedAddressId: string | null;
  resolvedUnitId: string | null;
  resolutionBand: string | null;
  route: {
    providerName: string;
    totalLengthM: number;
    steps: Array<{
      segmentId: string;
      roadName: string;
      traversalDirection: string;
      bearingDeg: number;
      startProgressM: number;
      endProgressM: number;
    }>;
  } | null;
  preloadedMemory: {
    routeCues: unknown[];
    destinationCues: unknown[];
    destinationMemoryBlocked: boolean;
  } | null;
}

interface PartnerSessionItem {
  partner_id: string;
  display_name: string;
  preferred_language: string;
  active_order_id: string | null;
  safety_state: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
  speed_kmh: number;
}

export function Phase2DiagnosticPanel({ onDataMutated }: { onDataMutated?: () => void }) {
  // Address Resolution Tester
  const [addrInput, setAddrInput] = useState('42 Lotus Residenzy, 10th Mn Rd, Indiranagar 560038');
  const [unitInput, setUnitInput] = useState('Flat 3B');
  const [pinLat, setPinLat] = useState('12.971410');
  const [pinLng, setPinLng] = useState('77.644150');
  const [addrResult, setAddrResult] = useState<unknown>(null);

  // Deliveries & Sessions
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [sessions, setSessions] = useState<PartnerSessionItem[]>([]);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  // Retrieval & Memory Inspector
  const [selectedOrderId, setSelectedOrderId] = useState('33333333-3333-4333-8333-333333330001');
  const [progressM, setProgressM] = useState('0');
  const [retrievalResult, setRetrievalResult] = useState<unknown>(null);
  const [inspectData, setInspectData] = useState<unknown>(null);

  const loadDeliveriesAndMemory = useCallback(async () => {
    const [delivRes, memRes] = await Promise.all([
      fetch('/api/deliveries', { cache: 'no-store' }),
      fetch('/api/memory/inspect', { cache: 'no-store' }),
    ]);
    if (delivRes.ok) {
      const d = await delivRes.json();
      setOrders(d.orders ?? []);
      setSessions(d.sessions ?? []);
    }
    if (memRes.ok) {
      setInspectData(await memRes.json());
    }
  }, []);

  useEffect(() => {
    void loadDeliveriesAndMemory();
  }, [loadDeliveriesAndMemory]);

  async function runAddressResolution() {
    setAddrResult(null);
    const res = await fetch('/api/addresses/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rawAddressText: addrInput,
        unitText: unitInput || null,
        pinLat: Number(pinLat),
        pinLng: Number(pinLng),
        platformName: 'diagnostic-ui',
        persistUnitIfMatched: false,
      }),
    });
    setAddrResult(await res.json());
  }

  async function setPartnerSafety(
    partnerId: string,
    safetyState: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED'
  ) {
    setActionMsg(null);
    const res = await fetch('/api/deliveries/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partnerId,
        safetyState,
        speedKmh: safetyState === 'MOVING' ? 24 : 0,
      }),
    });
    const data = await res.json();
    setActionMsg(
      res.ok
        ? `Session updated: ${partnerId} → ${safetyState}`
        : `Session error (${res.status}): ${data.error}`
    );
    await loadDeliveriesAndMemory();
  }

  async function sendLifecycleEvent(orderId: string, eventType: string) {
    setActionMsg(null);
    const res = await fetch('/api/deliveries/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, eventType }),
    });
    const data = await res.json();
    setActionMsg(
      res.ok
        ? `${eventType} applied to ${data.order?.externalOrderId} → ${data.order?.status}`
        : `Rejected (${res.status}): ${data.error}`
    );
    await loadDeliveriesAndMemory();
    onDataMutated?.();
  }

  async function submitStructuredFixture(kind: 'ganesh_turn' | 'house_a_entrance' | 'remote_unbound') {
    setActionMsg(null);
    const order = orders.find((o) => o.id === selectedOrderId);
    if (!order) {
      setActionMsg('Select a valid order first.');
      return;
    }

    const base = {
      partnerId: order.partnerId,
      orderId: order.id,
      sourceType: 'SIMULATED_STRUCTURED_FIXTURE' as const,
      language: 'en' as const,
    };

    const payload =
      kind === 'ganesh_turn'
        ? {
            ...base,
            rawTranscript: 'This is Ganesh Medical. Turn right after this shop.',
            captureSnapshot: {
              capturedAt: new Date().toISOString(),
              lat: 12.972058,
              lng: 77.642774,
              accuracyM: 6,
              bearingDeg: 88.5,
              segmentId: 'SEG_9TH_MAIN_E',
              routeProgressM: 168,
            },
            landmark: {
              canonicalName: 'Ganesh Medical',
              category: 'MEDICAL',
              spatialBinding: 'PROXIMAL',
              anchorLat: 12.972058,
              anchorLng: 77.642774,
            },
            routeInstructions: [
              {
                incomingSegmentId: 'SEG_9TH_MAIN_E',
                outgoingSegmentId: null,
                traversalDirection: 'forward',
                actionType: 'LANDMARK_PASS',
                relativeSide: 'LEFT',
                maneuverLat: 12.972058,
                maneuverLng: 77.642774,
                announcementLat: 12.972047,
                announcementLng: 77.642349,
                triggerOffsetM: 35,
                note: 'Passing Ganesh Medical on 9th Main Rd',
              },
              {
                incomingSegmentId: 'SEG_9TH_MAIN_E',
                outgoingSegmentId: 'SEG_4TH_CROSS_S',
                traversalDirection: 'forward',
                actionType: 'TURN_RIGHT',
                relativeSide: 'RIGHT',
                maneuverLat: 12.97207,
                maneuverLng: 77.643222,
                announcementLat: 12.972058,
                announcementLng: 77.642774,
                triggerOffsetM: 48,
                note: 'Turn right at 4th Cross after Ganesh Medical',
              },
            ],
          }
        : kind === 'house_a_entrance'
          ? {
              ...base,
              rawTranscript: 'White house with a blue gate on the left.',
              captureSnapshot: {
                capturedAt: new Date().toISOString(),
                lat: 12.971664,
                lng: 77.64402,
                accuracyM: 5,
                bearingDeg: 88.6,
                segmentId: 'SEG_10TH_MAIN',
                routeProgressM: 335,
              },
              destinationObservations: [
                {
                  observationScope: 'ENTRANCE',
                  entranceLat: 12.971664,
                  entranceLng: 77.64402,
                  houseColour: 'white',
                  gateColour: 'blue',
                  side: 'LEFT',
                  accessNote: 'White house with a blue gate on 10th Main Road',
                },
              ],
            }
          : {
              ...base,
              rawTranscript: 'Ganesh Medical is two streets ahead.',
              captureSnapshot: {
                capturedAt: new Date().toISOString(),
                lat: 12.972019,
                lng: 77.641239,
                accuracyM: 8,
                bearingDeg: 88.4,
                segmentId: 'SEG_9TH_MAIN_W',
                routeProgressM: 10,
              },
              landmark: {
                canonicalName: 'Ganesh Medical (Remote Unbound)',
                category: 'MEDICAL',
                spatialBinding: 'REMOTE_UNBOUND',
                remoteOffsetHint: 'two streets ahead',
              },
            };

    const res = await fetch('/api/memory/contribute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    setActionMsg(
      res.ok
        ? `Contributed (${kind}): landmark=${data.landmarkId ?? 'none'}, instructions=${data.instructionIds?.length ?? 0}, destObs=${data.destinationObservationIds?.length ?? 0}`
        : `Rejected (${res.status}): ${data.error}`
    );
    await loadDeliveriesAndMemory();
    onDataMutated?.();
  }

  async function runContextRetrieval() {
    const res = await fetch('/api/memory/retrieve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderId: selectedOrderId,
        currentProgressM: Number(progressM) || 0,
      }),
    });
    setRetrievalResult(await res.json());
  }

  return (
    <section className="space-y-5 rounded-xl border border-indigo-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <span className="inline-flex items-center rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-semibold text-indigo-900">
            PHASE 2 DIAGNOSTIC CONSOLE
          </span>
          <h2 className="mt-1 text-lg font-semibold text-slate-900">
            Geographical Intelligence, Address Resolution &amp; Delivery Lifecycle Tester
          </h2>
        </div>
        <button
          type="button"
          onClick={() => void loadDeliveriesAndMemory()}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh State
        </button>
      </div>

      {actionMsg && (
        <div className="rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-900">
          {actionMsg}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        {/* 1. Address Resolution Tester */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <MapPin className="h-4 w-4 text-indigo-600" />
            1. Deterministic Address Resolution (pg_trgm + PostGIS + Hard Gates)
          </h3>
          <div className="flex flex-wrap gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setAddrInput('42 Lotus Residenzy, 10th Mn Rd, Indiranagar 560038');
                setUnitInput('Flat 3B');
                setPinLat('12.971410');
                setPinLng('77.644150');
              }}
              className="rounded bg-white px-2 py-1 border border-slate-300 hover:bg-slate-100"
            >
              Partner B Typo
            </button>
            <button
              type="button"
              onClick={() => {
                setAddrInput('No. 44, Lotus Residency, 10th Main Road, Indiranagar 560038');
                setUnitInput('');
                setPinLat('12.971668');
                setPinLng('77.644200');
              }}
              className="rounded bg-white px-2 py-1 border border-slate-300 hover:bg-slate-100"
            >
              Neighbour 44
            </button>
            <button
              type="button"
              onClick={() => {
                setAddrInput('Lotus Residency, 10th Main Road, Indiranagar 560038');
                setUnitInput('');
                setPinLat('12.971664');
                setPinLng('77.644020');
              }}
              className="rounded bg-white px-2 py-1 border border-slate-300 hover:bg-slate-100"
            >
              Missing House #
            </button>
          </div>
          <input
            value={addrInput}
            onChange={(e) => setAddrInput(e.target.value)}
            className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            placeholder="Raw address text"
          />
          <div className="grid grid-cols-3 gap-2">
            <input
              value={unitInput}
              onChange={(e) => setUnitInput(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              placeholder="Unit (optional)"
            />
            <input
              value={pinLat}
              onChange={(e) => setPinLat(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              placeholder="Lat"
            />
            <input
              value={pinLng}
              onChange={(e) => setPinLng(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              placeholder="Lng"
            />
          </div>
          <button
            type="button"
            onClick={() => void runAddressResolution()}
            className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
          >
            Resolve Address
          </button>
          {addrResult !== null && (
            <pre className="max-h-48 overflow-auto rounded border border-slate-200 bg-white p-2 text-[11px] text-slate-800">
              {JSON.stringify(addrResult, null, 2)}
            </pre>
          )}
        </div>

        {/* 2. Delivery Lifecycle & Session Safety */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <PackageCheck className="h-4 w-4 text-emerald-600" />
            2. Partner Safety Sessions &amp; Delivery Queue
          </h3>
          <div className="space-y-1.5 text-xs">
            {sessions.map((s) => (
              <div key={s.partner_id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2.5 py-1.5">
                <span>
                  <strong>{s.display_name}</strong> ({s.preferred_language}) · <code>{s.safety_state}</code>
                </span>
                <div className="flex gap-1">
                  {(['MOVING', 'STOPPED_IN_TRAFFIC', 'SAFELY_PARKED'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => void setPartnerSafety(s.partner_id, st)}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                        s.safety_state === st
                          ? 'bg-indigo-600 text-white'
                          : 'border border-slate-300 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {st === 'SAFELY_PARKED' ? 'PARKED' : st === 'STOPPED_IN_TRAFFIC' ? 'TRAFFIC' : 'MOVING'}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="max-h-56 space-y-2 overflow-auto">
            {orders.map((o) => (
              <div key={o.id} className="rounded border border-slate-200 bg-white p-2.5 text-xs space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">
                    {o.externalOrderId} ({o.partnerId})
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px]">{o.status}</span>
                </div>
                <div className="text-[11px] text-slate-600 truncate">{o.rawAddressText}</div>
                <div className="flex flex-wrap gap-1">
                  {['STOP_ACTIVATED', 'DESTINATION_ARRIVED', 'DELIVERY_COMPLETED', 'ORDER_CANCELLED'].map((ev) => (
                    <button
                      key={ev}
                      type="button"
                      onClick={() => void sendLifecycleEvent(o.id, ev)}
                      className="rounded border border-slate-300 px-1.5 py-0.5 text-[10px] font-medium hover:bg-slate-100"
                    >
                      {ev}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 3. Structured Fixture Contribution & Context Retrieval */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Compass className="h-4 w-4 text-violet-600" />
            3. Simulated Structured Fixture Contribution &amp; Retrieval
          </h3>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <select
              value={selectedOrderId}
              onChange={(e) => setSelectedOrderId(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
            >
              {orders.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.externalOrderId} ({o.partnerId})
                </option>
              ))}
            </select>
            <input
              value={progressM}
              onChange={(e) => setProgressM(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
              placeholder="Progress (m)"
            />
          </div>
          <div className="flex flex-wrap gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => void submitStructuredFixture('ganesh_turn')}
              className="rounded bg-violet-600 px-2.5 py-1 font-medium text-white hover:bg-violet-700"
            >
              Fixture: Ganesh Medical + Turn Right
            </button>
            <button
              type="button"
              onClick={() => void submitStructuredFixture('house_a_entrance')}
              className="rounded bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-700"
            >
              Fixture: House A White/Blue Gate
            </button>
            <button
              type="button"
              onClick={() => void submitStructuredFixture('remote_unbound')}
              className="rounded bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-700"
            >
              Fixture: Remote Unbound
            </button>
            <button
              type="button"
              onClick={() => void runContextRetrieval()}
              className="rounded bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800"
            >
              Retrieve Context Cues
            </button>
          </div>
          {retrievalResult !== null && (
            <pre className="max-h-52 overflow-auto rounded border border-slate-200 bg-white p-2 text-[11px] text-slate-800">
              {JSON.stringify(retrievalResult, null, 2)}
            </pre>
          )}
        </div>

        {/* 4. Memory Inspector */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Layers className="h-4 w-4 text-amber-600" />
            4. Persisted Shared Memory Inspector (Live PostgreSQL + PostGIS)
          </h3>
          <p className="flex items-center gap-1 text-[11px] text-slate-600">
            <ShieldAlert className="h-3.5 w-3.5 text-slate-500" />
            DemoRoadNetworkRoutingProvider · Diagnostic inspector only (MapLibre cockpit &amp; NLU follow in Phases 3–4).
          </p>
          <pre className="max-h-72 overflow-auto rounded border border-slate-200 bg-white p-2 text-[11px] text-slate-800">
            {JSON.stringify(inspectData, null, 2)}
          </pre>
        </div>
      </div>
    </section>
  );
}
