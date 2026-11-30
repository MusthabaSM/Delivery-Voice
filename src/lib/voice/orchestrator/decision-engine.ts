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

export type CuePriority = 100 | 95 | 90 | 80 | 60 | 50 | 45 | 40 | 30;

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
    | 'CONTINUE_STRAIGHT'
    | 'STOP_ORIENTATION'
    | 'DESTINATION_ARRIVED'
    | 'OFF_ROUTE_REASSESS';
  source: CueSource;
  provenance: CueSource[];
  language: SupportedVoiceLanguage;
  spokenText: string;
  triggerStartM: number;
  expiresAtProgressM: number;
  maneuverProgressM?: number | null;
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
  reconciledSeek?: boolean;
  eligibleCues: OrchestratedCue[];
  suppressedStaleCueKeys: string[];
  suppressedConflictCueKeys: string[];
}

export interface ProactiveLeadParams {
  groundSpeedMps: number;
  advanceLeadM: number;
  immediateLeadM: number;
  latencyMarginM: number;
}

/**
 * Computes speed- and synthesis-latency-aware lead distances so turn warnings trigger
 * early enough at 0.5x, 1x, 2x, and 4x without firing after a maneuver is passed.
 */
export function computeProactiveLeadParams(params: {
  speedKmh: number;
  simSpeedMultiplier?: 0.5 | 1 | 2 | 4;
  isSeek?: boolean;
}): ProactiveLeadParams {
  const groundSpeedMps = params.simSpeedMultiplier
    ? 10 * params.simSpeedMultiplier
    : Math.max(9, params.speedKmh / 3.6);
  const advanceLeadM = Math.max(55, Math.min(180, Math.round(groundSpeedMps * 4.2)));
  const immediateLeadM = Math.max(20, Math.min(48, Math.round(groundSpeedMps * 1.6)));
  // Minimum distance before maneuver needed for TTS latency + speech clarity during active playback
  const latencyMarginM = params.isSeek ? 1 : Math.round(groundSpeedMps * 0.85);
  return {
    groundSpeedMps,
    advanceLeadM,
    immediateLeadM,
    latencyMarginM,
  };
}

function computeStraightStretchAhead(
  route: ComputedRoute,
  progressM: number
): {
  stepIdx: number;
  roadName: string;
  stretchStartM: number;
  stretchEndM: number;
  remainingStraightM: number;
  justExitedTurn: boolean;
} | null {
  if (route.steps.length === 0) return null;

  let stepIdx = route.steps.length - 1;
  for (let i = 0; i < route.steps.length; i += 1) {
    if (progressM <= route.steps[i].endProgressM || i === route.steps.length - 1) {
      stepIdx = i;
      break;
    }
  }

  let stretchEndIdx = stepIdx;
  while (stretchEndIdx < route.steps.length - 1) {
    const action = baselineActionBetweenSteps(
      route.steps[stretchEndIdx].bearingDeg,
      route.steps[stretchEndIdx + 1].bearingDeg
    );
    if (action !== 'GO_STRAIGHT') break;
    stretchEndIdx += 1;
  }

  const curStep = route.steps[stepIdx];
  const stretchEndM = route.steps[stretchEndIdx].endProgressM;
  const remainingStraightM = Math.max(0, Math.round(stretchEndM - progressM));
  const justExitedTurn =
    stepIdx > 0 &&
    baselineActionBetweenSteps(route.steps[stepIdx - 1].bearingDeg, curStep.bearingDeg) !==
      'GO_STRAIGHT';

  return {
    stepIdx,
    roadName: curStep.roadName,
    stretchStartM: curStep.startProgressM,
    stretchEndM,
    remainingStraightM,
    justExitedTurn,
  };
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
    simSpeedMultiplier?: 0.5 | 1 | 2 | 4;
    isSeek?: boolean;
    seekProgressM?: number;
    interactionReason?: 'PLAYBACK' | 'SEEK' | 'RESUME' | 'START';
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
    route_progress_m: number | null;
  }>(
    `SELECT active_order_id, COALESCE(context_epoch, 1)::text AS context_epoch, route_progress_m
     FROM partner_sessions
     WHERE partner_id = $1
     FOR UPDATE`,
    [input.partnerId]
  );
  const currentEpoch = Number(sessRes.rows[0]?.context_epoch ?? 1);
  const previousProgressM = Number(sessRes.rows[0]?.route_progress_m ?? 0);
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

  const activeProgressM =
    input.isSeek && !isOffRoute && typeof input.seekProgressM === 'number'
      ? Number(Math.max(0, Math.min(route.totalLengthM, input.seekProgressM)).toFixed(2))
      : proj.progressM;

  const jumpedBackward = activeProgressM + 8 < previousProgressM;
  const reconciledSeek = Boolean(input.isSeek || jumpedBackward);

  let effectiveEpoch = currentEpoch;
  if (reconciledSeek) {
    const epochBump = await client.query<{ context_epoch: string }>(
      `UPDATE partner_sessions
       SET context_epoch = COALESCE(context_epoch, 1) + 1, updated_at = now()
       WHERE partner_id = $1
       RETURNING context_epoch::text`,
      [input.partnerId]
    );
    effectiveEpoch = Number(epochBump.rows[0]?.context_epoch ?? currentEpoch + 1);
  }

  await updatePartnerSessionState(client, {
    partnerId: input.partnerId,
    safetyState,
    speedKmh: input.speedKmh,
    lat: input.lat,
    lng: input.lng,
    bearingDeg: proj.activeStep?.bearingDeg ?? 0,
    segmentId: proj.activeStep?.segmentId ?? null,
    routeProgressM: activeProgressM,
  });

  await client.query(
    `UPDATE partner_sessions SET last_nav_state = $2, current_accuracy_m = $3 WHERE partner_id = $1`,
    [input.partnerId, isOffRoute ? 'OFF_ROUTE' : 'ON_ROUTE', input.accuracyM]
  );

  // Load existing session cue states (stale in-flight QUEUED/PLAYING states older than 12s never permanently mute cues)
  const existingCuesRes = await client.query<{
    cue_key: string;
    outcome: string;
    is_recent_inflight: boolean;
  }>(
    `SELECT cue_key, outcome,
            (outcome IN ('QUEUED', 'PLAYING') AND updated_at > now() - interval '12 seconds') AS is_recent_inflight
     FROM session_announced_cues
     WHERE order_id = $1`,
    [order.id]
  );
  const cueStateMap = new Map(existingCuesRes.rows.map((r) => [r.cue_key, r.outcome]));
  const activeInflightCues = new Set(
    existingCuesRes.rows.filter((r) => r.is_recent_inflight).map((r) => r.cue_key)
  );

  const TERMINAL_OUTCOMES = new Set(['SPOKEN', 'SKIPPED_STALE', 'SUPPRESSED_CONFLICT']);

  if (isOffRoute) {
    const offRouteKey = `nav:off_route:${order.id}:${Math.round(activeProgressM / 50)}`;
    if (reconciledSeek) {
      await client.query(
        `DELETE FROM session_announced_cues WHERE order_id = $1 AND cue_key LIKE 'nav:off_route:%' AND outcome <> 'SUPPRESSED_CONFLICT'`,
        [order.id]
      );
      cueStateMap.delete(offRouteKey);
      activeInflightCues.delete(offRouteKey);
    }
    const eligibleCues: OrchestratedCue[] = [];
    const offOutcome = cueStateMap.get(offRouteKey);
    if (!((offOutcome && TERMINAL_OUTCOMES.has(offOutcome)) || activeInflightCues.has(offRouteKey))) {
      const text = renderMultilingualGuidance({ kind: 'OFF_ROUTE_REASSESS', lang });
      await client.query(
        `INSERT INTO session_announced_cues (order_id, cue_key, outcome, progress_m, spoken_text, language_used, cue_source)
         VALUES ($1, $2, 'ELIGIBLE', $3, $4, $5, 'BASELINE_ROUTING')
         ON CONFLICT (order_id, cue_key) DO NOTHING`,
        [order.id, offRouteKey, activeProgressM, text, lang]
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
      routeProgressM: activeProgressM,
      distanceToRouteM: proj.distanceToRouteM,
      jitterToleranceM,
      activeSegmentId: null,
      inFinalApproach: false,
      contextEpoch: effectiveEpoch,
      reconciledSeek,
      eligibleCues,
      suppressedStaleCueKeys: [],
      suppressedConflictCueKeys: [],
    };
  }

  // Live DB reliability revalidation (never rely solely on preloaded STOP_ACTIVATED cache!)
  const liveMemory = await retrieveContextMemories(client, {
    orderId: order.id,
    route,
    currentProgressM: activeProgressM,
  });

  const lead = computeProactiveLeadParams({
    speedKmh: input.speedKmh,
    simSpeedMultiplier: input.simSpeedMultiplier,
    isSeek: reconciledSeek,
  });
  const straightStretch = computeStraightStretchAhead(route, activeProgressM);

  const candidates: Array<OrchestratedCue & { skipIfAlreadyPassed?: boolean }> = [];
  const suppressedConflictCueKeys: string[] = [];

  // 1. Build baseline route turn cues from connected route steps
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

  // 2. Fuse baseline turns with live non-conflicting rider memory cues (Clarification 5)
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
        [order.id, instrKey, activeProgressM]
      );
      suppressedConflictCueKeys.push(instrKey);

      const triggerStart = Math.max(
        0,
        Math.min(rc.announcementProgressM, rc.maneuverProgressM - lead.advanceLeadM)
      );
      candidates.push({
        cueKey: `conflict_caution:${rc.instructionId}`,
        orderId: order.id,
        priority: 100,
        category: 'CONFLICT_CAUTION',
        source: 'RIDER_MEMORY',
        provenance: ['RIDER_MEMORY'],
        language: lang,
        landmarkName: rc.landmarkName ?? null,
        spokenText: renderMultilingualGuidance({
          kind: 'CONFLICT_CAUTION',
          lang,
          landmarkName: rc.landmarkName ?? null,
        }),
        triggerStartM: triggerStart,
        expiresAtProgressM: Math.max(triggerStart + 1, rc.maneuverProgressM + 10),
        ttlMs: 15000,
      });
      continue;
    }

    if (rc.actionType === 'TURN_RIGHT' || rc.actionType === 'TURN_LEFT' || rc.actionType === 'U_TURN' || rc.actionType === 'GO_STRAIGHT') {
      const matchingBase = baselineTurnCues.find(
        (b) =>
          b.incomingSegmentId === rc.incomingSegmentId &&
          b.outgoingSegmentId === rc.outgoingSegmentId &&
          b.actionType === rc.actionType
      );

      const targetManeuverM = matchingBase?.maneuverProgressM ?? rc.maneuverProgressM;
      const baseLead = Math.max(25, Math.round(targetManeuverM - rc.announcementProgressM));
      const effectiveTriggerM = Math.max(
        0,
        Math.min(rc.announcementProgressM, targetManeuverM - Math.max(baseLead, lead.advanceLeadM))
      );
      // Never allow an upcoming turn to announce AFTER the junction has been crossed
      const expiresAtM = Math.max(effectiveTriggerM + 1, targetManeuverM - 1);
      const liveDistM = Math.max(5, Math.round(targetManeuverM - activeProgressM));

      if (matchingBase) {
        fusedBaselineKeys.add(matchingBase.cueKey);
        if (rc.landmarkId) fusedLandmarkIds.add(rc.landmarkId);

        const advanceKey = `fused:${rc.instructionId}`;
        const advanceText = rc.landmarkName
          ? renderMultilingualGuidance({
              kind: 'FUSED_LANDMARK_TURN',
              lang,
              landmarkName: rc.landmarkName,
              actionType: rc.actionType,
              roadName: matchingBase.roadName,
              distanceM: liveDistM,
            })
          : renderMultilingualGuidance({
              kind: 'ROUTE_TURN',
              lang,
              actionType: rc.actionType,
              roadName: matchingBase.roadName,
              distanceM: liveDistM,
            });

        if (
          reconciledSeek ||
          (input.simSpeedMultiplier ?? 1) < 2 ||
          targetManeuverM - activeProgressM >= lead.latencyMarginM
        ) {
          candidates.push({
            cueKey: advanceKey,
            orderId: order.id,
            priority: 90,
            category: 'IMMINENT_TURN',
            source: 'FUSED',
            provenance: ['BASELINE_ROUTING', 'RIDER_MEMORY'],
            language: lang,
            spokenText: advanceText,
            triggerStartM: effectiveTriggerM,
            expiresAtProgressM: expiresAtM,
            maneuverProgressM: targetManeuverM,
            ttlMs: 18000,
            landmarkName: rc.landmarkName,
            actionType: rc.actionType,
            roadName: matchingBase.roadName,
          });
        }

        // Concise short immediate-turn reminder when advance notice already fired well upstream
        if (!reconciledSeek && cueStateMap.get(advanceKey) === 'SPOKEN') {
          const immTriggerM = Math.max(effectiveTriggerM + 15, targetManeuverM - lead.immediateLeadM);
          if (
            immTriggerM < expiresAtM &&
            targetManeuverM - activeProgressM >= Math.max(6, lead.latencyMarginM)
          ) {
            candidates.push({
              cueKey: `immediate:${advanceKey}`,
              orderId: order.id,
              priority: 95,
              category: 'IMMINENT_TURN',
              source: 'FUSED',
              provenance: ['BASELINE_ROUTING', 'RIDER_MEMORY'],
              language: lang,
              spokenText: renderMultilingualGuidance({
                kind: 'IMMEDIATE_TURN',
                lang,
                landmarkName: rc.landmarkName,
                actionType: rc.actionType,
                roadName: matchingBase.roadName,
              }),
              triggerStartM: immTriggerM,
              expiresAtProgressM: expiresAtM,
              maneuverProgressM: targetManeuverM,
              ttlMs: 8000,
              landmarkName: rc.landmarkName,
              actionType: rc.actionType,
              roadName: matchingBase.roadName,
            });
          }
        }
        continue;
      }

      if (
        reconciledSeek ||
        (input.simSpeedMultiplier ?? 1) < 2 ||
        targetManeuverM - activeProgressM >= lead.latencyMarginM
      ) {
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
            distanceM: liveDistM,
          }),
          triggerStartM: effectiveTriggerM,
          expiresAtProgressM: expiresAtM,
          maneuverProgressM: targetManeuverM,
          ttlMs: 18000,
          landmarkName: rc.landmarkName,
          actionType: rc.actionType,
        });
      }
    }
  }

  // Standalone reusable landmark cues (not already fused with an imminent turn at the same spot)
  for (const rc of liveMemory.routeCues) {
    if (rc.actionType !== 'LANDMARK_PASS' && rc.actionType !== 'LANDMARK_NOTE') continue;
    if (rc.conflictWarning || !rc.eligibleForDefinitiveGuidance) continue;
    if (rc.landmarkId && fusedLandmarkIds.has(rc.landmarkId)) continue;

    const targetLmM = rc.landmarkProgressM ?? rc.maneuverProgressM;
    const effectiveLmTriggerM = Math.max(
      0,
      Math.min(rc.announcementProgressM, targetLmM - Math.max(30, lead.advanceLeadM))
    );
    const liveLmDistM = Math.max(5, Math.round(targetLmM - activeProgressM));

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
        distanceM: liveLmDistM,
      }),
      triggerStartM: effectiveLmTriggerM,
      expiresAtProgressM: Math.max(effectiveLmTriggerM + 1, targetLmM + 8),
      ttlMs: 16000,
      landmarkName: rc.landmarkName,
    });
  }

  // Remaining unfused baseline route turn cues (speed-aware + dynamic distance, never past maneuver)
  for (const base of baselineTurnCues) {
    if (fusedBaselineKeys.has(base.cueKey)) continue;
    const effectiveTriggerM = Math.max(0, base.maneuverProgressM - lead.advanceLeadM);
    const expiresAtM = Math.max(effectiveTriggerM + 1, base.maneuverProgressM - 1);
    const liveDistM = Math.max(5, Math.round(base.maneuverProgressM - activeProgressM));

    if (
      reconciledSeek ||
      (input.simSpeedMultiplier ?? 1) < 2 ||
      base.maneuverProgressM - activeProgressM >= lead.latencyMarginM
    ) {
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
          distanceM: liveDistM,
        }),
        triggerStartM: effectiveTriggerM,
        expiresAtProgressM: expiresAtM,
        maneuverProgressM: base.maneuverProgressM,
        ttlMs: 16000,
        actionType: base.actionType,
        roadName: base.roadName,
      });
    }

    if (!reconciledSeek && cueStateMap.get(base.cueKey) === 'SPOKEN') {
      const immTriggerM = Math.max(effectiveTriggerM + 15, base.maneuverProgressM - lead.immediateLeadM);
      if (
        immTriggerM < expiresAtM &&
        base.maneuverProgressM - activeProgressM >= Math.max(6, lead.latencyMarginM)
      ) {
        candidates.push({
          cueKey: `immediate:${base.cueKey}`,
          orderId: order.id,
          priority: 95,
          category: 'IMMINENT_TURN',
          source: 'BASELINE_ROUTING',
          provenance: ['BASELINE_ROUTING'],
          language: lang,
          spokenText: renderMultilingualGuidance({
            kind: 'IMMEDIATE_TURN',
            lang,
            actionType: base.actionType,
            roadName: base.roadName,
          }),
          triggerStartM: immTriggerM,
          expiresAtProgressM: expiresAtM,
          maneuverProgressM: base.maneuverProgressM,
          ttlMs: 8000,
          actionType: base.actionType,
          roadName: base.roadName,
        });
      }
    }
  }

  // 3. Straight-road confirmation (start, post-turn straight stretch, or explicit seek/resume on straight stretch)
  if (order.status === 'STOP_ACTIVATED' && straightStretch) {
    const straightLm = liveMemory.routeCues.find(
      (rc) =>
        rc.actionType === 'LANDMARK_PASS' &&
        !rc.conflictWarning &&
        rc.eligibleForDefinitiveGuidance &&
        (rc.landmarkProgressM ?? rc.maneuverProgressM) >= activeProgressM + 5 &&
        (rc.landmarkProgressM ?? rc.maneuverProgressM) <= straightStretch.stretchEndM - 5
    );
    const hasStraightStart = activeProgressM <= 25 && straightStretch.remainingStraightM >= 55;
    if (hasStraightStart) {
      const startExpM = Math.min(35, Math.max(5, straightStretch.stretchEndM - 15));
      candidates.push({
        cueKey: `straight:start:${order.id}`,
        orderId: order.id,
        priority: 45,
        category: 'CONTINUE_STRAIGHT',
        source: 'BASELINE_ROUTING',
        provenance: ['BASELINE_ROUTING'],
        language: lang,
        spokenText: renderMultilingualGuidance({
          kind: 'CONTINUE_STRAIGHT',
          lang,
          roadName: straightStretch.roadName,
          distanceM: straightStretch.remainingStraightM,
          landmarkName: straightLm?.landmarkName ?? null,
        }),
        triggerStartM: 0,
        expiresAtProgressM: startExpM,
        ttlMs: 10000,
        roadName: straightStretch.roadName,
      });
    } else if (straightStretch.justExitedTurn && straightStretch.remainingStraightM >= 45) {
      const segTrigger = straightStretch.stretchStartM + 2;
      const segExpire = Math.min(
        straightStretch.stretchStartM + 35,
        Math.max(segTrigger + 5, straightStretch.stretchEndM - 15)
      );
      if (segExpire > segTrigger) {
        candidates.push({
          cueKey: `straight:after_turn:${route.steps[straightStretch.stepIdx]?.segmentId ?? straightStretch.stepIdx}`,
          orderId: order.id,
          priority: 45,
          category: 'CONTINUE_STRAIGHT',
          source: 'BASELINE_ROUTING',
          provenance: ['BASELINE_ROUTING'],
          language: lang,
          spokenText: renderMultilingualGuidance({
            kind: 'CONTINUE_STRAIGHT',
            lang,
            roadName: straightStretch.roadName,
            distanceM: straightStretch.remainingStraightM,
            landmarkName: straightLm?.landmarkName ?? null,
          }),
          triggerStartM: segTrigger,
          expiresAtProgressM: segExpire,
          ttlMs: 10000,
          roadName: straightStretch.roadName,
        });
      }
    }

    // Fallback start orientation only if no straight start or imminent turn owns [0..25m]
    if (!hasStraightStart && activeProgressM < 20 && route.totalLengthM > 15) {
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
        expiresAtProgressM: Math.min(25, route.totalLengthM),
        ttlMs: 10000,
      });
    }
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
      const conflictDestCue = liveMemory.destinationCues.find((d) => d.conflictWarning);
      const destNearby = conflictDestCue?.semanticPayload?.nearbyLandmark as string | undefined;
      const conflictLandmarkLabel =
        liveMemory.resolvedBuildingName
          ? `${liveMemory.resolvedBuildingName} entrance`
          : destNearby || liveMemory.buildingEntrance?.buildingName || 'Destination entrance';

      candidates.push({
        cueKey: confKey,
        orderId: order.id,
        priority: 100,
        category: 'CONFLICT_CAUTION',
        source: 'RIDER_MEMORY',
        provenance: ['RIDER_MEMORY'],
        language: lang,
        landmarkName: conflictLandmarkLabel,
        spokenText: renderMultilingualGuidance({
          kind: 'CONFLICT_CAUTION',
          lang,
          landmarkName: conflictLandmarkLabel,
        }),
        triggerStartM: liveMemory.finalApproachStartM,
        expiresAtProgressM: route.totalLengthM + 25,
        ttlMs: 25000,
      });
    } else if (entranceObs || liveMemory.buildingEntrance) {
      const payload = entranceObs?.semanticPayload ?? {};
      const desc =
        (payload.accessNote as string | undefined) ??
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
          visualDetails: entranceObs
            ? {
                houseColour: (payload.houseColour as string | null | undefined) ?? null,
                gateColour: (payload.gateColour as string | null | undefined) ?? null,
                buildingType: (payload.buildingType as string | null | undefined) ?? null,
                floorsCount: (payload.floorsCount as number | null | undefined) ?? null,
                nearbyLandmark: (payload.nearbyLandmark as string | null | undefined) ?? null,
                landmarkRelation: (payload.landmarkRelation as string | null | undefined) ?? null,
                side: (payload.side as string | null | undefined) ?? null,
                otherFeatures: Array.isArray(payload.otherFeatures)
                  ? (payload.otherFeatures as string[])
                  : [],
                unverified: entranceObs.reliabilityState === 'UNVERIFIED',
              }
            : null,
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

  // 6. On explicit seek or backward movement: reconcile cue state selectively so cues at/ahead of
  // the new position are re-eligible without replaying skipped cues behind the rider.
  if (reconciledSeek) {
    const keysToReset = new Set(
      candidates
        .filter((c) => activeProgressM <= c.expiresAtProgressM)
        .map((c) => c.cueKey)
    );
    for (const k of Array.from(keysToReset)) {
      keysToReset.add(`immediate:${k}`);
    }
    const keyArr = Array.from(keysToReset);

    if (keyArr.length > 0 || activeProgressM < 20) {
      await client.query(
        `DELETE FROM session_announced_cues
         WHERE order_id = $1
           AND (cue_key = ANY($2::text[]) OR cue_key LIKE 'straight:after_turn:%')
           AND outcome <> 'SUPPRESSED_CONFLICT'`,
        [order.id, keyArr]
      );
      for (const [k, out] of Array.from(cueStateMap.entries())) {
        if (out !== 'SUPPRESSED_CONFLICT' && (keysToReset.has(k) || k.startsWith('straight:after_turn:'))) {
          cueStateMap.delete(k);
          activeInflightCues.delete(k);
        }
      }
    }
  }

  // 7. Threshold crossing + Large GPS Jump Stale Suppression + Deduplication
  const eligibleCues: OrchestratedCue[] = [];
  const suppressedStaleCueKeys: string[] = [];

  for (const cue of candidates) {
    const existingOutcome = cueStateMap.get(cue.cueKey);
    if ((existingOutcome && TERMINAL_OUTCOMES.has(existingOutcome)) || activeInflightCues.has(cue.cueKey)) {
      continue;
    }

    if (activeProgressM > cue.expiresAtProgressM) {
      // Rider moved past this cue's active window -> suppress stale cue without speaking passed maneuvers
      await client.query(
        `INSERT INTO session_announced_cues (order_id, cue_key, outcome, progress_m, spoken_text, language_used, cue_source)
         VALUES ($1, $2, 'SKIPPED_STALE', $3, $4, $5, $6)
         ON CONFLICT (order_id, cue_key) DO UPDATE SET outcome = 'SKIPPED_STALE', progress_m = EXCLUDED.progress_m, updated_at = now()`,
        [order.id, cue.cueKey, activeProgressM, cue.spokenText, lang, cue.source]
      );
      suppressedStaleCueKeys.push(cue.cueKey);
      continue;
    }

    if (activeProgressM >= cue.triggerStartM && activeProgressM <= cue.expiresAtProgressM) {
      await client.query(
        `INSERT INTO session_announced_cues (order_id, cue_key, outcome, progress_m, spoken_text, language_used, cue_source)
         VALUES ($1, $2, 'ELIGIBLE', $3, $4, $5, $6)
         ON CONFLICT (order_id, cue_key) DO NOTHING`,
        [order.id, cue.cueKey, activeProgressM, cue.spokenText, lang, cue.source]
      );
      eligibleCues.push(cue);
    }
  }

  // On explicit seek / resume where no higher-priority guidance is currently eligible on this stretch,
  // provide concise straight-road / current-road confirmation so manual seeks always feel responsive.
  const hasActionableCue = eligibleCues.some((c) => c.priority >= 45);
  if (
    !hasActionableCue &&
    order.status === 'STOP_ACTIVATED' &&
    straightStretch &&
    (reconciledSeek || input.interactionReason === 'RESUME')
  ) {
    const seekCueKey = `straight:seek:${order.id}:${effectiveEpoch}:${Math.round(activeProgressM)}`;
    const text = renderMultilingualGuidance({
      kind: 'CONTINUE_STRAIGHT',
      lang,
      roadName: straightStretch.roadName,
      distanceM: Math.max(15, straightStretch.remainingStraightM),
    });
    eligibleCues.push({
      cueKey: seekCueKey,
      orderId: order.id,
      priority: 45,
      category: 'CONTINUE_STRAIGHT',
      source: 'BASELINE_ROUTING',
      provenance: ['BASELINE_ROUTING'],
      language: lang,
      spokenText: text,
      triggerStartM: Math.max(0, activeProgressM - 5),
      expiresAtProgressM: Math.min(route.totalLengthM + 10, activeProgressM + 35),
      ttlMs: 10000,
      roadName: straightStretch.roadName,
    });
  }

  eligibleCues.sort((a, b) => b.priority - a.priority || a.expiresAtProgressM - b.expiresAtProgressM);

  return {
    orderId: order.id,
    partnerId: input.partnerId,
    orderStatus: order.status,
    safetyState,
    navState: 'ON_ROUTE',
    routeProgressM: activeProgressM,
    distanceToRouteM: proj.distanceToRouteM,
    jitterToleranceM,
    activeSegmentId: proj.activeStep?.segmentId ?? null,
    inFinalApproach: liveMemory.inFinalApproach,
    contextEpoch: effectiveEpoch,
    reconciledSeek,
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
     DO UPDATE SET outcome = CASE
                     WHEN EXCLUDED.outcome IN ('QUEUED', 'PLAYING')
                      AND session_announced_cues.outcome IN (
                        'SPOKEN', 'SKIPPED_STALE', 'SUPPRESSED_CONFLICT',
                        'CANCELLED', 'FAILED', 'BLOCKED_AUTOPLAY', 'TEXT_ONLY', 'EXPIRED'
                      )
                     THEN session_announced_cues.outcome
                     ELSE EXCLUDED.outcome
                   END,
                   progress_m = EXCLUDED.progress_m,
                   failure_reason = COALESCE(EXCLUDED.failure_reason, session_announced_cues.failure_reason),
                   updated_at = now()`,
    [input.orderId, input.cueKey, input.outcome, input.progressM, input.failureReason ?? null]
  );
  return { skippedStale: false };
}
