import { getServerCapabilities } from '@/lib/config/capabilities';
import { query } from '@/lib/db/pool';
import { probeEspeakAvailability } from '@/lib/speech/tts-espeak';

export async function getHealthSnapshot() {
  const espeak = await probeEspeakAvailability();
  const capabilities = getServerCapabilities(espeak.available);

  try {
    const dbMeta = await query<{ pg_version: string; db_name: string }>(
      'SELECT version() AS pg_version, current_database() AS db_name'
    );
    const extRes = await query<{ extname: string; extversion: string }>(
      `SELECT extname, extversion FROM pg_extension WHERE extname IN ('postgis', 'pg_trgm', 'pgcrypto') ORDER BY extname`
    );
    const migRes = await query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM schema_migrations'
    );
    const metaRes = await query<{ key: string; value: string }>(
      'SELECT key, value FROM app_metadata'
    );
    const countsRes = await query<{
      road_nodes: number;
      road_segments: number;
      delivery_partners: number;
      physical_addresses: number;
      delivery_orders: number;
      landmarks: number;
      route_instructions: number;
      destination_observations: number;
    }>(`
      SELECT
        (SELECT COUNT(*)::int FROM road_nodes) AS road_nodes,
        (SELECT COUNT(*)::int FROM road_segments) AS road_segments,
        (SELECT COUNT(*)::int FROM delivery_partners) AS delivery_partners,
        (SELECT COUNT(*)::int FROM physical_addresses) AS physical_addresses,
        (SELECT COUNT(*)::int FROM delivery_orders) AS delivery_orders,
        (SELECT COUNT(*)::int FROM landmarks) AS landmarks,
        (SELECT COUNT(*)::int FROM route_instructions) AS route_instructions,
        (SELECT COUNT(*)::int FROM destination_observations) AS destination_observations
    `);

    const extensions = Object.fromEntries(
      extRes.rows.map((r) => [r.extname, r.extversion])
    );
    const appMetadata = Object.fromEntries(
      metaRes.rows.map((r) => [r.key, r.value])
    );

    const healthy = Boolean(extensions.postgis && extensions.pg_trgm);

    return {
      status: healthy ? 'ok' : 'degraded',
      database: {
        connected: true,
        databaseName: dbMeta.rows[0]?.db_name ?? null,
        postgresVersion: dbMeta.rows[0]?.pg_version ?? null,
        extensions,
        appliedMigrations: migRes.rows[0]?.count ?? 0,
        appMetadata,
        counts: countsRes.rows[0],
      },
      espeakNg: espeak,
      capabilities,
      checkedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      status: 'degraded',
      database: {
        connected: false,
        error: err instanceof Error ? err.message : 'Database connection error',
      },
      espeakNg: espeak,
      capabilities,
      checkedAt: new Date().toISOString(),
    };
  }
}
