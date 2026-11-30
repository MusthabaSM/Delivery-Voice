import type { PoolClient } from 'pg';
import { resolvePostgresConnection } from '@/lib/db/pool';

export interface DemoGuardCheckResult {
  allowed: boolean;
  reason: string;
}

export function evaluateRuntimeDemoFlags(env: Record<string, string | undefined>): DemoGuardCheckResult {
  if (env.APP_ENV !== 'demo') {
    return { allowed: false, reason: 'APP_ENV must be explicitly set to "demo".' };
  }
  if (env.ALLOW_DEMO_RESET !== 'true') {
    return { allowed: false, reason: 'ALLOW_DEMO_RESET must be explicitly set to "true".' };
  }
  return { allowed: true, reason: 'Runtime demo flags verified.' };
}

export function evaluateDatabaseSandboxSentinel(params: {
  isExternalTls: boolean;
  metadataRows: Array<{ key: string; value: string }>;
  currentDatabase: string;
}): DemoGuardCheckResult {
  if (params.isExternalTls) {
    return {
      allowed: false,
      reason: 'Demo reset is forbidden on external TLS / production PostgreSQL targets.',
    };
  }

  const map = new Map(params.metadataRows.map((r) => [r.key, r.value]));
  if (map.get('demo_sandbox') !== 'true') {
    return {
      allowed: false,
      reason: 'Database sandbox sentinel (app_metadata.demo_sandbox=true) is missing.',
    };
  }

  const expectedDb = map.get('demo_sandbox_db');
  if (!expectedDb || expectedDb !== params.currentDatabase) {
    return {
      allowed: false,
      reason: `Database sandbox mismatch (expected "${expectedDb ?? 'none'}", got "${params.currentDatabase}").`,
    };
  }

  return { allowed: true, reason: 'Database sandbox sentinel verified.' };
}

export async function verifyDemoResetPermission(client: PoolClient): Promise<DemoGuardCheckResult> {
  const runtimeCheck = evaluateRuntimeDemoFlags(process.env);
  if (!runtimeCheck.allowed) {
    return runtimeCheck;
  }

  const { isExternalTls } = resolvePostgresConnection();
  const dbRes = await client.query<{ db_name: string }>('SELECT current_database() AS db_name');
  const metaRes = await client.query<{ key: string; value: string }>(
    `SELECT key, value FROM app_metadata WHERE key IN ('demo_sandbox', 'demo_sandbox_db')`
  );

  return evaluateDatabaseSandboxSentinel({
    isExternalTls,
    metadataRows: metaRes.rows,
    currentDatabase: dbRes.rows[0]?.db_name ?? '',
  });
}

/**
 * Narrowly scoped guard for non-destructive per-order demo replay (`restart-delivery`
 * and `replay-final-approach`). Preserves all shared landmarks/memory and keeps
 * full destructive DB reset (`POST /api/demo/reset`) strictly forbidden on external TLS.
 */
export async function verifyDemoReplayPermission(client: PoolClient): Promise<DemoGuardCheckResult> {
  if (process.env.APP_ENV !== 'demo') {
    return { allowed: false, reason: 'APP_ENV must be explicitly set to "demo".' };
  }

  const { isExternalTls } = resolvePostgresConnection();
  if (!isExternalTls) {
    return verifyDemoResetPermission(client);
  }

  if (process.env.ALLOW_DEMO_REPLAY !== 'true' && process.env.HOSTED_DEMO_MODE !== 'true') {
    return {
      allowed: false,
      reason: 'Hosted demo replay requires ALLOW_DEMO_REPLAY=true (or HOSTED_DEMO_MODE=true).',
    };
  }

  const metaRes = await client.query<{ key: string; value: string }>(
    `SELECT key, value FROM app_metadata WHERE key IN ('hosted_demo', 'demo_geography')`
  );
  const map = new Map(metaRes.rows.map((r) => [r.key, r.value]));
  if (map.get('hosted_demo') !== 'true' && map.get('demo_geography') !== 'indiranagar_bengaluru_osm') {
    return {
      allowed: false,
      reason: 'Hosted demo metadata sentinel is missing. Run `npm run db:init:cloud` first.',
    };
  }

  return { allowed: true, reason: 'Hosted demo per-order replay verified.' };
}
