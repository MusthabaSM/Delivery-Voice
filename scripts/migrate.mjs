import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '../migrations');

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

async function runMigrations() {
  const connectionString =
    process.env.DIRECT_DATABASE_URL ||
    process.env.DATABASE_URL ||
    'postgres://deliveryvoice:deliveryvoice@db:5432/deliveryvoice';

  const pool = new Pool({
    connectionString,
    ssl: resolveSslConfig(connectionString),
    max: 3,
    connectionTimeoutMillis: 10000,
  });

  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith('.sql'))
      .sort();

    let appliedCount = 0;
    let skippedCount = 0;

    for (const filename of files) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex');

      const existing = await client.query(
        'SELECT checksum FROM schema_migrations WHERE filename = $1',
        [filename]
      );

      if (existing.rowCount > 0) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error(
            `Migration checksum mismatch for ${filename}. Never edit an already-applied migration.`
          );
        }
        skippedCount += 1;
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
          [filename, checksum]
        );
        await client.query('COMMIT');
        appliedCount += 1;
        console.log(`[migrate] Applied ${filename}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    console.log(
      `[migrate] Complete. Applied: ${appliedCount}, Already up-to-date: ${skippedCount}`
    );
  } finally {
    client.release();
    await pool.end();
  }
}

runMigrations().catch((err) => {
  console.error('[migrate] Failed:', err);
  process.exit(1);
});
