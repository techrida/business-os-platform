// Applies diagnostics SQL migrations to the isolated `bos_diag` database and pre-creates
// near-term UTC daily and hourly partitions so the hot write path never stalls on DDL.
// Usage: DIAG_DATABASE_URL=postgres://.../bos_diag node packages/db/dist/diagnostics/migrate.js
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createDiagPool } from './client.js';

export const DIAG_MIGRATIONS_SQL = fileURLToPath(
  new URL('../../diagnostics/0001_events.sql', import.meta.url),
);

export async function runDiagMigrations(connectionString: string): Promise<void> {
  const { pool, close } = createDiagPool(connectionString, 'migrate');
  try {
    const sqlText = readFileSync(DIAG_MIGRATIONS_SQL, 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('lock_timeout', '5000ms', true)");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('bos:diag:migrations'))");
      await client.query(sqlText);

      // Pre-create yesterday, today, tomorrow, and day+2 UTC daily partitions (covers midnight retries).
      await client.query(`
        SELECT diag.ensure_day_partition(((now() AT TIME ZONE 'UTC')::date + offset_days))
        FROM generate_series(-1, 2) AS offset_days
      `);

      // Pre-create current and next 24 hourly synthetic/field-value partitions.
      await client.query(`
        SELECT diag.ensure_hour_partition(date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + make_interval(hours => h))
        FROM generate_series(0, 24) AS h
      `);

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env['DIAG_DATABASE_URL'];
  if (!url) {
    console.error('diag-migrate: DIAG_DATABASE_URL is required');
    process.exit(1);
  }
  runDiagMigrations(url)
    .then(() => {
      console.log('diag-migrate: OK');
    })
    .catch((err) => {
      console.error(`diag-migrate: failed (${err instanceof Error ? err.message : 'error'})`);
      process.exit(1);
    });
}
