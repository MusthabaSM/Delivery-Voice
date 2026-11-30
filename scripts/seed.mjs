import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASELINE_PATH = path.resolve(__dirname, './baseline-indiranagar.json');

function resolveSslConfig(databaseUrl) {
  const mode = (process.env.PGSSLMODE || '').toLowerCase();
  const urlRequiresSsl =
    databaseUrl.includes('sslmode=require') ||
    databaseUrl.includes('sslmode=verify-full') ||
    databaseUrl.includes('.neon.tech');

  if (mode === 'disable' && !urlRequiresSsl) {
    return false;
  }
  if (mode === 'require' || mode === 'verify-full' || urlRequiresSsl) {
    return { rejectUnauthorized: true };
  }
  return false;
}

async function runSeed() {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
  const connectionString =
    process.env.DIRECT_DATABASE_URL ||
    process.env.DATABASE_URL ||
    'postgres://deliveryvoice:deliveryvoice@db:5432/deliveryvoice';

  const ssl = resolveSslConfig(connectionString);
  const pool = new Pool({
    connectionString,
    ssl,
    max: 3,
    connectionTimeoutMillis: 10000,
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Only establish sandbox sentinel via explicit demo provisioning on non-external DB
    if (
      process.env.DEMO_SANDBOX_PROVISION === 'true' &&
      process.env.APP_ENV === 'demo' &&
      !ssl
    ) {
      const dbRes = await client.query('SELECT current_database() AS db_name');
      const dbName = dbRes.rows[0].db_name;
      await client.query(
        `INSERT INTO app_metadata (key, value)
         VALUES ('demo_sandbox', 'true'), ('demo_sandbox_db', $1), ('demo_geography', 'indiranagar_bengaluru_osm')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [dbName]
      );
    } else if (
      ssl &&
      process.env.HOSTED_DEMO_PROVISION === 'true' &&
      process.env.APP_ENV === 'demo'
    ) {
      // Narrowly scoped hosted demo metadata: never sets demo_sandbox=true on external TLS,
      // keeping destructive full-DB reset forbidden while allowing non-destructive order replay.
      await client.query(
        `INSERT INTO app_metadata (key, value)
         VALUES ('hosted_demo', 'true'), ('demo_geography', 'indiranagar_bengaluru_osm')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`
      );
    }

    for (const node of baseline.nodes) {
      await client.query(
        `INSERT INTO road_nodes (id, osm_node_id, intersection_label, location)
         VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography)
         ON CONFLICT (id) DO NOTHING`,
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
         )
         ON CONFLICT (id) DO NOTHING`,
        [seg.id, seg.osmWayId, seg.roadName, seg.highwayType, seg.fromNodeId, seg.toNodeId, wkt]
      );
    }

    for (const p of baseline.partners) {
      await client.query(
        `INSERT INTO delivery_partners (id, display_name, preferred_language)
         VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING`,
        [p.id, p.name, p.lang]
      );
      await client.query(
        `INSERT INTO partner_sessions (partner_id, safety_state, speed_kmh)
         VALUES ($1, 'MOVING', 0)
         ON CONFLICT (partner_id) DO NOTHING`,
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
         VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, NULL, 'UNVERIFIED', TRUE)
         ON CONFLICT (id) DO NOTHING`,
        [a.id, a.house, a.building, a.street, a.locality, a.pin, a.norm]
      );
    }

    for (const u of baseline.units) {
      await client.query(
        `INSERT INTO address_units (id, physical_address_id, unit_number, normalized_unit)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (physical_address_id, normalized_unit) DO NOTHING`,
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
         )
         ON CONFLICT (platform_name, external_order_id) DO NOTHING`,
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

    await client.query('COMMIT');
    console.log('[seed] Indiranagar baseline seeded idempotently (0 shared landmarks/observations).');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

runSeed().catch((err) => {
  console.error('[seed] Failed:', err);
  process.exit(1);
});
