import fs from 'node:fs';
import path from 'node:path';
import type { PoolClient } from 'pg';

interface BaselineFile {
  nodes: Array<{ id: string; osmId: number; label: string; lat: number; lng: number }>;
  segments: Array<{
    id: string;
    osmWayId: number;
    roadName: string;
    highwayType: string;
    fromNodeId: string;
    toNodeId: string;
    points: [number, number][];
  }>;
  partners: Array<{ id: string; name: string; lang: string }>;
  addresses: Array<{
    id: string;
    house: string;
    building: string;
    street: string;
    locality: string;
    pin: string;
    norm: string;
  }>;
  units: Array<{ id: string; addressId: string; unit: string; norm: string }>;
  orders: Array<{
    id: string;
    platform: string;
    extId: string;
    partnerId: string;
    pickupName: string;
    pickupLng: number;
    pickupLat: number;
    address: string;
    unit: string | null;
    pinLng: number;
    pinLat: number;
  }>;
}

let cachedBaseline: BaselineFile | null = null;

function loadBaselineFixture(): BaselineFile {
  if (!cachedBaseline) {
    const baselinePath = path.join(process.cwd(), 'scripts', 'baseline-indiranagar.json');
    cachedBaseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as BaselineFile;
  }
  return cachedBaseline;
}

export async function resetAndReseedDemoDatabase(client: PoolClient): Promise<Record<string, number>> {
  const baseline = loadBaselineFixture();
  // Acquire advisory lock to serialize reseed operations and avoid deadlocks
  await client.query('SELECT pg_advisory_xact_lock(123456)');

  await client.query(`
    TRUNCATE TABLE
      voice_capture_sessions,
      session_announced_cues,
      memory_validations,
      destination_observations,
      route_instructions,
      landmarks,
      voice_contributions,
      partner_sessions,
      delivery_lifecycle_events,
      delivery_orders,
      external_platform_mappings,
      customer_map_pins,
      address_aliases,
      address_units,
      physical_addresses,
      delivery_partners,
      road_segments,
      road_nodes
    CASCADE;
  `);

  await client.query(
    `INSERT INTO road_nodes (id, osm_node_id, intersection_label, location)
     SELECT u.id, u.osm_id, u.label, ST_SetSRID(ST_MakePoint(u.lng, u.lat), 4326)::geography
     FROM UNNEST($1::text[], $2::bigint[], $3::text[], $4::double precision[], $5::double precision[])
       AS u(id, osm_id, label, lng, lat)`,
    [
      baseline.nodes.map((n) => n.id),
      baseline.nodes.map((n) => n.osmId),
      baseline.nodes.map((n) => n.label),
      baseline.nodes.map((n) => n.lng),
      baseline.nodes.map((n) => n.lat),
    ]
  );

  const wkts = baseline.segments.map(
    (seg) => `LINESTRING(${seg.points.map(([lng, lat]) => `${lng} ${lat}`).join(', ')})`
  );
  await client.query(
    `INSERT INTO road_segments (
       id, osm_way_id, road_name, highway_type, from_node_id, to_node_id,
       is_oneway, forward_bearing_deg, reverse_bearing_deg, length_m, geom
     )
     SELECT
       u.id, u.osm_way_id, u.road_name, u.highway_type, u.from_node_id, u.to_node_id, FALSE,
       DEGREES(ST_Azimuth(ST_StartPoint(ST_GeomFromText(u.wkt, 4326)), ST_EndPoint(ST_GeomFromText(u.wkt, 4326)))),
       MOD((DEGREES(ST_Azimuth(ST_StartPoint(ST_GeomFromText(u.wkt, 4326)), ST_EndPoint(ST_GeomFromText(u.wkt, 4326)))) + 180.0)::numeric, 360.0)::double precision,
       ST_Length(ST_GeogFromText(u.wkt)),
       ST_GeogFromText(u.wkt)
     FROM UNNEST($1::text[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
       AS u(id, osm_way_id, road_name, highway_type, from_node_id, to_node_id, wkt)`,
    [
      baseline.segments.map((s) => s.id),
      baseline.segments.map((s) => s.osmWayId),
      baseline.segments.map((s) => s.roadName),
      baseline.segments.map((s) => s.highwayType),
      baseline.segments.map((s) => s.fromNodeId),
      baseline.segments.map((s) => s.toNodeId),
      wkts,
    ]
  );

  await client.query(
    `INSERT INTO delivery_partners (id, display_name, preferred_language)
     SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[])`,
    [
      baseline.partners.map((p) => p.id),
      baseline.partners.map((p) => p.name),
      baseline.partners.map((p) => p.lang),
    ]
  );

  await client.query(
    `INSERT INTO partner_sessions (partner_id, safety_state, speed_kmh, context_epoch)
     SELECT id, 'MOVING', 0, (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))::bigint
     FROM UNNEST($1::text[]) AS u(id)`,
    [baseline.partners.map((p) => p.id)]
  );

  await client.query(
    `INSERT INTO physical_addresses (
       id, canonical_house_num, canonical_building, canonical_street,
       canonical_locality, postal_code, normalized_text,
       building_entrance_geog, building_entrance_desc, entrance_confidence, is_demo_fixture
     )
     SELECT u.id, u.house, u.building, u.street, u.locality, u.pin, u.norm,
            NULL, NULL, 'UNVERIFIED', TRUE
     FROM UNNEST($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
       AS u(id, house, building, street, locality, pin, norm)`,
    [
      baseline.addresses.map((a) => a.id),
      baseline.addresses.map((a) => a.house),
      baseline.addresses.map((a) => a.building),
      baseline.addresses.map((a) => a.street),
      baseline.addresses.map((a) => a.locality),
      baseline.addresses.map((a) => a.pin),
      baseline.addresses.map((a) => a.norm),
    ]
  );

  await client.query(
    `INSERT INTO address_units (id, physical_address_id, unit_number, normalized_unit)
     SELECT * FROM UNNEST($1::uuid[], $2::uuid[], $3::text[], $4::text[])`,
    [
      baseline.units.map((u) => u.id),
      baseline.units.map((u) => u.addressId),
      baseline.units.map((u) => u.unit),
      baseline.units.map((u) => u.norm),
    ]
  );

  await client.query(
    `INSERT INTO delivery_orders (
       id, platform_name, external_order_id, partner_id, queue_position, status,
       pickup_name, pickup_geog, raw_address_text, raw_unit_text, customer_pin_geog
     )
     SELECT
       u.id, u.platform, u.ext_id, u.partner_id, 1, 'ASSIGNED', u.pickup_name,
       ST_SetSRID(ST_MakePoint(u.pickup_lng, u.pickup_lat), 4326)::geography,
       u.address, u.unit,
       ST_SetSRID(ST_MakePoint(u.pin_lng, u.pin_lat), 4326)::geography
     FROM UNNEST(
       $1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[],
       $6::double precision[], $7::double precision[], $8::text[], $9::text[],
       $10::double precision[], $11::double precision[]
     ) AS u(id, platform, ext_id, partner_id, pickup_name, pickup_lng, pickup_lat, address, unit, pin_lng, pin_lat)`,
    [
      baseline.orders.map((o) => o.id),
      baseline.orders.map((o) => o.platform),
      baseline.orders.map((o) => o.extId),
      baseline.orders.map((o) => o.partnerId),
      baseline.orders.map((o) => o.pickupName),
      baseline.orders.map((o) => o.pickupLng),
      baseline.orders.map((o) => o.pickupLat),
      baseline.orders.map((o) => o.address),
      baseline.orders.map((o) => o.unit),
      baseline.orders.map((o) => o.pinLng),
      baseline.orders.map((o) => o.pinLat),
    ]
  );

  return {
    roadNodes: baseline.nodes.length,
    roadSegments: baseline.segments.length,
    deliveryPartners: baseline.partners.length,
    physicalAddresses: baseline.addresses.length,
    deliveryOrders: baseline.orders.length,
    landmarks: 0,
    destinationObservations: 0,
  };
}
