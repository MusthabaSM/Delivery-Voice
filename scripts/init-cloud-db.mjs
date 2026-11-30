import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function isLocalDockerTarget(url) {
  return (
    url.includes('@db:') ||
    url.includes('@localhost:') ||
    url.includes('@127.0.0.1:')
  );
}

async function initCloudDb() {
  const directUrl = (process.env.DIRECT_DATABASE_URL || '').trim();
  if (!directUrl) {
    console.error(
      '[db:init:cloud] ERROR: DIRECT_DATABASE_URL is required. Never run cloud init without an explicit Neon direct connection string.'
    );
    process.exit(1);
  }

  if (isLocalDockerTarget(directUrl)) {
    console.error(
      '[db:init:cloud] ERROR: Refusing to run against a local/Docker database target. Use `npm run migrate && npm run seed` for local Docker.'
    );
    process.exit(1);
  }

  if (directUrl.includes('-pooler.')) {
    console.warn(
      '[db:init:cloud] WARNING: DIRECT_DATABASE_URL appears to use a Neon pooler host (-pooler.). A direct (non-pooler) Neon connection string is recommended for DDL migrations.'
    );
  }

  const childEnv = {
    ...process.env,
    DIRECT_DATABASE_URL: directUrl,
    PGSSLMODE: 'require',
    APP_ENV: 'demo',
    HOSTED_DEMO_PROVISION: 'true',
    // Explicitly ensure local sandbox reset sentinel is NOT provisioned on cloud DB
    DEMO_SANDBOX_PROVISION: 'false',
  };

  console.log('[db:init:cloud] 1/3 Running idempotent migrations against Neon...');
  execFileSync(process.execPath, [path.join(__dirname, 'migrate.mjs')], {
    stdio: 'inherit',
    env: childEnv,
  });

  console.log('[db:init:cloud] 2/3 Seeding Indiranagar demo baseline idempotently (preserving any existing data)...');
  execFileSync(process.execPath, [path.join(__dirname, 'seed.mjs')], {
    stdio: 'inherit',
    env: childEnv,
  });

  console.log('[db:init:cloud] 3/3 Verifying extensions, schema migrations, and baseline counts...');
  const pool = new Pool({
    connectionString: directUrl,
    ssl: { rejectUnauthorized: true },
    max: 2,
    connectionTimeoutMillis: 10000,
  });

  try {
    const extRes = await pool.query(
      `SELECT extname, extversion FROM pg_extension WHERE extname IN ('postgis', 'pg_trgm', 'pgcrypto') ORDER BY extname`
    );
    const extensions = Object.fromEntries(extRes.rows.map((r) => [r.extname, r.extversion]));
    if (!extensions.postgis || !extensions.pg_trgm) {
      throw new Error(`Required extensions missing after migration: ${JSON.stringify(extensions)}`);
    }

    const migRes = await pool.query('SELECT COUNT(*)::int AS count FROM schema_migrations');
    const countsRes = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM road_nodes) AS road_nodes,
        (SELECT COUNT(*)::int FROM road_segments) AS road_segments,
        (SELECT COUNT(*)::int FROM delivery_partners) AS delivery_partners,
        (SELECT COUNT(*)::int FROM partner_sessions) AS partner_sessions,
        (SELECT COUNT(*)::int FROM physical_addresses) AS physical_addresses,
        (SELECT COUNT(*)::int FROM delivery_orders) AS delivery_orders
    `);
    const metaRes = await pool.query(
      `SELECT key, value FROM app_metadata WHERE key IN ('hosted_demo', 'demo_geography', 'demo_sandbox')`
    );

    const counts = countsRes.rows[0];
    console.log('[db:init:cloud] Verification passed:', {
      extensions,
      appliedMigrations: migRes.rows[0]?.count ?? 0,
      counts,
      metadata: Object.fromEntries(metaRes.rows.map((r) => [r.key, r.value])),
    });
  } finally {
    await pool.end();
  }
}

initCloudDb().catch((err) => {
  console.error('[db:init:cloud] Failed:', err);
  process.exit(1);
});
