import type { PoolClient } from 'pg';
import {
  createPhysicalAddressForOrder,
  persistCustomerPinAndAlias,
  resolveAddress,
  type AddressResolutionResult,
} from '@/lib/address/resolver';
import {
  retrieveContextMemories,
  type ContextRetrievalResult,
} from '@/lib/geo/retrieval/context-retrieval';
import {
  DemoRoadNetworkRoutingProvider,
  type ComputedRoute,
} from '@/lib/geo/routing/provider';
import { invalidateOpenCaptureSessions } from '@/lib/voice/capture-session';

export type DeliveryLifecycleEventType =
  | 'ORDER_ASSIGNED'
  | 'PICKUP_STARTED'
  | 'PICKUP_ARRIVED'
  | 'ITEM_COLLECTED'
  | 'STOP_ACTIVATED'
  | 'DESTINATION_ARRIVED'
  | 'DELIVERY_COMPLETED'
  | 'DELIVERY_FAILED'
  | 'ORDER_CANCELLED';

export type OrderStatus =
  | 'ASSIGNED'
  | 'PICKUP_STARTED'
  | 'PICKUP_ARRIVED'
  | 'ITEM_COLLECTED'
  | 'STOP_ACTIVATED'
  | 'DESTINATION_ARRIVED'
  | 'DELIVERY_COMPLETED'
  | 'DELIVERY_FAILED'
  | 'ORDER_CANCELLED';

export class LifecycleTransitionError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const VALID_TRANSITIONS: Record<
  Exclude<DeliveryLifecycleEventType, 'ORDER_ASSIGNED'>,
  OrderStatus[]
> = {
  PICKUP_STARTED: ['ASSIGNED'],
  PICKUP_ARRIVED: ['PICKUP_STARTED'],
  ITEM_COLLECTED: ['PICKUP_ARRIVED'],
  STOP_ACTIVATED: ['ASSIGNED', 'ITEM_COLLECTED'],
  DESTINATION_ARRIVED: ['STOP_ACTIVATED'],
  DELIVERY_COMPLETED: ['DESTINATION_ARRIVED'],
  DELIVERY_FAILED: ['STOP_ACTIVATED', 'DESTINATION_ARRIVED'],
  ORDER_CANCELLED: [
    'ASSIGNED',
    'PICKUP_STARTED',
    'PICKUP_ARRIVED',
    'ITEM_COLLECTED',
    'STOP_ACTIVATED',
    'DESTINATION_ARRIVED',
  ],
};

export interface OrderRecord {
  id: string;
  platformName: string;
  externalOrderId: string;
  partnerId: string;
  queuePosition: number;
  status: OrderStatus;
  pickupName: string;
  pickupCoords: { lat: number; lng: number };
  rawAddressText: string;
  rawUnitText: string | null;
  customerPinCoords: { lat: number; lng: number };
  resolvedAddressId: string | null;
  resolvedUnitId: string | null;
  resolutionConfidence: number | null;
  resolutionBand: string | null;
  resolutionExplanation: AddressResolutionResult | null;
  route: ComputedRoute | null;
  preloadedMemory: ContextRetrievalResult | null;
  lastProgressM: number;
}

export interface ExternalOrderAssignedInput {
  platformName: string;
  externalOrderId: string;
  partnerId: string;
  pickupName: string;
  pickupLat: number;
  pickupLng: number;
  rawAddressText: string;
  rawUnitText?: string | null;
  pinLat: number;
  pinLng: number;
  externalAddressKey?: string | null;
}

/**
 * Platform adapter converting external delivery order payloads into internal ORDER_ASSIGNED.
 */
export function adaptExternalOrderPayload(payload: ExternalOrderAssignedInput): ExternalOrderAssignedInput {
  return {
    ...payload,
    platformName: payload.platformName.trim().toLowerCase(),
    externalOrderId: payload.externalOrderId.trim(),
    rawAddressText: payload.rawAddressText.trim(),
    rawUnitText: payload.rawUnitText?.trim() || null,
  };
}

interface OrderQueryRow {
  id: string;
  platform_name: string;
  external_order_id: string;
  partner_id: string;
  queue_position: number;
  status: OrderStatus;
  pickup_name: string;
  pickup_lng: number;
  pickup_lat: number;
  raw_address_text: string;
  raw_unit_text: string | null;
  pin_lng: number;
  pin_lat: number;
  resolved_address_id: string | null;
  resolved_unit_id: string | null;
  resolution_confidence: number | null;
  resolution_band: string | null;
  resolution_explanation: AddressResolutionResult | null;
  route_json: ComputedRoute | null;
  preloaded_memory_json: ContextRetrievalResult | null;
  last_progress_m: number;
}

function mapOrderRow(r: OrderQueryRow): OrderRecord {
  return {
    id: r.id,
    platformName: r.platform_name,
    externalOrderId: r.external_order_id,
    partnerId: r.partner_id,
    queuePosition: r.queue_position,
    status: r.status,
    pickupName: r.pickup_name,
    pickupCoords: { lat: r.pickup_lat, lng: r.pickup_lng },
    rawAddressText: r.raw_address_text,
    rawUnitText: r.raw_unit_text,
    customerPinCoords: { lat: r.pin_lat, lng: r.pin_lng },
    resolvedAddressId: r.resolved_address_id,
    resolvedUnitId: r.resolved_unit_id,
    resolutionConfidence: r.resolution_confidence,
    resolutionBand: r.resolution_band,
    resolutionExplanation: r.resolution_explanation,
    route: r.route_json,
    preloadedMemory: r.preloaded_memory_json,
    lastProgressM: r.last_progress_m,
  };
}

export async function fetchOrderById(client: PoolClient, orderId: string): Promise<OrderRecord | null> {
  const res = await client.query<OrderQueryRow>(
    `SELECT
       id, platform_name, external_order_id, partner_id, queue_position, status,
       pickup_name,
       ST_X(pickup_geog::geometry) AS pickup_lng,
       ST_Y(pickup_geog::geometry) AS pickup_lat,
       raw_address_text, raw_unit_text,
       ST_X(customer_pin_geog::geometry) AS pin_lng,
       ST_Y(customer_pin_geog::geometry) AS pin_lat,
       resolved_address_id, resolved_unit_id,
       resolution_confidence, resolution_band, resolution_explanation,
       route_json, preloaded_memory_json, last_progress_m
     FROM delivery_orders
     WHERE id = $1`,
    [orderId]
  );
  return res.rows[0] ? mapOrderRow(res.rows[0]) : null;
}

export async function listDeliveriesAndSessions(client: PoolClient, partnerId?: string) {
  const ordersRes = await client.query<OrderQueryRow>(
    `SELECT
       id, platform_name, external_order_id, partner_id, queue_position, status,
       pickup_name,
       ST_X(pickup_geog::geometry) AS pickup_lng,
       ST_Y(pickup_geog::geometry) AS pickup_lat,
       raw_address_text, raw_unit_text,
       ST_X(customer_pin_geog::geometry) AS pin_lng,
       ST_Y(customer_pin_geog::geometry) AS pin_lat,
       resolved_address_id, resolved_unit_id,
       resolution_confidence, resolution_band, resolution_explanation,
       route_json, preloaded_memory_json, last_progress_m
     FROM delivery_orders
     WHERE ($1::text IS NULL OR partner_id = $1)
     ORDER BY partner_id ASC, queue_position ASC, created_at ASC`,
    [partnerId ?? null]
  );

  const sessionsRes = await client.query<{
    partner_id: string;
    display_name: string;
    preferred_language: string;
    active_order_id: string | null;
    safety_state: string;
    speed_kmh: number;
    lng: number | null;
    lat: number | null;
    route_progress_m: number;
    context_epoch: string;
  }>(
    `SELECT
       dp.id AS partner_id,
       dp.display_name,
       dp.preferred_language,
       ps.active_order_id,
       COALESCE(ps.safety_state, 'MOVING') AS safety_state,
       COALESCE(ps.speed_kmh, 0) AS speed_kmh,
       ST_X(ps.current_geog::geometry) AS lng,
       ST_Y(ps.current_geog::geometry) AS lat,
       COALESCE(ps.route_progress_m, 0) AS route_progress_m,
       COALESCE(ps.context_epoch, 1)::text AS context_epoch
     FROM delivery_partners dp
     LEFT JOIN partner_sessions ps ON ps.partner_id = dp.id
     WHERE ($1::text IS NULL OR dp.id = $1)
     ORDER BY dp.id ASC`,
    [partnerId ?? null]
  );

  return {
    orders: ordersRes.rows.map(mapOrderRow),
    sessions: sessionsRes.rows.map((r) => ({
      ...r,
      context_epoch: Number(r.context_epoch),
    })),
  };
}

export async function updatePartnerSessionState(
  client: PoolClient,
  input: {
    partnerId: string;
    safetyState: 'MOVING' | 'STOPPED_IN_TRAFFIC' | 'SAFELY_PARKED';
    speedKmh: number;
    lat?: number;
    lng?: number;
    bearingDeg?: number;
    segmentId?: string | null;
    routeProgressM?: number;
    preferredLanguage?: 'en' | 'ta' | 'hi' | 'tanglish' | 'hinglish';
  }
) {
  if (input.safetyState === 'SAFELY_PARKED' && input.speedKmh > 2) {
    throw new LifecycleTransitionError(
      'Cannot mark partner SAFELY_PARKED while speedKmh > 2.',
      422
    );
  }

  if (input.preferredLanguage) {
    await client.query(
      `UPDATE delivery_partners SET preferred_language = $2 WHERE id = $1`,
      [input.partnerId, input.preferredLanguage]
    );
  }

  const res = await client.query<{
    partner_id: string;
    active_order_id: string | null;
    safety_state: string;
    speed_kmh: number;
    route_progress_m: number;
    context_epoch: string;
  }>(
    `INSERT INTO partner_sessions (
       partner_id, safety_state, speed_kmh, current_geog, current_bearing_deg,
       current_segment_id, route_progress_m,
       parked_since, updated_at
     )
     VALUES (
       $1, $2, $3::double precision,
       CASE WHEN $4::double precision IS NOT NULL AND $5::double precision IS NOT NULL
            THEN ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography ELSE NULL END,
       COALESCE($6::double precision, 0), $7::text, COALESCE($8::double precision, 0),
       CASE WHEN $2 = 'SAFELY_PARKED' THEN now() ELSE NULL END,
       now()
     )
     ON CONFLICT (partner_id) DO UPDATE SET
       safety_state = EXCLUDED.safety_state,
       speed_kmh = EXCLUDED.speed_kmh,
       current_geog = COALESCE(EXCLUDED.current_geog, partner_sessions.current_geog),
       current_bearing_deg = COALESCE($6::double precision, partner_sessions.current_bearing_deg),
       current_segment_id = COALESCE($7::text, partner_sessions.current_segment_id),
       route_progress_m = COALESCE($8::double precision, partner_sessions.route_progress_m),
       parked_since = CASE
         WHEN EXCLUDED.safety_state = 'SAFELY_PARKED' THEN COALESCE(partner_sessions.parked_since, now())
         ELSE NULL
       END,
       updated_at = now()
     RETURNING partner_id, active_order_id, safety_state, speed_kmh, route_progress_m, context_epoch::text`,
    [
      input.partnerId,
      input.safetyState,
      input.speedKmh,
      input.lng ?? null,
      input.lat ?? null,
      input.bearingDeg ?? null,
      input.segmentId ?? null,
      input.routeProgressM ?? null,
    ]
  );

  if (input.safetyState !== 'SAFELY_PARKED') {
    await invalidateOpenCaptureSessions(
      client,
      input.partnerId,
      `Partner left SAFELY_PARKED (${input.safetyState})`
    );
  }

  return {
    ...res.rows[0],
    context_epoch: Number(res.rows[0]?.context_epoch ?? 1),
  };
}

export async function assignExternalOrder(
  client: PoolClient,
  rawPayload: ExternalOrderAssignedInput
): Promise<OrderRecord> {
  const payload = adaptExternalOrderPayload(rawPayload);

  // Never disrupt an active stop when assigning a new order
  const queueRes = await client.query<{ next_pos: number }>(
    `SELECT COALESCE(MAX(queue_position), 0) + 1 AS next_pos
     FROM delivery_orders WHERE partner_id = $1`,
    [payload.partnerId]
  );

  const resolution = await resolveAddress(client, {
    rawAddressText: payload.rawAddressText,
    unitText: payload.rawUnitText,
    pinLat: payload.pinLat,
    pinLng: payload.pinLng,
    platformName: payload.platformName,
    externalAddressKey: payload.externalAddressKey,
  });

  let resolvedAddressId = resolution.resolvedAddressId;
  let resolvedUnitId = resolution.resolvedUnitId;

  if (resolution.band === 'AUTO_MATCH' && resolvedAddressId) {
    await persistCustomerPinAndAlias(client, {
      physicalAddressId: resolvedAddressId,
      unitId: resolvedUnitId,
      externalOrderRef: payload.externalOrderId,
      platformName: payload.platformName,
      externalAddressKey: payload.externalAddressKey,
      rawAddressText: payload.rawAddressText,
      normalizedText: resolution.parsed.normalizedText,
      pinLat: payload.pinLat,
      pinLng: payload.pinLng,
    });
  } else if (resolution.band === 'NEW_ADDRESS' && resolution.parsed.houseNumber) {
    const created = await createPhysicalAddressForOrder(client, {
      parsed: resolution.parsed,
      unitText: payload.rawUnitText,
      platformName: payload.platformName,
      externalOrderRef: payload.externalOrderId,
      externalAddressKey: payload.externalAddressKey,
      pinLat: payload.pinLat,
      pinLng: payload.pinLng,
    });
    resolvedAddressId = created.physicalAddressId;
    resolvedUnitId = created.unitId;
  }

  let insertedId: string;
  try {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO delivery_orders (
         platform_name, external_order_id, partner_id, queue_position, status,
         pickup_name, pickup_geog, raw_address_text, raw_unit_text, customer_pin_geog,
         resolved_address_id, resolved_unit_id,
         resolution_confidence, resolution_band, resolution_explanation
       )
       VALUES (
         $1, $2, $3, $4, 'ASSIGNED',
         $5, ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography,
         $8, $9, ST_SetSRID(ST_MakePoint($10, $11), 4326)::geography,
         $12, $13, $14, $15, $16::jsonb
       )
       RETURNING id`,
      [
        payload.platformName,
        payload.externalOrderId,
        payload.partnerId,
        queueRes.rows[0].next_pos,
        payload.pickupName,
        payload.pickupLng,
        payload.pickupLat,
        payload.rawAddressText,
        payload.rawUnitText,
        payload.pinLng,
        payload.pinLat,
        resolvedAddressId,
        resolvedUnitId,
        resolution.score,
        resolution.band,
        JSON.stringify(resolution),
      ]
    );
    insertedId = ins.rows[0].id;
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      throw new LifecycleTransitionError(
        `Order ${payload.platformName}/${payload.externalOrderId} already exists.`,
        409
      );
    }
    throw err;
  }

  await client.query(
    `INSERT INTO delivery_lifecycle_events (order_id, event_type, previous_status, new_status, payload_json)
     VALUES ($1, 'ORDER_ASSIGNED', NULL, 'ASSIGNED', $2::jsonb)`,
    [insertedId, JSON.stringify({ resolutionBand: resolution.band, resolvedAddressId })]
  );

  const createdOrder = await fetchOrderById(client, insertedId);
  return createdOrder!;
}

export async function applyLifecycleEvent(
  client: PoolClient,
  input: {
    orderId: string;
    eventType: Exclude<DeliveryLifecycleEventType, 'ORDER_ASSIGNED'>;
    payload?: Record<string, unknown>;
  }
): Promise<OrderRecord> {
  const orderRes = await client.query<OrderQueryRow>(
    `SELECT
       id, platform_name, external_order_id, partner_id, queue_position, status,
       pickup_name,
       ST_X(pickup_geog::geometry) AS pickup_lng,
       ST_Y(pickup_geog::geometry) AS pickup_lat,
       raw_address_text, raw_unit_text,
       ST_X(customer_pin_geog::geometry) AS pin_lng,
       ST_Y(customer_pin_geog::geometry) AS pin_lat,
       resolved_address_id, resolved_unit_id,
       resolution_confidence, resolution_band, resolution_explanation,
       route_json, preloaded_memory_json, last_progress_m
     FROM delivery_orders
     WHERE id = $1
     FOR UPDATE`,
    [input.orderId]
  );

  if (orderRes.rowCount === 0) {
    throw new LifecycleTransitionError(`Order "${input.orderId}" not found.`, 404);
  }
  const order = orderRes.rows[0];
  const allowedFrom = VALID_TRANSITIONS[input.eventType];

  if (!allowedFrom || !allowedFrom.includes(order.status)) {
    throw new LifecycleTransitionError(
      `Invalid transition: cannot apply ${input.eventType} when order is in status ${order.status}.`,
      409
    );
  }

  let nextStatus: OrderStatus = order.status;
  let routeJson = order.route_json;
  let preloadedMemory = order.preloaded_memory_json;
  let resolvedAddressId = order.resolved_address_id;
  let resolvedUnitId = order.resolved_unit_id;
  let resolutionConfidence = order.resolution_confidence;
  let resolutionBand = order.resolution_band;
  let resolutionExplanation = order.resolution_explanation;

  switch (input.eventType) {
    case 'PICKUP_STARTED':
    case 'PICKUP_ARRIVED':
    case 'ITEM_COLLECTED':
    case 'DESTINATION_ARRIVED':
    case 'DELIVERY_COMPLETED':
    case 'DELIVERY_FAILED':
    case 'ORDER_CANCELLED':
      nextStatus = input.eventType;
      break;

    case 'STOP_ACTIVATED': {
      // Application-level lock + DB partial unique index enforcement
      const conflictRes = await client.query<{ id: string; external_order_id: string }>(
        `SELECT id, external_order_id
         FROM delivery_orders
         WHERE partner_id = $1 AND id <> $2 AND status IN ('STOP_ACTIVATED', 'DESTINATION_ARRIVED')
         FOR UPDATE`,
        [order.partner_id, order.id]
      );
      if (conflictRes.rowCount && conflictRes.rows[0]) {
        throw new LifecycleTransitionError(
          `Partner ${order.partner_id} already has active stop ${conflictRes.rows[0].external_order_id} (${conflictRes.rows[0].id}). Complete or cancel it first.`,
          409
        );
      }

      // Resolve address if not yet resolved (e.g., baseline orders)
      if (!resolvedAddressId || !resolutionBand) {
        const resResult = await resolveAddress(client, {
          rawAddressText: order.raw_address_text,
          unitText: order.raw_unit_text,
          pinLat: order.pin_lat,
          pinLng: order.pin_lng,
          platformName: order.platform_name,
        });
        resolutionBand = resResult.band;
        resolutionConfidence = resResult.score;
        resolutionExplanation = resResult;
        resolvedAddressId = resResult.resolvedAddressId;
        resolvedUnitId = resResult.resolvedUnitId;

        if (resResult.band === 'AUTO_MATCH' && resolvedAddressId) {
          await persistCustomerPinAndAlias(client, {
            physicalAddressId: resolvedAddressId,
            unitId: resolvedUnitId,
            externalOrderRef: order.external_order_id,
            platformName: order.platform_name,
            rawAddressText: order.raw_address_text,
            normalizedText: resResult.parsed.normalizedText,
            pinLat: order.pin_lat,
            pinLng: order.pin_lng,
          });
        } else if (resResult.band === 'NEW_ADDRESS' && resResult.parsed.houseNumber) {
          const created = await createPhysicalAddressForOrder(client, {
            parsed: resResult.parsed,
            unitText: order.raw_unit_text,
            platformName: order.platform_name,
            externalOrderRef: order.external_order_id,
            pinLat: order.pin_lat,
            pinLng: order.pin_lng,
          });
          resolvedAddressId = created.physicalAddressId;
          resolvedUnitId = created.unitId;
        }
      }

      // Determine destination target: use verified entrance when AUTO_MATCHed, else customer pin
      let destLat = order.pin_lat;
      let destLng = order.pin_lng;
      if (resolvedAddressId && resolutionBand !== 'NEEDS_CONFIRMATION') {
        const entRes = await client.query<{ lng: number | null; lat: number | null }>(
          `SELECT
             ST_X(building_entrance_geog::geometry) AS lng,
             ST_Y(building_entrance_geog::geometry) AS lat
           FROM physical_addresses WHERE id = $1`,
          [resolvedAddressId]
        );
        if (entRes.rows[0]?.lat != null && entRes.rows[0]?.lng != null) {
          destLat = entRes.rows[0].lat;
          destLng = entRes.rows[0].lng;
        }
      }

      const router = new DemoRoadNetworkRoutingProvider();
      routeJson = await router.computeRoute(
        client,
        { lat: order.pickup_lat, lng: order.pickup_lng },
        { lat: destLat, lng: destLng }
      );
      nextStatus = 'STOP_ACTIVATED';
      break;
    }
  }

  try {
    await client.query(
      `UPDATE delivery_orders
       SET
         status = $2,
         resolved_address_id = $3,
         resolved_unit_id = $4,
         resolution_confidence = $5,
         resolution_band = $6,
         resolution_explanation = $7::jsonb,
         route_json = $8::jsonb,
         updated_at = now()
       WHERE id = $1`,
      [
        order.id,
        nextStatus,
        resolvedAddressId,
        resolvedUnitId,
        resolutionConfidence,
        resolutionBand,
        resolutionExplanation ? JSON.stringify(resolutionExplanation) : null,
        routeJson ? JSON.stringify(routeJson) : null,
      ]
    );
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      throw new LifecycleTransitionError(
        `DB invariant blocked activating second active stop for partner ${order.partner_id}.`,
        409
      );
    }
    throw err;
  }

  // Proactive memory retrieval at STOP_ACTIVATED so final-approach entrance guidance is ready before arrival
  if (input.eventType === 'STOP_ACTIVATED') {
    preloadedMemory = await retrieveContextMemories(client, {
      orderId: order.id,
      route: routeJson,
      currentProgressM: 0,
    });
    await client.query(
      `UPDATE delivery_orders SET preloaded_memory_json = $2::jsonb WHERE id = $1`,
      [order.id, JSON.stringify(preloadedMemory)]
    );
    await client.query(
      `INSERT INTO partner_sessions (
         partner_id, active_order_id, current_geog, route_progress_m, context_epoch, updated_at
       )
       VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, 0, (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))::bigint, now())
       ON CONFLICT (partner_id) DO UPDATE SET
         active_order_id = $2,
         current_geog = COALESCE(partner_sessions.current_geog, EXCLUDED.current_geog),
         route_progress_m = 0,
         context_epoch = partner_sessions.context_epoch + 1,
         updated_at = now()`,
      [order.partner_id, order.id, order.pickup_lng, order.pickup_lat]
    );
    await client.query(
      `DELETE FROM session_announced_cues
       WHERE order_id = $1
         AND outcome <> 'SUPPRESSED_CONFLICT'`,
      [order.id]
    );
    await invalidateOpenCaptureSessions(client, order.partner_id, 'New stop activated');
  } else if (['DELIVERY_COMPLETED', 'DELIVERY_FAILED', 'ORDER_CANCELLED'].includes(nextStatus)) {
    await client.query(
      `UPDATE partner_sessions
       SET active_order_id = NULL,
           context_epoch = partner_sessions.context_epoch + 1,
           updated_at = now()
       WHERE partner_id = $1 AND active_order_id = $2`,
      [order.partner_id, order.id]
    );
    await invalidateOpenCaptureSessions(client, order.partner_id, `Order transitioned to ${nextStatus}`);
  }

  await client.query(
    `INSERT INTO delivery_lifecycle_events (order_id, event_type, previous_status, new_status, payload_json)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [
      order.id,
      input.eventType,
      order.status,
      nextStatus,
      JSON.stringify(input.payload ?? {}),
    ]
  );

  const updated = await fetchOrderById(client, order.id);
  return updated!;
}
