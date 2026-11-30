import pg, { type Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

const { Pool: PgPool } = pg;

export function resolvePostgresConnection() {
  const connectionString =
    process.env.DATABASE_URL ||
    'postgres://deliveryvoice:deliveryvoice@db:5432/deliveryvoice';

  const pgSslMode = (process.env.PGSSLMODE || '').toLowerCase();
  const urlRequiresSsl =
    connectionString.includes('sslmode=require') ||
    connectionString.includes('sslmode=verify-full') ||
    connectionString.includes('.neon.tech');

  const sslEnabled =
    urlRequiresSsl || pgSslMode === 'require' || pgSslMode === 'verify-full';

  const isExternalTls = sslEnabled;

  // Certificate-verified TLS ONLY; never use rejectUnauthorized: false
  const ssl = sslEnabled ? { rejectUnauthorized: true } : false;

  return { connectionString, ssl, isExternalTls };
}

declare global {
  // eslint-disable-next-line no-var
  var __deliveryVoicePool: Pool | undefined;
}

export function getPool(): Pool {
  if (!globalThis.__deliveryVoicePool) {
    const { connectionString, ssl, isExternalTls } = resolvePostgresConnection();
    const isServerless = Boolean(process.env.VERCEL) || isExternalTls || connectionString.includes('-pooler.');

    const pool = new PgPool({
      connectionString,
      ssl,
      max: isServerless ? 5 : 10,
      idleTimeoutMillis: isServerless ? 10000 : 30000,
      connectionTimeoutMillis: 10000,
      query_timeout: 15000,
      statement_timeout: 15000,
      allowExitOnIdle: isServerless,
    });

    // Prevent idle Neon/PgBouncer connection drops from crashing the serverless process
    pool.on('error', (err) => {
      console.error('[db/pool] Unexpected idle client error (will recover on next checkout):', err.message);
    });

    globalThis.__deliveryVoicePool = pool;
  }
  return globalThis.__deliveryVoicePool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  return getPool().query<T>(text, params);
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
