// 0304_audit_exports and 0305_audit_search (unit X-S01), with src/schema/audit-exports.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/audit-exports-schema.test.ts
//
// What must hold:
//   * the Drizzle table describes the SQL (columns, keys, checks, indexes by name), and the table is audited and
//     carries the tenant policy;
//   * checkTenancy() with its strict defaults and checkAudit() find nothing on the migrated schema;
//   * row_count is capped at 50,000 and requested_by is a user of the row's own tenant;
//   * inserts reach the audit trail.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set
// per transaction.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { auditExports } from './schema/audit-exports.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0304_audit_exports.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = { audit_exports: auditExports };

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

/** An index column list as one comparable string; an expression becomes (sql), a trailing DESC is dropped. */
const indexColumns = (list: string[]) =>
  list
    .map((c) =>
      c.includes('(')
        ? '(sql)'
        : c
            .replaceAll('"', '')
            .trim()
            .replace(/\s+DESC$/i, ''),
    )
    .join(',');

function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape: Shape = { columns: [], constraints: [], indexes: [] };
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" /.exec(line);
      if (constraint) shape.constraints.push(constraint[1] ?? '');
      else {
        const column = /^\s*"(\w+)" /.exec(line);
        if (column) shape.columns.push(column[1] ?? '');
      }
    }
    tables.set(block[1] ?? '', shape);
  }
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*)\);$/gm,
  )) {
    // Split on top-level commas only, so an expression stays one column.
    const parts = (m[3] ?? '').split(/,(?![^(]*\))/);
    tables.get(m[2] ?? '')?.indexes.push(`${m[1] ?? ''} (${indexColumns(parts)})`);
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    constraints: [
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
      ...config.checks.map((c) => c.name),
    ],
    indexes: config.indexes.map(
      (i) =>
        `${i.config.name ?? '(unnamed)'} (${i.config.columns
          .map((c) => ('name' in c ? c.name : '(sql)'))
          .join(',')})`,
    ),
  };
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});

describe('0304 and src/schema/audit-exports.ts: same columns, constraints and indexes', () => {
  const parsed = parseSql(SQL_TEXT);

  it('create the same table', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it.each(Object.keys(DRIZZLE))('%s: same columns, constraints and indexes', (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    // The primary key is inline in the SQL column line and not a named constraint on either side.
    const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
    expect(sorted(drizzleShape(table))).toEqual(sorted(sqlShape));
  });

  it('audits the table and gives it the tenant policy', () => {
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'/g)].map((m) => m[1]);
    expect(attached).toEqual(['audit_exports']);
    expect(SQL_TEXT).toContain("SELECT app.enable_tenant_rls('app.audit_exports');");
  });
});

// ---------------------------------------------------------------------------------------------
// Against a migrated database
// ---------------------------------------------------------------------------------------------

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
}

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(
  pool: Pool,
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:audit-exports-test'],
      ['bos.correlation_id', `audit-exports-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  return { tenantId, organizationId, idpOrgId };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:audit-exports-test'],
    ['bos.correlation_id', 'audit-exports-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('the migrated schema passes checkTenancy and checkAudit, and audit_exports has its tenant policy', () => {
  it('passes checkTenancy() with the strict defaults and checkAudit()', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
  });

  it('gives audit_exports the tenant_isolation policy', async () => {
    const { rows } = await owner.query<{ policyname: string }>(
      `SELECT policyname FROM pg_policies WHERE schemaname = 'app' AND tablename = 'audit_exports'`,
    );
    expect(rows.map((r) => r.policyname)).toEqual(['tenant_isolation']);
  });
});

describe('row_count is capped and requested_by belongs to the tenant', () => {
  const insert = (c: PoolClient, scope: Scope, requestedBy: string, rowCount: number) =>
    c.query<{ id: string }>(
      `INSERT INTO app.audit_exports (tenant_id, organization_id, requested_by, filters, row_count)
       VALUES ($1, $2, $3, '{}'::jsonb, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, requestedBy, rowCount],
    );

  it('refuses 50,001 rows and a user of another tenant, and audits a valid insert', async () => {
    const scope = await newScope();
    const other = await newScope();
    const { userId } = await createStaffUser(app, scope);
    const { userId: stranger } = await createStaffUser(app, other);
    await expect(inTx(app, scope, (c) => insert(c, scope, userId, 50001))).rejects.toMatchObject({
      code: '23514',
      constraint: 'audit_exports_row_count_check',
    });
    await expect(inTx(app, scope, (c) => insert(c, scope, stranger, 1))).rejects.toMatchObject({
      code: '23503',
      constraint: 'audit_exports_requested_by_fk',
    });
    const { rows } = await inTx(app, scope, (c) => insert(c, scope, userId, 50000));
    const id = rows[0]?.id ?? '';
    const audited = await owner.query<{ action: string }>(
      `SELECT action FROM audit.audit_events WHERE tenant_id = $1 AND entity_type = 'audit_exports' AND entity_id = $2`,
      [scope.tenantId, id],
    );
    expect(audited.rows.map((r) => r.action)).toEqual(['audit_exports.insert']);
  });
});

describe('audit search functions check the transaction tenant (R-08)', () => {
  const REFUSED = 'audit: bos.tenant_id is not set or is not the tenant asked for';

  it.each([
    [
      'search_events',
      'SELECT count(*)::int AS n FROM audit.search_events($1::uuid, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 10)',
    ],
    ['list_actions', 'SELECT count(*)::int AS n FROM audit.list_actions($1::uuid, NULL)'],
  ])(
    'as the app role, %s answers only for the tenant set in the transaction',
    async (_name, query) => {
      const a = await newScope();
      const b = await newScope();
      await inTx(app, a, (c) =>
        c.query(`SELECT audit.record('memo.submitted', 'memo', 'm-1', NULL, NULL, NULL)`),
      );
      // (1) matching
      const matching = await inTx(app, a, (c) => c.query<{ n: number }>(query, [a.tenantId]));
      expect(matching.rows[0]?.n).toBeGreaterThanOrEqual(1);
      // (2) absent, never set: a fresh connection outside any transaction
      await expect(app.query(query, [a.tenantId])).rejects.toMatchObject({
        code: '42501',
        message: REFUSED,
      });
      // (3) absent, empty
      await expect(
        inTx(app, a, async (c) => {
          await c.query(`SELECT set_config('bos.tenant_id', '', true)`);
          return c.query(query, [a.tenantId]);
        }),
      ).rejects.toMatchObject({ code: '42501', message: REFUSED });
      // (4) mismatched
      await expect(inTx(app, b, (c) => c.query(query, [a.tenantId]))).rejects.toMatchObject({
        code: '42501',
        message: REFUSED,
      });
    },
  );
});

describe('0305: bos_app may call the two search functions, PUBLIC may not, and the two indexes exist', () => {
  it.each([
    'audit.search_events(uuid, uuid, text, text, text, text, timestamptz, timestamptz, bigint, bigint, integer)',
    'audit.list_actions(uuid, uuid)',
  ])('%s: EXECUTE for bos_app, not for PUBLIC', async (signature) => {
    const { rows } = await owner.query<{ app: boolean; pub: boolean }>(
      `SELECT has_function_privilege('bos_app', $1, 'EXECUTE') AS app,
              has_function_privilege('public', $1, 'EXECUTE') AS pub`,
      [signature],
    );
    expect(rows[0]).toEqual({ app: true, pub: false });
  });

  it('creates both lookup indexes on audit.audit_events', async () => {
    const { rows } = await owner.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'audit' AND tablename = 'audit_events'`,
    );
    const def = (name: string) => rows.find((r) => r.indexname === name)?.indexdef ?? '';
    expect(def('audit_events_tenant_actor_occurred_idx')).toMatch(
      /\(tenant_id, actor_id, occurred_at DESC\)$/,
    );
    expect(def('audit_events_tenant_action_occurred_idx')).toMatch(
      /\(tenant_id, action, occurred_at DESC\)$/,
    );
  });
});
