// Structural and RLS safety check for the isolated `bos_diag` database.
// Usage: DIAG_DATABASE_URL=postgres://.../bos_diag node packages/db/dist/diagnostics/checks.js
import { pathToFileURL } from 'node:url';

import { createDiagPool } from './client.js';

export interface DiagCheckResult {
  ok: boolean;
  violations: string[];
}

const REQUIRED_TABLES = ['event', 'ops', 'synthetic_values'] as const;

export async function checkDiagDatabase(connectionString: string): Promise<DiagCheckResult> {
  const { pool, close } = createDiagPool(connectionString, 'migrate');
  const violations: string[] = [];
  try {
    const client = await pool.connect();
    try {
      const tables = await client.query<{
        relname: string;
        relpersistence: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(`
        SELECT c.relname, c.relpersistence, c.relrowsecurity, c.relforcerowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'diag' AND c.relname = ANY($1::text[])
      `, [REQUIRED_TABLES]);

      const byName = new Map(tables.rows.map((r) => [r.relname, r]));
      for (const name of REQUIRED_TABLES) {
        const row = byName.get(name);
        if (!row) {
          violations.push(`Missing table diag.${name}`);
          continue;
        }
        if (row.relpersistence !== 'u') {
          violations.push(`Expected diag.${name} to be UNLOGGED (got ${row.relpersistence})`);
        }
        if (!row.relrowsecurity || !row.relforcerowsecurity) {
          violations.push(`Expected RLS ENABLED and FORCED on diag.${name}`);
        }
      }

      const procs = await client.query<{ proname: string; proconfig: string[] | null }>(`
        SELECT p.proname, p.proconfig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'diag'
          AND p.proname = ANY(ARRAY[
            'ensure_day_partition',
            'ensure_hour_partition',
            'drop_expired_day_partitions',
            'drop_expired_hour_partitions'
          ])
      `);
      for (const proc of procs.rows) {
        const hasFixedPath = (proc.proconfig ?? []).some((cfg) =>
          cfg.startsWith('search_path=pg_catalog, diag'),
        );
        if (!hasFixedPath) {
          violations.push(`Procedure diag.${proc.proname} lacks locked search_path`);
        }
      }
      if (procs.rows.length < 4) {
        violations.push(`Expected 4 partition procedures in diag schema, found ${procs.rows.length}`);
      }
    } finally {
      client.release();
    }
  } finally {
    await close();
  }
  return { ok: violations.length === 0, violations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env['DIAG_DATABASE_URL'];
  if (!url) {
    console.error('diag-checks: DIAG_DATABASE_URL is required');
    process.exit(1);
  }
  checkDiagDatabase(url)
    .then((res) => {
      if (!res.ok) {
        for (const v of res.violations) console.error(`diag-checks: ${v}`);
        process.exit(1);
      }
      console.log('diag-checks: OK');
    })
    .catch((err) => {
      console.error(`diag-checks: failed (${err instanceof Error ? err.message : 'error'})`);
      process.exit(1);
    });
}
