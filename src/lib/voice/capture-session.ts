import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  haversineDistanceM,
  projectPointOntoRoute,
  type ComputedRoute,
} from '@/lib/geo/routing/provider';

export const CAPTURE_DRIFT_CONFIG = {
  minStationaryDriftM: 15,
  maxStationaryDriftM: 35,
  effectiveAccuracyCapM: 20, // Poor GPS (>20m) never inflates stationary drift tolerance
  maxCertainAnchorAccuracyM: 25, // Above 25m reported accuracy, proximal coordinate binding requires clarification/unresolved
  maxCaptureAgeSeconds: 120,
} as const;

export function computeAllowedStationaryDriftM(
  startAccuracyM: number,
  currentAccuracyM: number
): number {
  const effectiveAcc = Math.min(
    CAPTURE_DRIFT_CONFIG.effectiveAccuracyCapM,
    Math.max(startAccuracyM, currentAccuracyM)
  );
  return Number(
    Math.max(
      CAPTURE_DRIFT_CONFIG.minStationaryDriftM,
      Math.min(CAPTURE_DRIFT_CONFIG.maxStationaryDriftM, 1.5 * effectiveAcc)
    ).toFixed(2)
  );
}

export function computeRouteSignature(route: ComputedRoute | null, orderUpdatedAt: Date | string): string {
  const payload = JSON.stringify({
    steps: route?.steps.map((s) => `${s.segmentId}:${s.traversalDirection}`) ?? [],
    totalLengthM: route?.totalLengthM ?? 0,
    updatedAt: typeof orderUpdatedAt === 'string' ? orderUpdatedAt : orderUpdatedAt.toISOString(),
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

export class CaptureSessionError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface CaptureStartResult {
  captureId: string;
  partnerId: string;
  orderId: string;
  routeSignature: string;
  matchedSegmentId: string | null;
  routeProgressM: number;
  captureLat: number;
  captureLng: number;
  captureAccuracyM: number;
  captureBearingDeg: number;
  poorGpsAccuracyWarning: boolean;
  startedAt: string;
  expiresAt: string;
}

export async function startServerVoiceCapture(
  client: PoolClient,
  input: {
    partnerId: string;
    orderId: string;
    lat: number;
    lng: number;
    accuracyM: number;
    bearingDeg: number;
  }
): Promise<CaptureStartResult> {
  if (input.accuracyM <= 0 || input.accuracyM > 100) {
    throw new CaptureSessionError('Invalid GPS accuracy value.', 422);
  }

  const sessRes = await client.query<{
    safety_state: string;
    active_order_id: string | null;
  }>(
    `SELECT safety_state, active_order_id FROM partner_sessions WHERE partner_id = $1 FOR UPDATE`,
    [input.partnerId]
  );

  if (sessRes.rowCount === 0) {
    throw new CaptureSessionError(`Partner session for "${input.partnerId}" not found.`, 404);
  }
  const sess = sessRes.rows[0];
  if (sess.safety_state !== 'SAFELY_PARKED') {
    throw new CaptureSessionError(
      `Cannot start voice capture while safety_state is ${sess.safety_state}. Park safely first.`,
      403
    );
  }

  const orderRes = await client.query<{
    id: string;
    partner_id: string;
    status: string;
    route_json: ComputedRoute | null;
    updated_at: Date;
  }>(
    `SELECT id, partner_id, status, route_json, updated_at
     FROM delivery_orders
     WHERE id = $1 FOR UPDATE`,
    [input.orderId]
  );

  if (orderRes.rowCount === 0) {
    throw new CaptureSessionError(`Order "${input.orderId}" not found.`, 404);
  }
  const order = orderRes.rows[0];
  if (order.partner_id !== input.partnerId) {
    throw new CaptureSessionError('Order does not belong to this partner.', 403);
  }
  if (!['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(order.status)) {
    throw new CaptureSessionError(
      `Order status ${order.status} is not active (requires STOP_ACTIVATED or DESTINATION_ARRIVED).`,
      409
    );
  }
  if (sess.active_order_id !== order.id) {
    throw new CaptureSessionError('Order does not match partner active delivery stop.', 409);
  }

  // Invalidate any prior stale OPEN capture sessions for this partner
  await client.query(
    `UPDATE voice_capture_sessions
     SET status = 'INVALIDATED',
         invalidation_reason = 'Superseded by new voice capture session',
         updated_at = now()
     WHERE partner_id = $1 AND status = 'OPEN'`,
    [input.partnerId]
  );

  let matchedSegmentId: string | null = null;
  let routeProgressM = 0;
  let derivedBearing = input.bearingDeg;

  if (order.route_json && order.route_json.steps.length > 0) {
    const proj = projectPointOntoRoute(order.route_json, { lat: input.lat, lng: input.lng });
    matchedSegmentId = proj.activeStep?.segmentId ?? order.route_json.steps[0].segmentId;
    routeProgressM = proj.progressM;
    if (proj.activeStep) {
      derivedBearing = proj.activeStep.bearingDeg;
    }
  }

  const routeSignature = computeRouteSignature(order.route_json, order.updated_at);

  // Sync server session GPS at capture start
  await client.query(
    `UPDATE partner_sessions
     SET current_geog = ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
         current_accuracy_m = $4,
         current_bearing_deg = $5,
         current_segment_id = $6,
         route_progress_m = $7,
         updated_at = now()
     WHERE partner_id = $1`,
    [input.partnerId, input.lng, input.lat, input.accuracyM, derivedBearing, matchedSegmentId, routeProgressM]
  );

  const ins = await client.query<{
    id: string;
    started_at: Date;
    expires_at: Date;
  }>(
    `INSERT INTO voice_capture_sessions (
       partner_id, order_id, route_signature, capture_geog,
       capture_lat, capture_lng, capture_accuracy_m, capture_bearing_deg,
       matched_segment_id, route_progress_m, safety_state_at_start,
       status, expires_at
     )
     VALUES (
       $1, $2, $3, ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography,
       $6, $7, $8, $9,
       $10, $11, 'SAFELY_PARKED',
       'OPEN', now() + ($12 || ' seconds')::interval
     )
     RETURNING id, started_at, expires_at`,
    [
      input.partnerId,
      order.id,
      routeSignature,
      input.lng,
      input.lat,
      input.lat,
      input.lng,
      input.accuracyM,
      derivedBearing,
      matchedSegmentId,
      routeProgressM,
      String(CAPTURE_DRIFT_CONFIG.maxCaptureAgeSeconds),
    ]
  );

  return {
    captureId: ins.rows[0].id,
    partnerId: input.partnerId,
    orderId: order.id,
    routeSignature,
    matchedSegmentId,
    routeProgressM,
    captureLat: input.lat,
    captureLng: input.lng,
    captureAccuracyM: input.accuracyM,
    captureBearingDeg: derivedBearing,
    poorGpsAccuracyWarning: input.accuracyM > CAPTURE_DRIFT_CONFIG.maxCertainAnchorAccuracyM,
    startedAt: ins.rows[0].started_at.toISOString(),
    expiresAt: ins.rows[0].expires_at.toISOString(),
  };
}

/**
 * Permanently invalidates open capture sessions if rider leaves SAFELY_PARKED,
 * moves beyond drift bounds, switches/completes orders, or changes routes.
 */
export async function invalidateOpenCaptureSessions(
  client: PoolClient,
  partnerId: string,
  reason: string
): Promise<void> {
  await client.query(
    `UPDATE voice_capture_sessions
     SET status = 'INVALIDATED',
         invalidation_reason = $2,
         updated_at = now()
     WHERE partner_id = $1 AND status = 'OPEN'`,
    [partnerId, reason]
  );
}

/**
 * Validates that an OPEN capture session is still legally bound to the same parked rider,
 * active order, route version, freshness window, and accuracy-bounded stationary drift.
 */
export async function validateCaptureSessionForCommit(
  client: PoolClient,
  params: {
    captureId: string;
    partnerId: string;
    orderId: string;
    currentLat?: number;
    currentLng?: number;
    currentAccuracyM?: number;
  }
) {
  const capRes = await client.query<{
    id: string;
    partner_id: string;
    order_id: string;
    route_signature: string;
    capture_lat: number;
    capture_lng: number;
    capture_accuracy_m: number;
    capture_bearing_deg: number;
    matched_segment_id: string | null;
    route_progress_m: number;
    status: string;
    invalidation_reason: string | null;
    started_at: Date;
    expires_at: Date;
    expired_now: boolean;
  }>(
    `SELECT *, (now() > expires_at) AS expired_now
     FROM voice_capture_sessions
     WHERE id = $1
     FOR UPDATE`,
    [params.captureId]
  );

  if (capRes.rowCount === 0) {
    throw new CaptureSessionError(`Capture session "${params.captureId}" not found.`, 404);
  }
  const cap = capRes.rows[0];

  if (cap.partner_id !== params.partnerId || cap.order_id !== params.orderId) {
    throw new CaptureSessionError('Capture session does not match rider or order.', 403);
  }
  if (cap.status === 'COMMITTED') {
    throw new CaptureSessionError('Capture session was already committed (replay rejected).', 409);
  }
  if (cap.status === 'INVALIDATED') {
    throw new CaptureSessionError(
      `Capture session was invalidated (${cap.invalidation_reason ?? 'context changed'}); start a new capture while safely parked.`,
      409
    );
  }
  if (cap.status !== 'OPEN' || cap.expired_now) {
    await client.query(
      `UPDATE voice_capture_sessions SET status = 'EXPIRED', updated_at = now() WHERE id = $1`,
      [cap.id]
    );
    throw new CaptureSessionError('Capture session has expired; start a new capture.', 409);
  }

  // Re-verify live server session & active order
  const sessRes = await client.query<{
    safety_state: string;
    active_order_id: string | null;
    lng: number | null;
    lat: number | null;
    current_accuracy_m: number;
  }>(
    `SELECT safety_state, active_order_id, current_accuracy_m,
            ST_X(current_geog::geometry) AS lng, ST_Y(current_geog::geometry) AS lat
     FROM partner_sessions WHERE partner_id = $1 FOR UPDATE`,
    [params.partnerId]
  );
  const sess = sessRes.rows[0];
  if (!sess || sess.safety_state !== 'SAFELY_PARKED') {
    await invalidateOpenCaptureSessions(client, params.partnerId, `Safety state changed to ${sess?.safety_state ?? 'UNKNOWN'}`);
    throw new CaptureSessionError(
      `Capture invalidated: rider is currently ${sess?.safety_state ?? 'UNKNOWN'} (must remain SAFELY_PARKED).`,
      403
    );
  }
  if (sess.active_order_id !== params.orderId) {
    await invalidateOpenCaptureSessions(client, params.partnerId, 'Active order changed');
    throw new CaptureSessionError('Capture invalidated: active delivery stop changed.', 409);
  }

  const orderRes = await client.query<{
    status: string;
    route_json: ComputedRoute | null;
    updated_at: Date;
  }>(
    `SELECT status, route_json, updated_at FROM delivery_orders WHERE id = $1 FOR UPDATE`,
    [params.orderId]
  );
  const order = orderRes.rows[0];
  if (!order || !['STOP_ACTIVATED', 'DESTINATION_ARRIVED'].includes(order.status)) {
    await invalidateOpenCaptureSessions(client, params.partnerId, `Order transitioned to ${order?.status ?? 'UNKNOWN'}`);
    throw new CaptureSessionError('Capture invalidated: delivery order is no longer active.', 409);
  }

  const liveRouteSig = computeRouteSignature(order.route_json, order.updated_at);
  if (liveRouteSig !== cap.route_signature) {
    await invalidateOpenCaptureSessions(client, params.partnerId, 'Route changed mid-capture');
    throw new CaptureSessionError('Capture invalidated: active route changed mid-capture.', 409);
  }

  // Accuracy-aware drift validation (replacing static 150m tolerance)
  const checkLat = params.currentLat ?? sess.lat ?? cap.capture_lat;
  const checkLng = params.currentLng ?? sess.lng ?? cap.capture_lng;
  const checkAcc = params.currentAccuracyM ?? sess.current_accuracy_m ?? cap.capture_accuracy_m;
  const driftM = haversineDistanceM(
    { lat: cap.capture_lat, lng: cap.capture_lng },
    { lat: checkLat, lng: checkLng }
  );
  const allowedDriftM = computeAllowedStationaryDriftM(cap.capture_accuracy_m, checkAcc);
  if (driftM > allowedDriftM) {
    await invalidateOpenCaptureSessions(
      client,
      params.partnerId,
      `GPS drifted ${driftM.toFixed(1)}m (> allowed ${allowedDriftM}m)`
    );
    throw new CaptureSessionError(
      `Capture invalidated: GPS drifted ${driftM.toFixed(1)}m from capture start (accuracy-bounded limit ${allowedDriftM}m).`,
      409
    );
  }

  return {
    capture: cap,
    orderRoute: order.route_json,
    driftM: Number(driftM.toFixed(2)),
    allowedDriftM,
    poorGpsAccuracy:
      Math.max(cap.capture_accuracy_m, checkAcc) > CAPTURE_DRIFT_CONFIG.maxCertainAnchorAccuracyM,
  };
}
