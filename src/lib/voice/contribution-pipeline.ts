import type { PoolClient } from 'pg';
import {
  signedTurnAngleDeg,
  type ComputedRoute,
  type RouteSegmentStep,
} from '@/lib/geo/routing/provider';
import {
  contributeSharedMemory,
  type StructuredDestinationObservationInput,
  type StructuredLandmarkInput,
  type StructuredRouteInstructionInput,
} from '@/lib/memory/contribution';
import { validateMemoryObservation } from '@/lib/memory/validation';
import {
  CAPTURE_DRIFT_CONFIG,
  validateCaptureSessionForCommit,
} from '@/lib/voice/capture-session';
import { renderMultilingualGuidance } from '@/lib/voice/guidance-renderer';
import { interpretVoiceTranscript, type NluModeOption } from '@/lib/voice/nlu/gemini-nlu';
import type {
  SemanticObservation,
  SupportedVoiceLanguage,
  VoiceInterpretationResult,
} from '@/lib/voice/semantic-contract';

export interface VoiceContributionCommitInput {
  captureId: string;
  partnerId: string;
  orderId: string;
  sourceType: 'WISPR_FLOW_DICTATION' | 'WEB_SPEECH_API' | 'SIMULATED_STRUCTURED_FIXTURE';
  rawTranscript: string;
  languageHint?: SupportedVoiceLanguage;
  nluMode?: NluModeOption;
  currentLat?: number;
  currentLng?: number;
  currentAccuracyM?: number;
  fetchImpl?: typeof fetch;
}

export interface VoiceContributionCommitResult {
  status: 'PERSISTED' | 'NEEDS_CLARIFICATION' | 'UNRESOLVED_SAVED';
  captureId: string;
  contributionId: string | null;
  deduplicated?: boolean;
  landmarkId: string | null;
  instructionIds: string[];
  destinationObservationIds: string[];
  validationIds: string[];
  interpretation: VoiceInterpretationResult;
  clarificationPrompt: string | null;
  confirmationText: string;
  confirmationLanguage: SupportedVoiceLanguage;
  driftCheck: { driftM: number; allowedDriftM: number };
}

function normalizeTurnMatch(
  maneuver: 'TURN_LEFT' | 'TURN_RIGHT' | 'GO_STRAIGHT' | 'U_TURN',
  inStep: RouteSegmentStep,
  outStep: RouteSegmentStep | undefined
): boolean {
  if (!outStep) return false;
  const angle = signedTurnAngleDeg(inStep.bearingDeg, outStep.bearingDeg);
  if (maneuver === 'TURN_RIGHT') return angle >= 30 && angle <= 150;
  if (maneuver === 'TURN_LEFT') return angle <= -30 && angle >= -150;
  if (maneuver === 'GO_STRAIGHT') return Math.abs(angle) <= 35;
  return Math.abs(angle) >= 150;
}

function interpolateUpstreamPoint(
  coords: [number, number][],
  targetEndCoord: [number, number],
  offsetM = 45
): { lat: number; lng: number } {
  const start = coords[0];
  const end = targetEndCoord;
  const originLat = start[1];
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos((originLat * Math.PI) / 180);
  const totalLen = Math.hypot((end[0] - start[0]) * mPerDegLng, (end[1] - start[1]) * mPerDegLat);
  const ratio = totalLen > 1 ? Math.max(0.05, Math.min(0.85, 1 - Math.min(offsetM, totalLen * 0.6) / totalLen)) : 0.25;
  return {
    lng: Number((start[0] + ratio * (end[0] - start[0])).toFixed(6)),
    lat: Number((start[1] + ratio * (end[1] - start[1])).toFixed(6)),
  };
}

export async function runVoiceContributionPipeline(
  client: PoolClient,
  input: VoiceContributionCommitInput
): Promise<VoiceContributionCommitResult> {
  // Step 1: Validate capture session, safety, freshness, active stop & accuracy-bounded drift
  const verified = await validateCaptureSessionForCommit(client, {
    captureId: input.captureId,
    partnerId: input.partnerId,
    orderId: input.orderId,
    currentLat: input.currentLat,
    currentLng: input.currentLng,
    currentAccuracyM: input.currentAccuracyM,
  });

  const cap = verified.capture;
  const route = verified.orderRoute;

  const partnerRes = await client.query<{ preferred_language: SupportedVoiceLanguage }>(
    `SELECT preferred_language FROM delivery_partners WHERE id = $1`,
    [input.partnerId]
  );
  const partnerLang: SupportedVoiceLanguage =
    input.languageHint ?? partnerRes.rows[0]?.preferred_language ?? 'en';

  // Step 2: Interpret transcript via configured NLU (Gemini + Zod + fallback OR deterministic keyless)
  const routeHint = route
    ? {
        activeSegments: route.steps.map((s) => `${s.segmentId} (${s.roadName})`),
        upcomingJunctions: route.steps.map((s) => s.toNodeId),
      }
    : undefined;

  const interpretation = await interpretVoiceTranscript({
    transcript: input.rawTranscript,
    mode: input.nluMode ?? 'auto',
    routeHint,
    fetchImpl: input.fetchImpl,
  });

  // Check if utterance is purely AMBIGUOUS, UNSUPPORTED, or REPEAT_INSTRUCTION
  const blockingObs = interpretation.observations.find(
    (o) => o.kind === 'AMBIGUOUS' || o.kind === 'UNSUPPORTED' || o.kind === 'REPEAT_INSTRUCTION'
  );
  const actionableObs = interpretation.observations.filter(
    (o) => o.kind !== 'AMBIGUOUS' && o.kind !== 'UNSUPPORTED' && o.kind !== 'REPEAT_INSTRUCTION'
  );

  if (actionableObs.length === 0) {
    const reason =
      blockingObs && 'reason' in blockingObs
        ? blockingObs.reason
        : 'Repeat/clarification command does not create new memory.';
    return {
      status: 'NEEDS_CLARIFICATION',
      captureId: cap.id,
      contributionId: null,
      landmarkId: null,
      instructionIds: [],
      destinationObservationIds: [],
      validationIds: [],
      interpretation,
      clarificationPrompt: reason,
      confirmationText: reason,
      confirmationLanguage: partnerLang,
      driftCheck: { driftM: verified.driftM, allowedDriftM: verified.allowedDriftM },
    };
  }

  // Step 3: Derive automatic geographical context from active route & capture snapshot (zero manual coords!)
  let landmarkInput: StructuredLandmarkInput | null = null;
  const routeInstructions: StructuredRouteInstructionInput[] = [];
  const destinationObservations: StructuredDestinationObservationInput[] = [];
  const validationRequests: Array<Extract<SemanticObservation, { kind: 'OBSERVATION_CONFIRMATION' | 'OBSERVATION_CORRECTION' }>> = [];
  let unresolvedReason: string | null = null;

  const activeStepIdx = route
    ? Math.max(
        0,
        route.steps.findIndex((s) => s.segmentId === cap.matched_segment_id)
      )
    : -1;
  const activeStep = route && activeStepIdx >= 0 ? route.steps[activeStepIdx] : undefined;
  const nextStep = route && activeStepIdx >= 0 ? route.steps[activeStepIdx + 1] : undefined;

  for (const obs of actionableObs) {
    if (obs.kind === 'PROXIMAL_LANDMARK') {
      if (verified.poorGpsAccuracy) {
        // Clarification 4: Poor GPS accuracy must NOT bind misleading coordinates!
        unresolvedReason = `GPS accuracy (${cap.capture_accuracy_m}m) exceeds ${CAPTURE_DRIFT_CONFIG.maxCertainAnchorAccuracyM}m threshold; saved as unresolved location.`;
        landmarkInput = {
          canonicalName: obs.canonicalEnglishName,
          category: obs.category,
          spatialBinding: 'REMOTE_UNBOUND',
          remoteOffsetHint: unresolvedReason,
        };
      } else {
        landmarkInput = {
          canonicalName: obs.canonicalEnglishName,
          category: obs.category,
          spatialBinding: 'PROXIMAL',
          anchorLat: cap.capture_lat,
          anchorLng: cap.capture_lng,
        };
        // Emit reusable LANDMARK_PASS instruction when on a valid route segment
        if (activeStep) {
          const upstreamAnnounce = interpolateUpstreamPoint(
            activeStep.coordinates,
            [cap.capture_lng, cap.capture_lat],
            40
          );
          routeInstructions.push({
            incomingSegmentId: activeStep.segmentId,
            outgoingSegmentId: null,
            traversalDirection: activeStep.traversalDirection,
            actionType: 'LANDMARK_PASS',
            relativeSide: obs.side === 'LEFT' || obs.side === 'RIGHT' ? obs.side : 'LEFT',
            travelBearingDeg: activeStep.bearingDeg,
            maneuverLat: cap.capture_lat,
            maneuverLng: cap.capture_lng,
            announcementLat: upstreamAnnounce.lat,
            announcementLng: upstreamAnnounce.lng,
            triggerOffsetM: 40,
            note: `Passing ${obs.canonicalEnglishName}`,
          });
        }
      }
    } else if (obs.kind === 'REMOTE_LANDMARK') {
      landmarkInput = {
        canonicalName: obs.canonicalEnglishName,
        category: obs.category,
        spatialBinding: 'REMOTE_UNBOUND',
        remoteOffsetHint: obs.remoteOffsetHint,
      };
      unresolvedReason = `Remote landmark (${obs.remoteOffsetHint}) stored without GPS binding.`;
    } else if (obs.kind === 'ROUTE_MANEUVER') {
      if (!activeStep || !route) {
        unresolvedReason = 'No active route context available for maneuver binding.';
        continue;
      }

      // Clarification 2: Validate interpreted maneuver against the ACTUAL active route & upcoming turn!
      const matchesActiveTurn = normalizeTurnMatch(obs.maneuver, activeStep, nextStep);
      if (!matchesActiveTurn || !nextStep) {
        return {
          status: 'NEEDS_CLARIFICATION',
          captureId: cap.id,
          contributionId: null,
          landmarkId: null,
          instructionIds: [],
          destinationObservationIds: [],
          validationIds: [],
          interpretation,
          clarificationPrompt: `Spoken maneuver (${obs.maneuver}) does not match the active route's upcoming turn at ${activeStep.toNodeId}. Please clarify.`,
          confirmationText: `Clarification needed: ${obs.maneuver} conflicts with active route geometry.`,
          confirmationLanguage: partnerLang,
          driftCheck: { driftM: verified.driftM, allowedDriftM: verified.allowedDriftM },
        };
      }

      const junctionCoord = activeStep.coordinates[activeStep.coordinates.length - 1];
      const announcePt = interpolateUpstreamPoint(activeStep.coordinates, junctionCoord, 45);
      const mappedAction =
        obs.maneuver === 'TURN_RIGHT'
          ? 'TURN_RIGHT'
          : obs.maneuver === 'TURN_LEFT'
            ? 'TURN_LEFT'
            : 'GO_STRAIGHT';

      routeInstructions.push({
        incomingSegmentId: activeStep.segmentId,
        outgoingSegmentId: nextStep.segmentId,
        traversalDirection: activeStep.traversalDirection,
        actionType: mappedAction,
        relativeSide: obs.maneuver === 'TURN_RIGHT' ? 'RIGHT' : obs.maneuver === 'TURN_LEFT' ? 'LEFT' : 'CENTER',
        travelBearingDeg: activeStep.bearingDeg,
        maneuverLat: junctionCoord[1],
        maneuverLng: junctionCoord[0],
        announcementLat: announcePt.lat,
        announcementLng: announcePt.lng,
        triggerOffsetM: 45,
        note: obs.linkedLandmarkName
          ? `${obs.maneuver} ${obs.landmarkRelation ?? 'AFTER'} ${obs.linkedLandmarkName}`
          : `${obs.maneuver} onto ${nextStep.roadName}`,
      });
    } else if (obs.kind === 'BUILDING_ENTRANCE') {
      destinationObservations.push({
        observationScope: 'ENTRANCE',
        entranceLat: cap.capture_lat,
        entranceLng: cap.capture_lng,
        houseColour: obs.houseColour ?? null,
        gateColour: obs.gateColour ?? null,
        buildingType: obs.buildingType ?? null,
        floorsCount: obs.floorsCount ?? null,
        nearbyLandmark: obs.nearbyLandmark ?? null,
        landmarkRelation: obs.landmarkRelation ?? null,
        side: obs.entranceSide ?? null,
        otherFeatures: obs.otherFeatures ?? [],
        originalObservation: obs.originalObservation ?? input.rawTranscript,
        accessNote: obs.accessNote,
      });
    } else if (obs.kind === 'UNIT_ACCESS') {
      destinationObservations.push({
        observationScope: 'UNIT',
        floorHint: obs.floorHint ?? null,
        accessNote: obs.accessNote,
      });
    } else if (obs.kind === 'OBSERVATION_CONFIRMATION' || obs.kind === 'OBSERVATION_CORRECTION') {
      validationRequests.push(obs);
    }
  }

  // Step 4: Transactional persistence into Phase 2 schema
  const persisted = await contributeSharedMemory(client, {
    partnerId: input.partnerId,
    orderId: input.orderId,
    sourceType: input.sourceType,
    rawTranscript: input.rawTranscript,
    language: partnerLang,
    idempotencyKey: `cap:${cap.id}`,
    captureSnapshot: {
      capturedAt: cap.started_at.toISOString(),
      lat: cap.capture_lat,
      lng: cap.capture_lng,
      accuracyM: cap.capture_accuracy_m,
      bearingDeg: cap.capture_bearing_deg,
      segmentId: cap.matched_segment_id,
      routeProgressM: cap.route_progress_m,
    },
    landmark: landmarkInput,
    routeInstructions,
    destinationObservations,
  });

  const nluLabel = interpretation.nluProvider;
  await client.query(
    `UPDATE voice_contributions
     SET capture_session_id = $2,
         nlu_provider = $3,
         fallback_used = $4,
         fallback_reason = $5,
         lisr_payload = $6::jsonb
     WHERE id = $1`,
    [
      persisted.contributionId,
      cap.id,
      nluLabel,
      interpretation.fallbackUsed,
      interpretation.fallbackReason,
      JSON.stringify(interpretation),
    ]
  );

  if (unresolvedReason && persisted.landmarkId) {
    await client.query(
      `UPDATE landmarks SET unresolved_reason = $2 WHERE id = $1`,
      [persisted.landmarkId, unresolvedReason]
    );
  }

  // Handle confirmations / corrections safely via memory_validations (no silent overwrite!)
  const validationIds: string[] = [];
  for (const v of validationRequests) {
    const verdict = v.kind === 'OBSERVATION_CONFIRMATION' ? 'CONFIRM' : 'CONFLICT';
    // Find latest active target on order's destination or active segment
    const destTarget = await client.query<{ id: string }>(
      `SELECT do_obs.id
       FROM destination_observations do_obs
       JOIN delivery_orders ord ON ord.resolved_address_id = do_obs.physical_address_id
       WHERE ord.id = $1 AND do_obs.reliability_state <> 'OUTDATED'
       ORDER BY do_obs.created_at DESC LIMIT 1`,
      [input.orderId]
    );
    if (destTarget.rowCount && destTarget.rows[0]) {
      const valRes = await validateMemoryObservation(client, {
        targetType: 'DESTINATION_OBSERVATION',
        targetId: destTarget.rows[0].id,
        validatorPartnerId: input.partnerId,
        verdict,
        notes: v.note,
        competingNote: verdict === 'CONFLICT' ? v.note : null,
      });
      validationIds.push(valRes.validationId);
    } else if (cap.matched_segment_id) {
      const lmTarget = await client.query<{ id: string }>(
        `SELECT ri.landmark_id AS id
         FROM route_instructions ri
         WHERE ri.incoming_segment_id = $1 AND ri.landmark_id IS NOT NULL
         ORDER BY ri.created_at DESC LIMIT 1`,
        [cap.matched_segment_id]
      );
      if (lmTarget.rowCount && lmTarget.rows[0]) {
        const valRes = await validateMemoryObservation(client, {
          targetType: 'LANDMARK',
          targetId: lmTarget.rows[0].id,
          validatorPartnerId: input.partnerId,
          verdict,
          notes: v.note,
        });
        validationIds.push(valRes.validationId);
      }
    }
  }

  // Mark capture session COMMITTED to prevent replay
  await client.query(
    `UPDATE voice_capture_sessions
     SET status = 'COMMITTED',
         committed_contribution_id = $2,
         updated_at = now()
     WHERE id = $1`,
    [cap.id, persisted.contributionId]
  );

  const summaryParts: string[] = [];
  if (landmarkInput) {
    summaryParts.push(
      landmarkInput.spatialBinding === 'REMOTE_UNBOUND'
        ? `${landmarkInput.canonicalName} (unresolved location)`
        : landmarkInput.canonicalName
    );
  }
  if (routeInstructions.some((r) => r.actionType !== 'LANDMARK_PASS')) {
    summaryParts.push(
      routeInstructions
        .filter((r) => r.actionType !== 'LANDMARK_PASS')
        .map((r) => r.actionType)
        .join(', ')
    );
  }
  if (destinationObservations.length > 0) {
    summaryParts.push(destinationObservations.map((d) => d.accessNote).join('; '));
  }
  if (validationIds.length > 0) {
    summaryParts.push(`${validationIds.length} memory validation(s)`);
  }

  const confirmationText = renderMultilingualGuidance({
    kind: 'CONTRIBUTION_SAVED',
    lang: partnerLang,
    savedSummary: summaryParts.join(' + ') || 'voice note',
  });

  return {
    status: unresolvedReason ? 'UNRESOLVED_SAVED' : 'PERSISTED',
    captureId: cap.id,
    contributionId: persisted.contributionId,
    deduplicated: persisted.deduplicated,
    landmarkId: persisted.landmarkId,
    instructionIds: persisted.instructionIds,
    destinationObservationIds: persisted.destinationObservationIds,
    validationIds,
    interpretation,
    clarificationPrompt: unresolvedReason,
    confirmationText,
    confirmationLanguage: partnerLang,
    driftCheck: { driftM: verified.driftM, allowedDriftM: verified.allowedDriftM },
  };
}
