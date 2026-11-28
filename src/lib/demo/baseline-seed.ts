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

export async function resetAndReseedDemoDatabase(client: PoolClient): Promise<Record<string, number>> {
  const baselinePath = path.join(process.cwd(), 'scripts', 'baseline-indiranagar.json');
  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as BaselineFile;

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

  for (const node of baseline.nodes) {
    await client.query(
      `INSERT INTO road_nodes (id, osm_node_id, intersection_label, location)
       VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography)`,
      [node.id, node.osmId, node.label, node.lng, node.lat]
    );
  }

  for (const seg of baseline.segments) {
    const wkt = `LINESTRING(${seg.points.map(([lng, lat]) => `${lng} ${lat}`).join(', ')})`;
    await client.query(
      `INSERT INTO road_segments (
         id, osm_way_id, road_name, highway_type, from_node_id, to_node_id,
         is_oneway, forward_bearing_deg, reverse_bearing_deg, length_m, geom
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, FALSE,
         DEGREES(ST_Azimuth(ST_StartPoint(ST_GeomFromText($7, 4326)), ST_EndPoint(ST_GeomFromText($7, 4326)))),
         MOD((DEGREES(ST_Azimuth(ST_StartPoint(ST_GeomFromText($7, 4326)), ST_EndPoint(ST_GeomFromText($7, 4326)))) + 180.0)::numeric, 360.0)::double precision,
         ST_Length(ST_GeogFromText($7)),
         ST_GeogFromText($7)
       )`,
      [seg.id, seg.osmWayId, seg.roadName, seg.highwayType, seg.fromNodeId, seg.toNodeId, wkt]
    );
  }

  for (const p of baseline.partners) {
    await client.query(
      `INSERT INTO delivery_partners (id, display_name, preferred_language) VALUES ($1, $2, $3)`,
      [p.id, p.name, p.lang]
    );
    await client.query(
      `INSERT INTO partner_sessions (partner_id, safety_state, speed_kmh, context_epoch)
       VALUES ($1, 'MOVING', 0, (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))::bigint)`,
      [p.id]
    );
  }

  for (const a of baseline.addresses) {
    await client.query(
      `INSERT INTO physical_addresses (
         id, canonical_house_num, canonical_building, canonical_street,
         canonical_locality, postal_code, normalized_text,
         building_entrance_geog, building_entrance_desc, entrance_confidence, is_demo_fixture
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, NULL, 'UNVERIFIED', TRUE)`,
      [a.id, a.house, a.building, a.street, a.locality, a.pin, a.norm]
    );
  }

  for (const u of baseline.units) {
    await client.query(
      `INSERT INTO address_units (id, physical_address_id, unit_number, normalized_unit) VALUES ($1, $2, $3, $4)`,
      [u.id, u.addressId, u.unit, u.norm]
    );
  }

  for (const o of baseline.orders) {
    await client.query(
      `INSERT INTO delivery_orders (
         id, platform_name, external_order_id, partner_id, queue_position, status,
         pickup_name, pickup_geog, raw_address_text, raw_unit_text, customer_pin_geog
       )
       VALUES (
         $1, $2, $3, $4, 1, 'ASSIGNED', $5,
         ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography,
         $8, $9,
         ST_SetSRID(ST_MakePoint($10, $11), 4326)::geography
       )`,
      [
        o.id,
        o.platform,
        o.extId,
        o.partnerId,
        o.pickupName,
        o.pickupLng,
        o.pickupLat,
        o.address,
        o.unit,
        o.pinLng,
        o.pinLat,
      ]
    );
  }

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
