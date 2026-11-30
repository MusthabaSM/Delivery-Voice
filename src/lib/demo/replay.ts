import type { PoolClient } from 'pg';
import {
  applyLifecycleEvent,
  fetchOrderById,
  type OrderRecord,
  type OrderStatus,
} from '@/lib/delivery/lifecycle';
import { verifyDemoReplayPermission } from '@/lib/demo/reset-guard';
import { retrieveContextMemories } from '@/lib/geo/retrieval/context-retrieval';
import { interpolatePositionAtProgress } from '@/lib/sim/gps-simulator';
import { invalidateOpenCaptureSessions } from '@/lib/voice/capture-session';

export class DemoReplayError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'DemoReplayError';
    this.statusCode = statusCode;
  }
}

export interface RestartDeliveryResult {
  ok: true;
  mode: 'RESTART_DELIVERY';
  previousStatus: OrderStatus;
  restoredStatus: 'ASSIGNED';
  contextEpoch: number;
  order: OrderRecord;
}

export interface ReplayFinalApproachResult {
  ok: true;
  mode: 'REPLAY_FINAL_APPROACH';
  previousStatus: OrderStatus;
  restoredStatus: 'STOP_ACTIVATED';
  progressM: number;
  remainingRouteM: number;
  totalLengthM: number;
  contextEpoch: number;
  order: OrderRecord;
}

interface LockedReplayOrderRow {
  id: string;
  partner_id: string;
  status: OrderStatus;
  pickup_lat: number;
  pickup_lng: number;
}

async function assertDemoReplayAllowed(client: PoolClient): Promise<void> {
  const guard = await verifyDemoReplayPermission(client);
  if (!guard.allowed) {
    throw new DemoReplayError(guard.reason, 403);
  }
}

async function prepareDemoOrderForReplay(
  client: PoolClient,
  orderId: string,
  reason: string
): Promise<LockedReplayOrderRow> {
  await assertDemoReplayAllowed(client);

  const orderRes = await client.query<LockedReplayOrderRow>(
    `SELECT
       id,
       partner_id,
       status,
       ST_Y(pickup_geog::geometry) AS pickup_lat,
       ST_X(pickup_geog::geometry) AS pickup_lng
     FROM delivery_orders
     WHERE id = $1
     FOR UPDATE`,
    [orderId]
  );

  if ((orderRes.rowCount ?? 0) === 0) {
    throw new DemoReplayError(`Order ${orderId} not found.`, 404);
  }

  const orderRow = orderRes.rows[0];

  // Clear spoken/announced cue locks ONLY for this delivery order so shared knowledge remains intact
  await client.query(`DELETE FROM session_announced_cues WHERE order_id = $1`, [orderId]);

  // Discard any temporary voice capture session held by this partner before replay
  await invalidateOpenCaptureSessions(client, orderRow.partner_id, reason);

  // Release any other active stop held by the same partner so demo replay never hits unique active-stop conflict
  await client.query(
    `UPDATE delivery_orders
     SET
       status = 'ASSIGNED',
       last_progress_m = 0,
       route_json = NULL,
       preloaded_memory_json = NULL,
       updated_at = now()
     WHERE partner_id = $1
       AND id <> $2
       AND status IN ('STOP_ACTIVATED', 'DESTINATION_ARRIVED')`,
    [orderRow.partner_id, orderId]
  );

  // Restore target order to initial assignable state while preserving partner, destination, and shared knowledge
  await client.query(
    `UPDATE delivery_orders
     SET
       status = 'ASSIGNED',
       last_progress_m = 0,
       route_json = NULL,
       preloaded_memory_json = NULL,
       updated_at = now()
     WHERE id = $1`,
    [orderId]
  );

  return orderRow;
}

async function syncPartnerSessionForReplay(
  client: PoolClient,
  input: {
    partnerId: string;
    activeOrderId: string | null;
    safetyState: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
    speedKmh: number;
    lat: number;
    lng: number;
    bearingDeg: number;
    segmentId: string | null;
    routeProgressM: number;
  }
): Promise<number> {
  const res = await client.query<{ context_epoch: string }>(
    `INSERT INTO partner_sessions (
       partner_id,
       active_order_id,
       safety_state,
       speed_kmh,
       current_geog,
       current_bearing_deg,
       current_segment_id,
       route_progress_m,
       parked_since,
       context_epoch,
       updated_at
     )
     VALUES (
       $1,
       $2,
       $3,
       $4::double precision,
       ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography,
       $7::double precision,
       $8::text,
       $9::double precision,
       NULL,
       (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))::bigint,
       now()
     )
     ON CONFLICT (partner_id) DO UPDATE SET
       active_order_id = $2,
       safety_state = $3,
       speed_kmh = $4::double precision,
       current_geog = ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography,
       current_bearing_deg = $7::double precision,
       current_segment_id = $8::text,
       route_progress_m = $9::double precision,
       parked_since = NULL,
       context_epoch = GREATEST(
         COALESCE(partner_sessions.context_epoch, 0) + 1,
         (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))::bigint
       ),
       updated_at = now()
     RETURNING context_epoch::text`,
    [
      input.partnerId,
      input.activeOrderId,
      input.safetyState,
      input.speedKmh,
      input.lng,
      input.lat,
      input.bearingDeg,
      input.segmentId,
      input.routeProgressM,
    ]
  );

  return Number(res.rows[0]?.context_epoch ?? Date.now());
}

async function logDemoLifecycleEvent(
  client: PoolClient,
  input: {
    orderId: string;
    eventType: 'DEMO_RESTART_DELIVERY' | 'DEMO_REPLAY_FINAL_APPROACH';
    previousStatus: OrderStatus;
    newStatus: OrderStatus;
    payload: Record<string, unknown>;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO delivery_lifecycle_events (order_id, event_type, previous_status, new_status, payload_json)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [
      input.orderId,
      input.eventType,
      input.previousStatus,
      input.newStatus,
      JSON.stringify(input.payload),
    ]
  );
}

/**
 * Restart a selected delivery from any lifecycle state back to its initial ASSIGNED state
 * while preserving the delivery partner, destination, preferred language, and all shared knowledge.
 */
export async function restartDemoDelivery(
  client: PoolClient,
  input: { orderId: string }
): Promise<RestartDeliveryResult> {
  const orderRow = await prepareDemoOrderForReplay(
    client,
    input.orderId,
    'Demo Restart Delivery executed'
  );

  const contextEpoch = await syncPartnerSessionForReplay(client, {
    partnerId: orderRow.partner_id,
    activeOrderId: null,
    safetyState: 'MOVING',
    speedKmh: 0,
    lat: orderRow.pickup_lat,
    lng: orderRow.pickup_lng,
    bearingDeg: 0,
    segmentId: null,
    routeProgressM: 0,
  });

  await logDemoLifecycleEvent(client, {
    orderId: orderRow.id,
    eventType: 'DEMO_RESTART_DELIVERY',
    previousStatus: orderRow.status,
    newStatus: 'ASSIGNED',
    payload: {
      demoMode: true,
      partnerId: orderRow.partner_id,
      sharedKnowledgePreserved: true,
      contextEpoch,
    },
  });

  const order = await fetchOrderById(client, orderRow.id);
  if (!order) {
    throw new DemoReplayError(`Order ${orderRow.id} disappeared after restart.`, 500);
  }

  return {
    ok: true,
    mode: 'RESTART_DELIVERY',
    previousStatus: orderRow.status,
    restoredStatus: 'ASSIGNED',
    contextEpoch,
    order,
  };
}

/**
 * Restore an order (even from DESTINATION_ARRIVED / DELIVERY_COMPLETED / FAILED / CANCELLED)
 * into active navigation (STOP_ACTIVATED) approximately 100m before the destination entrance
 * so cue announcements, GPS playback, and arrival can be replayed cleanly.
 */
export async function replayFinalApproach(
  client: PoolClient,
  input: { orderId: string; metersBeforeDestination?: number }
): Promise<ReplayFinalApproachResult> {
  const orderRow = await prepareDemoOrderForReplay(
    client,
    input.orderId,
    'Demo Replay Final Approach executed'
  );

  // Activate stop through canonical lifecycle routing + shared memory retrieval
  const activatedOrder = await applyLifecycleEvent(client, {
    orderId: orderRow.id,
    eventType: 'STOP_ACTIVATED',
    payload: { demoReplayFinalApproach: true },
  });

  const route = activatedOrder.route;
  if (!route || route.totalLengthM <= 0) {
    throw new DemoReplayError(`Could not compute route for order ${orderRow.id}.`, 500);
  }

  const requestedOffset = Math.max(10, Math.min(400, input.metersBeforeDestination ?? 100));
  const targetProgressM =
    route.totalLengthM > requestedOffset
      ? Math.round((route.totalLengthM - requestedOffset) * 10) / 10
      : Math.max(0, Math.round(route.totalLengthM * 0.5 * 10) / 10);

  const interpolated = interpolatePositionAtProgress(route, targetProgressM);

  const refreshedMemory = await retrieveContextMemories(client, {
    orderId: orderRow.id,
    route,
    currentProgressM: targetProgressM,
  });

  await client.query(
    `UPDATE delivery_orders
     SET
       last_progress_m = $2,
       preloaded_memory_json = $3::jsonb,
       updated_at = now()
     WHERE id = $1`,
    [orderRow.id, targetProgressM, JSON.stringify(refreshedMemory)]
  );

  const contextEpoch = await syncPartnerSessionForReplay(client, {
    partnerId: orderRow.partner_id,
    activeOrderId: orderRow.id,
    safetyState: 'MOVING',
    speedKmh: 20,
    lat: interpolated.lat,
    lng: interpolated.lng,
    bearingDeg: interpolated.bearingDeg,
    segmentId: interpolated.segmentId,
    routeProgressM: targetProgressM,
  });

  await logDemoLifecycleEvent(client, {
    orderId: orderRow.id,
    eventType: 'DEMO_REPLAY_FINAL_APPROACH',
    previousStatus: orderRow.status,
    newStatus: 'STOP_ACTIVATED',
    payload: {
      demoMode: true,
      partnerId: orderRow.partner_id,
      targetProgressM,
      remainingRouteM: interpolated.remainingRouteM,
      totalLengthM: route.totalLengthM,
      sharedKnowledgePreserved: true,
      contextEpoch,
    },
  });

  const order = await fetchOrderById(client, orderRow.id);
  if (!order) {
    throw new DemoReplayError(`Order ${orderRow.id} disappeared after replay setup.`, 500);
  }

  return {
    ok: true,
    mode: 'REPLAY_FINAL_APPROACH',
    previousStatus: orderRow.status,
    restoredStatus: 'STOP_ACTIVATED',
    progressM: targetProgressM,
    remainingRouteM: interpolated.remainingRouteM,
    totalLengthM: route.totalLengthM,
    contextEpoch,
    order,
  };
}
