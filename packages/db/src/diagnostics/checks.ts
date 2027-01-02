// Structural, RLS, grant and partition safety check for the isolated `bos_diag` database.
// Usage: DIAG_DATABASE_URL=postgres://.../bos_diag node packages/db/dist/diagnostics/checks.js
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { createDiagPool, DIAG_DATABASE_NAME, safeDiagError } from './client.js';

export interface DiagCheckResult {
  ok: boolean;
  violations: string[];
}

const PARTITIONED_TABLES = ['event', 'ops', 'synthetic_values'] as const;
const REQUIRED_TABLES = ['event', 'ops', 'synthetic_values', 'schema_version'] as const;
const REQUIRED_POLICIES: ReadonlyArray<{ table: string; name: string; cmd: string; mustContain: string[] }> = [
  { table: 'event', name: 'diag_event_tenant_select', cmd: 'SELECT', mustContain: ['diag.tenant_id', 'diag.organization_id', 'diag.allow_portal', 'expires_at'] },
  { table: 'event', name: 'diag_event_insert_scoped', cmd: 'INSERT', mustContain: ['diag.tenant_id', 'diag.organization_id'] },
  { table: 'synthetic_values', name: 'diag_synth_select', cmd: 'SELECT', mustContain: ['diag.tenant_id', 'diag.organization_id', 'diag.allow_values', 'diag.allow_portal', 'diag.event', 'expires_at'] },
  { table: 'synthetic_values', name: 'diag_synth_insert', cmd: 'INSERT', mustContain: ['diag.tenant_id', 'diag.organization_id'] },
  { table: 'ops', name: 'diag_ops_insert', cmd: 'INSERT', mustContain: ['diag.allow_ops_write'] },
  { table: 'ops', name: 'diag_ops_writer_select', cmd: 'SELECT', mustContain: ['diag.allow_ops_write'] },
];
const REQUIRED_INDEXES = [
  'diag_event_browser_dedupe_uidx',
  'diag_event_service_dedupe_uidx',
  'diag_event_tenant_org_time_idx',
  'diag_event_session_time_idx',
  'diag_event_request_idx',
  'diag_event_action_idx',
  'diag_event_failures_idx',
  'diag_synthetic_values_event_idx',
  'diag_ops_service_dedupe_uidx',
] as const;
const REQUIRED_UNIQUE_INDEXES = ['diag_event_browser_dedupe_uidx', 'diag_event_service_dedupe_uidx', 'diag_ops_service_dedupe_uidx'] as const;
const REQUIRED_FUNCTIONS = [
  'ensure_day_partition',
  'ensure_hour_partition',
  'drop_expired_day_partitions',
  'drop_expired_hour_partitions',
  'retire_expired_partitions',
] as const;

function hasLockedSearchPath(proconfig: string[] | null): boolean {
  const entry = (proconfig ?? []).find((cfg) => cfg.startsWith('search_path='));
  if (!entry) return false;
  const parts = entry
    .slice('search_path='.length)
    .split(',')
    .map((s) => s.trim().replace(/^"|"$/g, ''));
  return parts.length === 2 && parts[0] === 'pg_catalog' && parts[1] === 'diag';
}

export async function checkDiagDatabase(connectionString: string): Promise<DiagCheckResult> {
  const { pool, close } = createDiagPool(connectionString, 'migrate');
  const violations: string[] = [];
  try {
    const client = await pool.connect();
    try {
      // Canonical deparse for policy expressions regardless of the connection search_path.
      await client.query('SET search_path = pg_catalog, public');
      const dbRes = await client.query<{ db: string }>('SELECT current_database() AS db');
      if (dbRes.rows[0]?.db !== DIAG_DATABASE_NAME) {
        violations.push(`Expected database ${DIAG_DATABASE_NAME}`);
      }

      const roleRes = await client.query<{
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>(`
        SELECT r.rolsuper, r.rolbypassrls
        FROM pg_roles r WHERE r.rolname = current_user
      `);
      const role = roleRes.rows[0];
      if (!role) {
        violations.push('Unable to inspect current diagnostics role');
      }

      // 1. Tables, persistence and forced RLS.
      const tables = await client.query<{
        relname: string;
        relkind: string;
        relpersistence: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(`
        SELECT c.relname, c.relkind::text, c.relpersistence::text, c.relrowsecurity, c.relforcerowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'diag' AND c.relname = ANY($1::text[])
      `, [[...REQUIRED_TABLES]]);
      const byName = new Map(tables.rows.map((r) => [r.relname, r]));
      for (const name of REQUIRED_TABLES) {
        const row = byName.get(name);
        if (!row) {
          violations.push(`Missing table diag.${name}`);
          continue;
        }
        if ((PARTITIONED_TABLES as readonly string[]).includes(name)) {
          if (row.relkind !== 'p') violations.push(`Expected diag.${name} to be partitioned`);
          if (row.relpersistence !== 'u') {
            violations.push(`Expected diag.${name} to be UNLOGGED (got ${row.relpersistence})`);
          }
          if (!row.relrowsecurity || !row.relforcerowsecurity) {
            violations.push(`Expected RLS ENABLED and FORCED on diag.${name}`);
          }
        }
      }

      const versionRows = await client.query<{ version: number }>(
        'SELECT version FROM diag.schema_version ORDER BY version',
      ).catch(() => ({ rows: [] as Array<{ version: number }> }));
      if (!versionRows.rows.some((r) => r.version === 1)) {
        violations.push('Missing diag.schema_version target marker version 1');
      }

      // 2. Policies and their required scope expressions.
      const policies = await client.query<{
        tablename: string;
        policyname: string;
        cmd: string;
        qual: string | null;
        with_check: string | null;
      }>(`
        SELECT tablename, policyname, cmd, qual, with_check
        FROM pg_policies WHERE schemaname = 'diag'
      `);
      const policyMap = new Map(policies.rows.map((r) => [`${r.tablename}:${r.policyname}`, r]));
      for (const expected of REQUIRED_POLICIES) {
        const policy = policyMap.get(`${expected.table}:${expected.name}`);
        if (!policy) {
          violations.push(`Missing RLS policy ${expected.name} on diag.${expected.table}`);
          continue;
        }
        if (policy.cmd !== expected.cmd) {
          violations.push(`Policy ${expected.name} has command ${policy.cmd}, expected ${expected.cmd}`);
        }
        const expr = `${policy.qual ?? ''} ${policy.with_check ?? ''}`;
        for (const needle of expected.mustContain) {
          if (!expr.includes(needle)) {
            violations.push(`Policy ${expected.name} is missing required scope check ${needle}`);
          }
        }
      }

      const grantProtectionPolicies = await client.query<{ policyname: string }>(`
        SELECT policyname FROM pg_policies
        WHERE schemaname = 'diag' AND tablename IN ('event', 'synthetic_values')
          AND cmd IN ('UPDATE', 'DELETE', 'ALL')
      `);
      if (grantProtectionPolicies.rows.length > 0) {
        violations.push('Unexpected UPDATE/DELETE/ALL policy on append-only diagnostics tables');
      }

      // 3. Indexes (dedupe unique indexes valid; query indexes present).
      const indexes = await client.query<{
        indexname: string;
        indisunique: boolean;
        indisvalid: boolean;
      }>(`
        SELECT c.relname AS indexname, i.indisunique, i.indisvalid
        FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'diag' AND c.relname = ANY($1::text[])
      `, [[...REQUIRED_INDEXES]]);
      const indexMap = new Map(indexes.rows.map((r) => [r.indexname, r]));
      for (const name of REQUIRED_INDEXES) {
        const row = indexMap.get(name);
        if (!row) {
          violations.push(`Missing index diag.${name}`);
          continue;
        }
        if (!row.indisvalid) violations.push(`Index diag.${name} is not valid`);
      }
      for (const name of REQUIRED_UNIQUE_INDEXES) {
        const row = indexMap.get(name);
        if (row && !row.indisunique) violations.push(`Index diag.${name} must be UNIQUE`);
      }

      // 4. Locked-down maintenance procedures and PUBLIC execute revocation.
      const procs = await client.query<{
        proname: string;
        prosecdef: boolean;
        proconfig: string[] | null;
        public_execute: boolean;
      }>(`
        SELECT p.proname, p.prosecdef, p.proconfig,
               EXISTS (
                 SELECT 1
                 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                 WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
               ) AS public_execute
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'diag' AND p.proname = ANY($1::text[])
      `, [[...REQUIRED_FUNCTIONS]]);
      const procMap = new Map(procs.rows.map((r) => [r.proname, r]));
      for (const name of REQUIRED_FUNCTIONS) {
        const proc = procMap.get(name);
        if (!proc) {
          violations.push(`Missing procedure diag.${name}`);
          continue;
        }
        if (!proc.prosecdef) violations.push(`Procedure diag.${name} must be SECURITY DEFINER`);
        if (!hasLockedSearchPath(proc.proconfig)) {
          violations.push(`Procedure diag.${name} lacks locked search_path (pg_catalog, diag)`);
        }
        if (proc.public_execute) {
          violations.push(`Procedure diag.${name} is executable by PUBLIC`);
        }
      }

      // 5. PUBLIC grants and dangerous non-owner runtime grants (incl. BYPASSRLS/superuser roles).
      const publicGrants = await client.query<{
        schema_grants: number;
        table_grants: number;
        function_grants: number;
      }>(`
        SELECT
          (SELECT count(*)
             FROM pg_namespace n,
                  LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a
            WHERE n.nspname = 'diag' AND a.grantee = 0)::int AS schema_grants,
          (SELECT count(*)
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace,
                  LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
            WHERE n.nspname = 'diag' AND c.relkind IN ('r', 'p') AND a.grantee = 0)::int AS table_grants,
          (SELECT count(*)
             FROM pg_proc p
             JOIN pg_namespace n ON n.oid = p.pronamespace,
                  LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
            WHERE n.nspname = 'diag' AND a.grantee = 0)::int AS function_grants
      `);
      const grants = publicGrants.rows[0];
      if (grants) {
        if (grants.schema_grants > 0) violations.push('PUBLIC must not have privileges on schema diag');
        if (grants.table_grants > 0) violations.push('PUBLIC must not have privileges on diag tables');
        if (grants.function_grants > 0) violations.push('PUBLIC must not have EXECUTE on diag functions');
      }

      const dangerousGrants = await client.query<{
        role_name: string;
        reason: string;
      }>(`
        WITH grants AS (
          SELECT c.relowner AS owner_oid, a.grantee, a.privilege_type AS privilege_type, 'table' AS kind
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace,
               LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
          WHERE n.nspname = 'diag' AND c.relkind IN ('r', 'p') AND a.grantee <> 0
          UNION ALL
          SELECT n.nspowner AS owner_oid, a.grantee, a.privilege_type, 'schema'
          FROM pg_namespace n,
               LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a
          WHERE n.nspname = 'diag' AND a.grantee <> 0
          UNION ALL
          SELECT p.proowner AS owner_oid, a.grantee, a.privilege_type, 'function'
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace,
               LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
          WHERE n.nspname = 'diag' AND a.grantee <> 0
        )
        SELECT DISTINCT r.rolname AS role_name,
               CASE
                 WHEN r.rolsuper THEN 'superuser privilege'
                 WHEN r.rolbypassrls THEN 'BYPASSRLS privilege'
                 WHEN r.rolcreatedb OR r.rolcreaterole THEN 'create privilege'
                 WHEN g.kind = 'schema' AND g.privilege_type = 'CREATE' THEN 'schema CREATE privilege'
                 WHEN g.kind = 'table' AND g.privilege_type IN ('UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER')
                   THEN 'table ' || g.privilege_type || ' privilege'
                 WHEN r.rolname NOT LIKE 'bos_diag\\_%' THEN 'grant on non-dedicated role'
                 ELSE NULL
               END AS reason
        FROM grants g
        JOIN pg_roles r ON r.oid = g.grantee
        WHERE g.grantee <> g.owner_oid
      `);
      for (const row of dangerousGrants.rows) {
        if (row.reason) {
          violations.push(`Runtime role ${row.role_name} has ${row.reason}`);
        }
      }

      const writerDropGrants = await client.query<{ role_name: string; proc_name: string }>(`
        WITH writers AS (
          SELECT DISTINCT a.grantee, c.relowner
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace,
               LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
          WHERE n.nspname = 'diag' AND c.relname IN ('event', 'synthetic_values', 'ops')
            AND a.grantee <> 0 AND a.privilege_type = 'INSERT'
        )
        SELECT DISTINCT r.rolname AS role_name, p.proname AS proc_name
        FROM writers w
        JOIN pg_roles r ON r.oid = w.grantee
        JOIN pg_proc p ON p.proname IN ('drop_expired_day_partitions', 'drop_expired_hour_partitions')
        JOIN pg_namespace pn ON pn.oid = p.pronamespace AND pn.nspname = 'diag',
             LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) pa
        WHERE w.grantee <> w.relowner
          AND pa.grantee = w.grantee AND pa.privilege_type = 'EXECUTE'
      `);
      for (const row of writerDropGrants.rows) {
        violations.push(
          `Write role ${row.role_name} can invoke arbitrary partition drop ${row.proc_name}`,
        );
      }

      // 6. Current-day/next-day partitions must already exist (runtime maintenance keeps them warm).
      const partitions = await client.query<{
        today: string;
        tomorrow: string;
        current_hour: string;
        current_hour_ts: string;
      }>(`
        SELECT
          to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY_MM_DD') AS today,
          to_char((now() AT TIME ZONE 'UTC')::date + 1, 'YYYY_MM_DD') AS tomorrow,
          to_char(date_trunc('hour', now() AT TIME ZONE 'UTC'), 'YYYY_MM_DD_HH24') AS current_hour,
          to_char(date_trunc('hour', now() AT TIME ZONE 'UTC'), 'YYYY_MM_DD_HH24') AS current_hour_ts
      `);
      const checkReg = async (name: string) => {
        const r = await client.query<{ present: boolean }>(
          'SELECT to_regclass($1) IS NOT NULL AS present',
          [`diag.${name}`],
        );
        return Boolean(r.rows[0]?.present);
      };
      const p = partitions.rows[0];
      if (p) {
        for (const day of [p.today, p.tomorrow]) {
          for (const prefix of ['event', 'ops']) {
            if (!(await checkReg(`${prefix}_${day}`))) {
              violations.push(`Missing partition diag.${prefix}_${day}`);
            }
          }
        }
        if (!(await checkReg(`synthetic_values_${p.current_hour}`))) {
          violations.push(`Missing partition diag.synthetic_values_${p.current_hour}`);
        }
      }

      // 7. Missing transaction-local scope must yield zero rows and refuse inserts.
      if (role && !role.rolsuper && !role.rolbypassrls) {
        try {
          await client.query('BEGIN');
          await client.query(`
            SELECT set_config('diag.tenant_id', '', true),
                   set_config('diag.organization_id', '', true),
                   set_config('diag.party_id', '', true),
                   set_config('diag.allow_portal', '', true),
                   set_config('diag.allow_values', '', true),
                   set_config('diag.allow_ops_write', '', true)
          `);
          const unscoped = await client.query<{ visible: number }>(
            'SELECT count(*)::int AS visible FROM diag.event',
          );
          if (Number(unscoped.rows[0]?.visible ?? 0) > 0) {
            violations.push('diag.event returned rows without transaction-local tenant scope');
          }
          const synthVisible = await client.query<{ visible: number }>(
            'SELECT count(*)::int AS visible FROM diag.synthetic_values',
          );
          if (Number(synthVisible.rows[0]?.visible ?? 0) > 0) {
            violations.push('diag.synthetic_values returned rows without scope/values grant');
          }

          if (p && (await checkReg(`event_${p.today}`))) {
            await client.query('SAVEPOINT missing_context_insert');
            let refused = false;
            try {
              await client.query(
                `INSERT INTO diag.event (
                   received_day, received_at, occurred_at, tenant_id, organization_id, actor_id,
                   org_kind, surface, env, service, build, route, kind, stage, detail, expires_at
                 ) VALUES (
                   (now() AT TIME ZONE 'UTC')::date, now(), now(),
                   '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002',
                   '00000000-0000-4000-8000-000000000003', 'staff', 'api', 'check', 'check', 'check',
                   'check', 'error', 'exception', '{}'::jsonb, now() + interval '1 hour'
                 )`,
              );
              refused = false;
            } catch {
              refused = true;
            }
            await client.query('ROLLBACK TO SAVEPOINT missing_context_insert');
            if (!refused) {
              violations.push('diag.event accepted an insert without transaction-local tenant scope');
            }
          }
          await client.query('ROLLBACK');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          violations.push(
            `Missing-context RLS check failed: ${safeDiagError(err)}`,
          );
        }
      }
    } finally {
      client.release();
    }
  } catch (err) {
    violations.push(
      `Diagnostics check failed: ${safeDiagError(err)}`,
    );
  } finally {
    await close();
  }
  return { ok: violations.length === 0, violations };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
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
      console.error(`diag-checks: failed (${safeDiagError(err)})`);
      process.exit(1);
    });
}
