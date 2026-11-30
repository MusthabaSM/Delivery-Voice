import { execFileSync, execSync } from 'node:child_process';

function run(cmd) {
  return execSync(cmd, { encoding: 'utf8', stdio: 'pipe' });
}

function main() {
  // If TEST_DATABASE_URL is already set (e.g. inside CI or container), run vitest directly
  if (process.env.TEST_DATABASE_URL) {
    execFileSync('npx', ['vitest', 'run', '--no-file-parallelism', 'tests/integration'], { stdio: 'inherit' });
    return;
  }

  // Otherwise run cleanly inside the Compose network against isolated deliveryvoice_test DB
  // without publishing PostgreSQL port 5432 to the host.
  const dbCid = run('docker compose ps -q db').trim();
  if (!dbCid) {
    throw new Error('Docker Compose "db" container is not running. Start with `docker compose up -d`.');
  }

  const netName = run(
    `docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}' ${dbCid}`
  ).trim();

  // Create isolated deliveryvoice_test DB idempotently
  const exists = run(
    `docker compose exec -T db psql -U deliveryvoice -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = 'deliveryvoice_test'"`
  ).trim();

  if (exists !== '1') {
    execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        'db',
        'psql',
        '-U',
        'deliveryvoice',
        '-d',
        'postgres',
        '-c',
        'CREATE DATABASE deliveryvoice_test;',
      ],
      { stdio: 'inherit' }
    );
  }

  // Keep test DB planner stats & dead tuples healthy across repeated TRUNCATE+reseed runs
  run(`docker compose exec -T db psql -U deliveryvoice -d deliveryvoice_test -c "VACUUM ANALYZE;"`);

  const testDbUrl = 'postgres://deliveryvoice:deliveryvoice@db:5432/deliveryvoice_test';
  execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      netName,
      '-e',
      `TEST_DATABASE_URL=${testDbUrl}`,
      '-v',
      `${process.cwd()}:/app`,
      '-w',
      '/app',
      'node:22-slim',
      'npx',
      'vitest',
      'run',
      '--no-file-parallelism',
      'tests/integration',
    ],
    { stdio: 'inherit' }
  );
}

main();
