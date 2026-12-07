// The read-only role `bos_system`: it skips row-level security and may only read the few tables a cross-tenant
// lookup needs (which tenant a sign-in belongs to, which tenants have work). infra/postgres/provision-system-role.sh
// grants exactly SYSTEM_ROLE_SELECT_TABLES and the columns of SYSTEM_ROLE_SELECT_COLUMNS; probeSystemRole proves the
// role on the connection the app will use, and the migrate entry runs it before any tenant-policy migration.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { Pool } from 'pg';

import { createDb } from './client.js';
import { MIGRATIONS_FOLDER } from './migrate.js';

export const SYSTEM_ROLE_NAME = 'bos_system';

export const SYSTEM_ROLE_SELECT_TABLES: readonly string[] = [
  'app.tenants',
  'app.organizations',
  'app.idp_orgs',
  'app.users',
  'app.outbox',
];

/**
 * Tables bos_system reads only some columns of: name to the columns (RESOLUTIONS-R3 R-09). The signed download link
 * (DocumentsService.openDownload) finds the tenant of a version by its id and needs nothing else.
 */
export const SYSTEM_ROLE_SELECT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  'app.document_versions': ['id', 'tenant_id'],
  // The inbound route finds which tenant and entity own a connection (InboundOwnerLookup, X-S06).
  'app.integration_connections': ['id', 'tenant_id', 'organization_id', 'adapter_key'],
};

export type SystemRoleCheck =
  'connect' | 'select_grants' | 'bypass_rls' | 'write_refused' | 'no_extra_grant';

export interface SystemRoleProbeResult {
  ok: boolean;
  failures: readonly { check: SystemRoleCheck; detail: string }[];
}

/** Name of the table the probe creates and drops. */
export const SYSTEM_ROLE_PROBE_TABLE = 'app.system_role_probe';

type Failure = { check: SystemRoleCheck; detail: string };
type Queryable = Pick<Pool, 'query'>;

/** Every schema a migration may create a relation in. */
const GRANT_SCHEMAS = ['app', 'audit', 'ops', 'public', 'drizzle'];
/** The schemas that hold tenant data. A PUBLIC grant there is readable by bos_system, which skips row-level security. */
const TENANT_DATA_SCHEMAS = ['app', 'audit', 'ops'];

/** Runs on the connection the application will really use for cross-tenant reads. */
export async function probeSystemRole(
  systemUrl: string,
  ownerUrl: string,
): Promise<SystemRoleProbeResult> {
  const failures: Failure[] = [];
  const system = createDb(systemUrl, { max: 1 });
  const owner = createDb(ownerUrl, { max: 1 });
  try {
    let user: string | undefined;
    try {
      user = (await system.pool.query<{ u: string }>('SELECT current_user AS u')).rows[0]?.u;
    } catch {
      // No error text in the detail: it can hold connection details.
      failures.push({ check: 'connect', detail: 'cannot connect as bos_system' });
      return { ok: false, failures };
    }
    if (user !== SYSTEM_ROLE_NAME) {
      failures.push({ check: 'connect', detail: 'DATABASE_SYSTEM_URL connects as another role' });
      return { ok: false, failures };
    }
    await checkSelectGrants(system.pool, failures);
    await checkNoExtraGrant(owner.pool, failures);
    await checkBypassRls(system.pool, owner.pool, failures);
    return { ok: failures.length === 0, failures };
  } finally {
    await Promise.all([system.close(), owner.close()]);
  }
}

async function checkSelectGrants(system: Queryable, failures: Failure[]): Promise<void> {
  // Without USAGE every lookup below fails with 42501 (a fresh volume before provision-system-role.sh).
  const schema = await system.query<{ usage: boolean | null }>(
    `SELECT CASE WHEN to_regnamespace('app') IS NULL THEN NULL
                 ELSE has_schema_privilege(current_user, 'app', 'USAGE') END AS usage`,
  );
  const usage = schema.rows[0]?.usage;
  if (usage === null || usage === undefined) {
    failures.push({ check: 'select_grants', detail: 'schema app does not exist' });
    return;
  }
  if (!usage) {
    failures.push({ check: 'select_grants', detail: 'schema app: USAGE is missing' });
    return;
  }
  for (const name of SYSTEM_ROLE_SELECT_TABLES) {
    const { rows } = await system.query<{ present: boolean; granted: boolean }>(
      `SELECT to_regclass($1) IS NOT NULL AS present,
              CASE WHEN to_regclass($1) IS NULL THEN false
                   ELSE has_table_privilege(current_user, $1, 'SELECT') END AS granted`,
      [name],
    );
    const row = rows[0]!;
    // A listed table that does not exist yet (an install older than its migration) is skipped.
    if (row.present && !row.granted) {
      failures.push({ check: 'select_grants', detail: `${name}: SELECT is missing` });
    }
  }
  for (const [name, columns] of Object.entries(SYSTEM_ROLE_SELECT_COLUMNS)) {
    const { rows } = await system.query<{ present: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS present',
      [name],
    );
    if (!rows[0]!.present) continue;
    for (const column of columns) {
      const granted = await system.query<{ granted: boolean }>(
        `SELECT has_column_privilege(current_user, $1, $2, 'SELECT') AS granted`,
        [name, column],
      );
      if (!granted.rows[0]!.granted) {
        failures.push({ check: 'select_grants', detail: `${name}.${column}: SELECT is missing` });
      }
    }
  }
}

async function checkNoExtraGrant(owner: Queryable, failures: Failure[]): Promise<void> {
  // Grants made to bos_system itself (aclexplode of each relation's ACL). has_table_privilege would also count
  // PUBLIC grants, and pg_stat_statements (init-dbs.sh) grants its views in schema public to PUBLIC, so a correct
  // role would fail on every real install (R-68). Role membership, the only other source, is checked below.
  const grants = await owner.query<{
    name: string;
    grantee: string;
    can_select: boolean;
    can_write: boolean;
  }>(
    `SELECT n.nspname || '.' || c.relname AS name,
            CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE 'bos_system' END AS grantee,
            bool_or(a.privilege_type = 'SELECT') AS can_select,
            bool_or(a.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')) AS can_write
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.relkind IN ('r', 'p', 'v', 'm')
        AND n.nspname = ANY($1::text[])
        AND (a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)
             OR (a.grantee = 0 AND n.nspname = ANY($3::text[])))
      GROUP BY 1, 2
      ORDER BY 1, 2`,
    [GRANT_SCHEMAS, SYSTEM_ROLE_NAME, TENANT_DATA_SCHEMAS],
  );
  const allowed = new Set([...SYSTEM_ROLE_SELECT_TABLES, SYSTEM_ROLE_PROBE_TABLE]);
  const publicGrants: string[] = [];
  for (const row of grants.rows) {
    if (row.grantee === 'PUBLIC') {
      publicGrants.push(row.name);
      continue;
    }
    if (row.can_write) {
      failures.push({ check: 'no_extra_grant', detail: `${row.name}: has a write privilege` });
    }
    if (row.can_select && !allowed.has(row.name)) {
      failures.push({ check: 'no_extra_grant', detail: `${row.name}: SELECT is not on the list` });
    }
  }
  // Column grants (pg_attribute.attacl): only a SELECT on a column of SYSTEM_ROLE_SELECT_COLUMNS, made to bos_system
  // itself, is on the list (R-09). Every other column privilege, and any made to PUBLIC, is reported.
  const columns = await owner.query<{
    relation: string;
    column_name: string;
    name: string;
    privilege: string;
    via: string;
  }>(
    `SELECT n.nspname || '.' || c.relname AS relation, a.attname AS column_name,
            n.nspname || '.' || c.relname || '.' || a.attname AS name, x.privilege_type AS privilege,
            CASE WHEN x.grantee = 0 THEN ' (to PUBLIC)' ELSE '' END AS via
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(a.attacl) x
      WHERE a.attacl IS NOT NULL
        AND n.nspname = ANY($1::text[])
        AND (x.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)
             OR (x.grantee = 0 AND n.nspname = ANY($3::text[])))
      ORDER BY 1, 2`,
    [GRANT_SCHEMAS, SYSTEM_ROLE_NAME, TENANT_DATA_SCHEMAS],
  );
  for (const row of columns.rows) {
    const listed =
      row.via === '' &&
      row.privilege === 'SELECT' &&
      (SYSTEM_ROLE_SELECT_COLUMNS[row.relation] ?? []).includes(row.column_name);
    if (listed) continue;
    failures.push({
      check: 'no_extra_grant',
      detail: `${row.name}: column privilege ${row.privilege}${row.via}`,
    });
  }
  if (publicGrants.length > 0) {
    // Visible, not silent (R-68): every role, bos_system included, can read these through PUBLIC.
    failures.push({
      check: 'no_extra_grant',
      detail: `granted to PUBLIC in a tenant data schema: ${publicGrants.join(', ')}`,
    });
  }

  const role = await owner.query<{
    rolsuper: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
    rolreplication: boolean;
    member_of: string[];
  }>(
    `SELECT r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication,
            array(SELECT g.rolname::text FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
                   WHERE m.member = r.oid ORDER BY 1) AS member_of
       FROM pg_roles r
      WHERE r.rolname = $1`,
    [SYSTEM_ROLE_NAME],
  );
  const attributes = role.rows[0];
  if (attributes === undefined) return;
  for (const attribute of ['rolsuper', 'rolcreaterole', 'rolcreatedb', 'rolreplication'] as const) {
    if (attributes[attribute]) {
      failures.push({ check: 'no_extra_grant', detail: `role attribute ${attribute} is set` });
    }
  }
  for (const group of attributes.member_of) {
    failures.push({ check: 'no_extra_grant', detail: `member of ${group}` });
  }
}

/** Serializes the probe table between two runners (two migrate jobs, or migrate and probe-system-role). */
const PROBE_TABLE_LOCK = "hashtext('bos:system-role-probe')";

async function checkBypassRls(
  system: Queryable,
  ownerPool: Pool,
  failures: Failure[],
): Promise<void> {
  const attribute = await system.query<{ rolbypassrls: boolean }>(
    'SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user',
  );
  if (attribute.rows[0]?.rolbypassrls !== true) {
    failures.push({ check: 'bypass_rls', detail: 'role attribute BYPASSRLS is not set' });
  }

  // A real read through the standard tenant policy, written out because app.current_tenant_id() may not exist yet
  // on an install being upgraded. Created and dropped outside any migration transaction.
  const policy = "tenant_id = nullif(current_setting('bos.tenant_id', true), '')::uuid";
  // One owner session for the whole table lifecycle, holding a session advisory lock.
  const owner = await ownerPool.connect();
  let locked = false;
  try {
    await owner.query(`SELECT pg_advisory_lock(${PROBE_TABLE_LOCK})`);
    locked = true;
    try {
      await owner.query(`DROP TABLE IF EXISTS ${SYSTEM_ROLE_PROBE_TABLE}`);
      await owner.query(
        `CREATE TABLE ${SYSTEM_ROLE_PROBE_TABLE} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL)`,
      );
    } catch (error) {
      if ((error as { code?: string }).code === '3F000') {
        failures.push({ check: 'bypass_rls', detail: 'schema app does not exist' });
        return;
      }
      throw error;
    }
    await owner.query(`ALTER TABLE ${SYSTEM_ROLE_PROBE_TABLE} ENABLE ROW LEVEL SECURITY`);
    await owner.query(
      `CREATE POLICY tenant_isolation ON ${SYSTEM_ROLE_PROBE_TABLE} USING (${policy}) WITH CHECK (${policy})`,
    );
    await owner.query(`GRANT SELECT ON ${SYSTEM_ROLE_PROBE_TABLE} TO ${SYSTEM_ROLE_NAME}`);
    await owner.query(
      `INSERT INTO ${SYSTEM_ROLE_PROBE_TABLE} (tenant_id) VALUES (gen_random_uuid()), (gen_random_uuid())`,
    );

    try {
      const { rows } = await system.query<{ n: number }>(
        `SELECT count(DISTINCT tenant_id)::int AS n FROM ${SYSTEM_ROLE_PROBE_TABLE}`,
      );
      const n = rows[0]!.n;
      if (n !== 2) {
        failures.push({
          check: 'bypass_rls',
          detail: `read through a tenant policy returned ${n} of 2 tenants`,
        });
      }
    } catch {
      failures.push({ check: 'bypass_rls', detail: 'read through a tenant policy failed' });
    }

    let refused = false;
    try {
      await system.query(
        `INSERT INTO ${SYSTEM_ROLE_PROBE_TABLE} (tenant_id) VALUES (gen_random_uuid())`,
      );
    } catch (error) {
      refused = (error as { code?: string }).code === '42501';
    }
    if (!refused) failures.push({ check: 'write_refused', detail: 'a write was not refused' });
  } finally {
    // Without the lock the table may be another runner's: never drop it then. A session whose lock state is not
    // known for sure (lock or unlock failed) is destroyed rather than handed back to the pool.
    let clean = locked;
    try {
      if (locked) await owner.query(`DROP TABLE IF EXISTS ${SYSTEM_ROLE_PROBE_TABLE}`);
    } finally {
      if (locked) {
        await owner.query(`SELECT pg_advisory_unlock(${PROBE_TABLE_LOCK})`).catch(() => {
          clean = false;
        });
      }
      owner.release(!clean);
    }
  }
}

const POLICY_CALL = /app\.enable_tenant_rls\(\s*'([a-z_]+\.[a-z0-9_]+)'/g;

/** File names of migrations not yet applied whose SQL calls app.enable_tenant_rls( on a table that already exists. */
export async function pendingTenantPolicyMigrations(
  ownerUrl: string,
  migrationsFolder: string = MIGRATIONS_FOLDER,
): Promise<readonly string[]> {
  const journal = JSON.parse(
    readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: { tag: string }[] };
  const migrations = readMigrationFiles({ migrationsFolder });
  if (journal.entries.length !== migrations.length) {
    throw new Error('migration journal and files differ');
  }
  const owner = createDb(ownerUrl, { max: 1 });
  try {
    const ledger = await owner.pool.query<{ present: boolean }>(
      "SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present",
    );
    const applied = new Set<string>();
    if (ledger.rows[0]!.present) {
      const { rows } = await owner.pool.query<{ hash: string }>(
        'SELECT hash FROM drizzle.__drizzle_migrations',
      );
      for (const row of rows) applied.add(row.hash);
    }
    const pending: string[] = [];
    for (const [index, migration] of migrations.entries()) {
      if (applied.has(migration.hash)) continue;
      // A new table's own migration never counts: the table does not exist before the migration runs.
      for (const match of migration.sql.join('\n').matchAll(POLICY_CALL)) {
        const { rows } = await owner.pool.query<{ present: boolean }>(
          'SELECT to_regclass($1) IS NOT NULL AS present',
          [match[1]],
        );
        if (rows[0]!.present) {
          pending.push(`${journal.entries[index]!.tag}.sql`);
          break;
        }
      }
    }
    return pending;
  } finally {
    await owner.close();
  }
}
