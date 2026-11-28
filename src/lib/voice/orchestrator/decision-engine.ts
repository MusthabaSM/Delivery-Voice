import type { PoolClient } from 'pg';
import {
  LifecycleTransitionError,
  updatePartnerSessionState,
} from '@/lib/delivery/lifecycle';
import { retrieveContextMemories } from '@/lib/geo/retrieval/context-retrieval';
import {
  projectPointOntoRoute,
  signedTurnAngleDeg,
  type ComputedRoute,
} from '@/lib/geo/routing/provider';
import { renderMultilingualGuidance } from '@/lib/voice/guidance-renderer';
import type { SupportedVoiceLanguage } from '@/lib/voice/semantic-contract';

export type CueSource = 'BASELINE_ROUTING' | 'RIDER_MEMORY' | 'FUSED';

export type CuePriority = 100 | 90 | 80 | 60 | 50 | 40 | 30;

export interface OrchestratedCue {
  cueKey: string;
  orderId: string;
  priority: CuePriority;
  category:
    | 'CONFLICT_CAUTION'
    | 'IMMINENT_TURN'
    | 'FINAL_APPROACH_ENTRANCE'
    | 'LANDMARK_PASS'
    | 'BASELINE_ROUTE_CUE'
    | 'STOP_ORIENTATION'
    | 'DESTINATION_ARRIVED'
    | 'OFF_ROUTE_REASSESS';
  source: CueSource;
  provenance: CueSource[];
  language: SupportedVoiceLanguage;
  spokenText: string;
  triggerStartM: number;
  expiresAtProgressM: number;
  ttlMs: number;
  landmarkName?: string | null;
  actionType?: string | null;
  roadName?: string | null;
}

export interface OrchestrationTickResult {
  orderId: string;
  partnerId: string;
  orderStatus: string;
  safetyState: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
  navState: 'ON_ROUTE' | 'OFF_ROUTE';
  routeProgressM: number;
  distanceToRouteM: number;
  jitterToleranceM: number;
  activeSegmentId: string | null;
  inFinalApproach: boolean;
  contextEpoch: number;
  eligibleCues: OrchestratedCue[];
  suppressedStaleCueKeys: string[];
  suppressedConflictCueKeys: string[];
}

function computeJitterToleranceM(accuracyM: number): number {
  return Number(Math.min(28, Math.max(15, 12 + accuracyM)).toFixed(2));
}

function baselineActionBetweenSteps(
  inBearing: number,
  outBearing: number
): 'TURN_RIGHT' | 'TURN_LEFT' | 'GO_STRAIGHT' | 'U_TURN' {
  const angle = signedTurnAngleDeg(inBearing, outBearing);
  if (angle >= 30 && angle <= 150) return 'TURN_RIGHT';
  if (angle <= -30 && angle >= -150) return 'TURN_LEFT';
  if (Math.abs(angle) >= 150) return 'U_TURN';
  return 'GO_STRAIGHT';
}

export async function evaluateNavigationTick(
  client: PoolClient,
  input: {
    orderId: string;
    partnerId: string;
    lat: number;
    lng: number;
    speedKmh: number;
    accuracyM: number;
    parkedConfirmed: boolean;
    targetLang?: SupportedVoiceLanguage;
    expectedEpoch?: number;
  }
): Promise<OrchestrationTickResult> {
  const safetyState: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED' =
    input.speedKmh > 2
      ? 'MOVING'
      : input.parkedConfirmed
        ? 'SAFELY_PARKED'
        : 'STOPPED_IN_TRAFFIC';

  // Authoritative session row lock + stale context epoch protection BEFORE any mutation
  const sessRes = await client.query<{
    active_order_id: string | null;
    context_epoch: string;
  }>(
    `SELECT active_order_id, COALESCE(context_epoch, 1)::text AS context_epoch
     FROM partner_sessions
     WHERE partner_id = $1
     FOR UPDATE`,
    [input.partnerId]
  );
  const currentEpoch = Number(sessRes.rows[0]?.context_epoch ?? 1);
  if (input.expectedEpoch !== undefined && currentEpoch !== input.expectedEpoch) {
    throw new LifecycleTransitionError(
      `Stale navigation context epoch (${input.expectedEpoch} != ${currentEpoch}); tick rejected without mutating server state.`,
      409
    );
  }
  if (sessRes.rows[0]?.active_order_id && sessRes.rows[0].active_order_id !== input.orderId) {
    throw new LifecycleTransitionError(
      `Partner active order changed (${sessRes.rows[0].active_order_id} != ${input.orderId}); stale tick rejected.`,
      409
    );
  }

  const orderRes = await client.query<{
    id: string;
    partner_id: string;
    status: string;
    route_json: ComputedRoute | null;
  }>(
    `SELECT id, partner_id, status, route_json FROM delivery_orders WHERE id = $1`,
    [input.orderId]
  );

  if (orderRes.rowCount === 0) {
    throw new Error(`Order "${input.orderId}" not found.`);
  }
  const order = orderRes.rows[0];
  if (order.partner_id !== input.partnerId) {
    throw new Error('Order does not belong to specified partner.');
  }
  if (!['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(order.status)) {
    throw new LifecycleTransitionError(
      `Order is in status ${order.status}; telemetry tick rejected for non-active stop.`,
      409
    );
  }

  const partnerRes = await client.query<{ preferred_language: SupportedVoiceLanguage }>(
    `SELECT preferred_language FROM delivery_partners WHERE id = $1`,
    [input.partnerId]
  );
  const lang: SupportedVoiceLanguage =
    input.targetLang ?? partnerRes.rows[0]?.preferred_language ?? 'en';

  const route = order.route_json;
  if (!route || route.steps.length === 0) {
    throw new Error(`Order "${order.id}" has no computed route (activate stop first).`);
  }

  const proj = projectPointOntoRoute(route, { lat: input.lat, lng: input.lng });
  const jitterToleranceM = computeJitterToleranceM(input.accuracyM);
  const isOffRoute = proj.distanceToRouteM > jitterToleranceM;

  await updatePartnerSessionState(client, {
    partnerId: input.partnerId,
    safetyState,
    speedKmh: input.speedKmh,
    lat: input.lat,
    lng: input.lng,
    bearingDeg: proj.activeStep?.bearingDeg ?? 0,
    segmentId: proj.activeStep?.segmentId ?? null,
    routeProgressM: proj.progressM,
  });

  await client.query(
    `UPDATE partner_sessions SET last_nav_state = $2, current_accuracy_m = $3 WHERE partner_id = $1`,
    [input.partnerId, isOffRoute ? 'OFF_ROUTE' : 'ON_ROUTE', input.accuracyM]
  );

  // Load existing session cue states
  const existingCuesRes = await client.query<{ cue_key: string; outcome: string }>(
    `SELECT cue_key, outcome FROM session_announced_cues WHERE order_id = $1`,
    [order.id]
  );
  const cueStateMap = new Map(existingCuesRes.rows.map((r) => [r.cue_key, r.outcome]));

  const TERMINAL_OUTCOMES = new Set(['SPOKEN', 'SKIPPED_STALE', 'SUPPRESSED_CONFLICT', 'EXPIRED', 'QUEUED', 'PLAYING']);

  if (isOffRoute) {
    const offRouteKey = `nav:off_route:${order.id}:${Math.round(proj.progressM / 50)}`;
    const eligibleCues: OrchestratedCue[] = [];
    if (!cueStateMap.has(offRouteKey)) {
      const text = renderMultilingualGuidance({ kind: 'OFF_ROUTE_REASSESS', lang });
      await client.query(
        `INSERT INTO session_announced_cues (order_id, cue_key, outcome, progress_m, spoken_text, language_used, cue_source)
         VALUES ($1, $2, 'ELIGIBLE', $3, $4, $5, 'BASELINE_ROUTING')
         ON CONFLICT (order_id, cue_key) DO NOTHING`,
        [order.id, offRouteKey, proj.progressM, text, lang]
      );
      eligibleCues.push({
        cueKey: offRouteKey,
        orderId: order.id,
        priority: 100,
        category: 'OFF_ROUTE_REASSESS',
        source: 'BASELINE_ROUTING',
        provenance: ['BASELINE_ROUTING'],
        language: lang,
        spokenText: text,
        triggerStartM: 0,
        expiresAtProgressM: route.totalLengthM + 200,
        ttlMs: 15000,
      });
    }

    return {
      orderId: order.id,
      partnerId: input.partnerId,
      orderStatus: order.status,
      safetyState,
      navState: 'OFF_ROUTE',
      routeProgressM: proj.progressM,
      distanceToRouteM: proj.distanceToRouteM,
      jitterToleranceM,
      activeSegmentId: null,
      inFinalApproach: false,
      contextEpoch: currentEpoch,
      eligibleCues,
      suppressedStaleCueKeys: [],
      suppressedConflictCueKeys: [],
    };
  }

  // Live DB reliability revalidation (never rely solely on preloaded STOP_ACTIVATED cache!)
  const liveMemory = await retrieveContextMemories(client, {
    orderId: order.id,
    route,
    currentProgressM: proj.progressM,
  });

  const candidates: Array<OrchestratedCue & { skipIfAlreadyPassed?: boolean }> = [];
  const suppressedConflictCueKeys: string[] = [];

  // 1. Stop activation orientation cue (near start of route)
  candidates.push({
    cueKey: `lifecycle:start:${order.id}`,
    orderId: order.id,
    priority: 30,
    category: 'STOP_ORIENTATION',
    source: 'BASELINE_ROUTING',
    provenance: ['BASELINE_ROUTING'],
    language: lang,
    spokenText: renderMultilingualGuidance({ kind: 'STOP_ORIENTATION', lang }),
    triggerStartM: 0,
    expiresAtProgressM: Math.min(35, route.totalLengthM),
    ttlMs: 12000,
  });

  // 2. Build baseline route turn cues from connected route steps
  const baselineTurnCues: Array<{
    cueKey: string;
    maneuverProgressM: number;
    actionType: 'TURN_RIGHT' | 'TURN_LEFT' | 'GO_STRAIGHT' | 'U_TURN';
    incomingSegmentId: string;
    outgoingSegmentId: string;
    roadName: string;
  }> = [];

  for (let i = 0; i < route.steps.length - 1; i += 1) {
    const curStep = route.steps[i];
    const nextStep = route.steps[i + 1];
    const action = baselineActionBetweenSteps(curStep.bearingDeg, nextStep.bearingDeg);
    if (action !== 'GO_STRAIGHT') {
      baselineTurnCues.push({
        cueKey: `baseline:turn:${curStep.segmentId}->${nextStep.segmentId}`,
        maneuverProgressM: curStep.endProgressM,
        actionType: action,
        incomingSegmentId: curStep.segmentId,
        outgoingSegmentId: nextStep.segmentId,
        roadName: nextStep.roadName,
      });
    }
  }

  // 3. Fuse baseline turns with live non-conflicting rider memory cues (Clarification 5)
  const fusedLandmarkIds = new Set<string>();
  const fusedBaselineKeys = new Set<string>();

  for (const rc of liveMemory.routeCues) {
    const instrKey = `route_instr:${rc.instructionId}`;

    if (rc.conflictWarning || !rc.eligibleForDefinitiveGuidance) {
      // Suppress definitive turn/landmark instruction when conflicting; emit conservative caution once
      await client.query(
        `INSERT INTO session_announced_cues (order_id, cue_key, outcome, progress_m, cue_source)
         VALUES ($1, $2, 'SUPPRESSED_CONFLICT', $3, 'RIDER_MEMORY')
         ON CONFLICT (order_id, cue_key) DO UPDATE SET outcome = 'SUPPRESSED_CONFLICT', updated_at = now()`,
        [order.id, instrKey, proj.progressM]
      );
      suppressedConflictCueKeys.push(instrKey);

      candidates.push({
        cueKey: `conflict_caution:${rc.instructionId}`,
        orderId: order.id,
        priority: 100,
        category: 'CONFLICT_CAUTION',
        source: 'RIDER_MEMORY',
        provenance: ['RIDER_MEMORY'],
        language: lang,
        spokenText: renderMultilingualGuidance({ kind: 'CONFLICT_CAUTION', lang }),
        triggerStartM: rc.announcementProgressM,
        expiresAtProgressM: rc.maneuverProgressM + 15,
        ttlMs: 15000,
      });
      continue;
    }

    if (rc.actionType === 'TURN_RIGHT' || rc.actionType === 'TURN_LEFT' || rc.actionType === 'GO_STRAIGHT') {
      const matchingBase = baselineTurnCues.find(
        (b) =>
          b.incomingSegmentId === rc.incomingSegmentId &&
          b.outgoingSegmentId === rc.outgoingSegmentId &&
          b.actionType === rc.actionType
      );

      if (matchingBase) {
        fusedBaselineKeys.add(matchingBase.cueKey);
        if (rc.landmarkId) fusedLandmarkIds.add(rc.landmarkId);

        const distAhead = Math.max(10, Math.round(rc.maneuverProgressM - rc.announcementProgressM));
        candidates.push({
          cueKey: `fused:${rc.instructionId}`,
          orderId: order.id,
          priority: 90,
          category: 'IMMINENT_TURN',
          source: 'FUSED',
          provenance: ['BASELINE_ROUTING', 'RIDER_MEMORY'],
          language: lang,
          spokenText: rc.landmarkName
            ? renderMultilingualGuidance({
                kind: 'FUSED_LANDMARK_TURN',
                lang,
                landmarkName: rc.landmarkName,
                actionType: rc.actionType,
                roadName: matchingBase.roadName,
                distanceM: distAhead,
              })
            : renderMultilingualGuidance({
                kind: 'ROUTE_TURN',
                lang,
                actionType: rc.actionType,
                roadName: matchingBase.roadName,
                distanceM: distAhead,
              }),
          triggerStartM: rc.announcementProgressM,
          expiresAtProgressM: rc.maneuverProgressM + 15,
          ttlMs: 20000,
          landmarkName: rc.landmarkName,
          actionType: rc.actionType,
          roadName: matchingBase.roadName,
        });
        continue;
      }

      candidates.push({
        cueKey: instrKey,
        orderId: order.id,
        priority: 90,
        category: 'IMMINENT_TURN',
        source: 'RIDER_MEMORY',
        provenance: ['RIDER_MEMORY'],
        language: lang,
        spokenText: renderMultilingualGuidance({
          kind: rc.landmarkName ? 'FUSED_LANDMARK_TURN' : 'ROUTE_TURN',
          lang,
          landmarkName: rc.landmarkName,
          actionType: rc.actionType,
          distanceM: Math.max(10, Math.round(rc.maneuverProgressM - rc.announcementProgressM)),
        }),
        triggerStartM: rc.announcementProgressM,
        expiresAtProgressM: rc.maneuverProgressM + 15,
        ttlMs: 20000,
        landmarkName: rc.landmarkName,
        actionType: rc.actionType,
      });
    }
  }

  // Standalone reusable landmark cues (not already fused with an imminent turn at the same spot)
  for (const rc of liveMemory.routeCues) {
    if (rc.actionType !== 'LANDMARK_PASS' && rc.actionType !== 'LANDMARK_NOTE') continue;
    if (rc.conflictWarning || !rc.eligibleForDefinitiveGuidance) continue;
    if (rc.landmarkId && fusedLandmarkIds.has(rc.landmarkId)) continue;

    candidates.push({
      cueKey: `route_instr:${rc.instructionId}`,
      orderId: order.id,
      priority: 60,
      category: 'LANDMARK_PASS',
      source: 'RIDER_MEMORY',
      provenance: ['RIDER_MEMORY'],
      language: lang,
      spokenText: renderMultilingualGuidance({
        kind: 'LANDMARK_PASS',
        lang,
        landmarkName: rc.landmarkName,
        distanceM: Math.max(10, Math.round((rc.landmarkProgressM ?? rc.maneuverProgressM) - rc.announcementProgressM)),
      }),
      triggerStartM: rc.announcementProgressM,
      expiresAtProgressM: (rc.landmarkProgressM ?? rc.maneuverProgressM) + 15,
      ttlMs: 18000,
      landmarkName: rc.landmarkName,
    });
  }

  // Remaining unfused baseline route turn cues
  for (const base of baselineTurnCues) {
    if (fusedBaselineKeys.has(base.cueKey)) continue;
    candidates.push({
      cueKey: base.cueKey,
      orderId: order.id,
      priority: 50,
      category: 'BASELINE_ROUTE_CUE',
      source: 'BASELINE_ROUTING',
      provenance: ['BASELINE_ROUTING'],
      language: lang,
      spokenText: renderMultilingualGuidance({
        kind: 'ROUTE_TURN',
        lang,
        actionType: base.actionType,
        roadName: base.roadName,
        distanceM: 45,
      }),
      triggerStartM: Math.max(0, base.maneuverProgressM - 45),
      expiresAtProgressM: base.maneuverProgressM + 15,
      ttlMs: 18000,
      actionType: base.actionType,
      roadName: base.roadName,
    });
  }

  // 4. Final-approach building entrance & unit access cues BEFORE DESTINATION_ARRIVED
  if (!liveMemory.destinationMemoryBlocked && (liveMemory.buildingEntrance || liveMemory.destinationCues.length > 0)) {
    const conflictingDest = liveMemory.destinationCues.some((d) => d.conflictWarning);
    const entranceObs = liveMemory.destinationCues.find(
      (d) => d.observationScope === 'ENTRANCE' && d.eligibleForDefinitiveGuidance
    );
    const unitObs = liveMemory.destinationCues.find(
      (d) => d.observationScope === 'UNIT' && d.eligibleForDefinitiveGuidance
    );

    if (conflictingDest) {
      const confKey = `dest_conflict:${order.id}`;
      suppressedConflictCueKeys.push(confKey);
      candidates.push({
        cueKey: confKey,
        orderId: order.id,
        priority: 100,
        category: 'CONFLICT_CAUTION',
        source: 'RIDER_MEMORY',
        provenance: ['RIDER_MEMORY'],
        language: lang,
        spokenText: renderMultilingualGuidance({ kind: 'CONFLICT_CAUTION', lang }),
        triggerStartM: liveMemory.finalApproachStartM,
        expiresAtProgressM: route.totalLengthM + 25,
        ttlMs: 25000,
      });
    } else if (entranceObs || liveMemory.buildingEntrance) {
      const desc =
        (entranceObs?.semanticPayload?.accessNote as string | undefined) ??
        liveMemory.buildingEntrance?.description ??
        'verified building entrance';
      const unitNote = (unitObs?.semanticPayload?.accessNote as string | undefined) ?? null;

      candidates.push({
        cueKey: `dest_entrance:${order.id}`,
        orderId: order.id,
        priority: 80,
        category: 'FINAL_APPROACH_ENTRANCE',
        source: 'RIDER_MEMORY',
        provenance: ['RIDER_MEMORY'],
        language: lang,
        spokenText: renderMultilingualGuidance({
          kind: 'FINAL_APPROACH_ENTRANCE',
          lang,
          entranceDesc: desc,
          unitNote,
        }),
        triggerStartM: liveMemory.finalApproachStartM,
        expiresAtProgressM: route.totalLengthM + 25,
        ttlMs: 25000,
      });
    }
  }

  // 5. Arrival cue if order status reached DESTINATION_ARRIVED
  if (order.status === 'DESTINATION_ARRIVED') {
    candidates.push({
      cueKey: `lifecycle:arrived:${order.id}`,
      orderId: order.id,
      priority: 40,
      category: 'DESTINATION_ARRIVED',
      source: 'BASELINE_ROUTING',
      provenance: ['BASELINE_ROUTING'],
      language: lang,
      spokenText: renderMultilingualGuidance({ kind: 'DESTINATION_ARRIVED', lang }),
      triggerStartM: 0,
      expiresAtProgressM: route.totalLengthM + 50,
      ttlMs: 15000,
    });
  }

  // 6. Threshold crossing + Large GPS Jump Stale Suppression + Deduplication
  const eligibleCues: OrchestratedCue[] = [];
  const suppressedStaleCueKeys: string[] = [];

  for (const cue of candidates) {
    const existingOutcome = cueStateMap.get(cue.cueKey);
    if (existingOutcome && TERMINAL_OUTCOMES.has(existingOutcome)) {
      continue;
    }

    if (proj.progressM > cue.expiresAtProgressM) {
      // Rider jumped clean past this cue's active window -> suppress stale cue permanently
      await client.query(
        `INSERT INTO session_announced_cues (order_id, cue_key, outcome, progress_m, spoken_text, language_used, cue_source)
         VALUES ($1, $2, 'SKIPPED_STALE', $3, $4, $5, $6)
         ON CONFLICT (order_id, cue_key) DO UPDATE SET outcome = 'SKIPPED_STALE', updated_at = now()`,
        [order.id, cue.cueKey, proj.progressM, cue.spokenText, lang, cue.source]
      );
      suppressedStaleCueKeys.push(cue.cueKey);
      continue;
    }

    if (proj.progressM >= cue.triggerStartM && proj.progressM <= cue.expiresAtProgressM) {
      await client.query(
        `INSERT INTO session_announced_cues (order_id, cue_key, outcome, progress_m, spoken_text, language_used, cue_source)
         VALUES ($1, $2, 'ELIGIBLE', $3, $4, $5, $6)
         ON CONFLICT (order_id, cue_key) DO NOTHING`,
        [order.id, cue.cueKey, proj.progressM, cue.spokenText, lang, cue.source]
      );
      eligibleCues.push(cue);
    }
  }

  eligibleCues.sort((a, b) => b.priority - a.priority || a.expiresAtProgressM - b.expiresAtProgressM);

  return {
    orderId: order.id,
    partnerId: input.partnerId,
    orderStatus: order.status,
    safetyState,
    navState: 'ON_ROUTE',
    routeProgressM: proj.progressM,
    distanceToRouteM: proj.distanceToRouteM,
    jitterToleranceM,
    activeSegmentId: proj.activeStep?.segmentId ?? null,
    inFinalApproach: liveMemory.inFinalApproach,
    contextEpoch: currentEpoch,
    eligibleCues,
    suppressedStaleCueKeys,
    suppressedConflictCueKeys,
  };
}

export async function acknowledgeCuePlaybackLifecycle(
  client: PoolClient,
  input: {
    orderId: string;
    cueKey: string;
    outcome:
      | 'QUEUED'
      | 'PLAYING'
      | 'SPOKEN'
      | 'FAILED'
      | 'CANCELLED'
      | 'TEXT_ONLY'
      | 'BLOCKED_AUTOPLAY'
      | 'EXPIRED';
    progressM: number;
    failureReason?: string | null;
    expectedEpoch?: number;
  }
): Promise<{ skippedStale: boolean }> {
  if (input.expectedEpoch !== undefined) {
    const chk = await client.query<{ context_epoch: string; active_order_id: string | null }>(
      `SELECT ps.active_order_id, COALESCE(ps.context_epoch, 1)::text AS context_epoch
       FROM delivery_orders o
       JOIN partner_sessions ps ON ps.partner_id = o.partner_id
       WHERE o.id = $1`,
      [input.orderId]
    );
    const row = chk.rows[0];
    if (!row || Number(row.context_epoch) !== input.expectedEpoch || row.active_order_id !== input.orderId) {
      return { skippedStale: true };
    }
  }

  await client.query(
    `INSERT INTO session_announced_cues (order_id, cue_key, outcome, progress_m, failure_reason, updated_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (order_id, cue_key)
     DO UPDATE SET outcome = EXCLUDED.outcome,
                   progress_m = EXCLUDED.progress_m,
                   failure_reason = COALESCE(EXCLUDED.failure_reason, session_announced_cues.failure_reason),
                   updated_at = now()`,
    [input.orderId, input.cueKey, input.outcome, input.progressM, input.failureReason ?? null]
  );
  return { skippedStale: false };
}
