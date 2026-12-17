// The Drizzle schema of 0570_payroll_config (src/schema/payroll.ts) must describe the SQL: the same tables and
// columns, defaults, foreign keys (name, columns, parent table and parent columns), unique keys, indexes (name and
// columns) and checks (name only), and the same allow-lists as the exported catalogues. The EXCLUDE constraint
// payroll_component_versions_no_overlap lives in SQL only. No database is needed for the static tests; the last two
// tests run against a migrated database.
// Run with: pnpm --filter @bos/db exec vitest run src/payroll-schema.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  PAYROLL_COMPONENT_CALCS,
  PAYROLL_COMPONENT_KINDS,
  PAYROLL_COMPONENT_STATUSES,
  payrollComponentVersions,
  payrollComponents,
  payrollTables,
} from './schema/payroll.js';
import { createStaffUser, createTenantWithEntity, inFixtureTx } from './testing/fixtures.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
  type SchemaShapeOptions,
} from './testing/schema-shape.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SQL_TEXT = readFileSync(
  new URL('../migrations/0570_payroll_config.sql', import.meta.url),
  'utf8',
);

/** Constraints that live in SQL only (Drizzle 0.45 cannot express EXCLUDE). */
const SQL_ONLY = ['payroll_component_versions_no_overlap'];
const SHAPE_OPTIONS: SchemaShapeOptions = {
  includeColumnTypes: false,
  includeDefaults: true,
  sqlOnlyConstraints: SQL_ONLY,
};

const DRIZZLE: Record<string, PgTable> = {
  payroll_components: payrollComponents,
  payroll_component_versions: payrollComponentVersions,
  payroll_tables: payrollTables,
};

/** The quoted values of `"<column>" in ('a', 'b')` inside the named CHECK constraint. */
function checkList(constraint: string, column: string): string[] {
  const line = new RegExp(`CONSTRAINT "${constraint}" CHECK \\((.*)\\)[,;]?$`, 'm').exec(SQL_TEXT);
  if (!line) throw new Error(`no CHECK ${constraint} in the migration`);
  const list = new RegExp(`"${column}" in \\(([^)]*)\\)`).exec(line[1] ?? '');
  if (!list) throw new Error(`no "${column}" in (...) in ${constraint}`);
  return [...(list[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
}

describe('0570_payroll_config and src/schema/payroll.ts', () => {
  const parsed = parseSql(SQL_TEXT, SHAPE_OPTIONS);

  it('S1 matches the migration', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema).toBe('app');
      expect(sortedTableShape(drizzleShape(table, SHAPE_OPTIONS))).toEqual(
        sortedTableShape(parsed.get(name) ?? emptyTableShape(true)),
      );
    }
    expect(SQL_TEXT).toContain(
      `ALTER TABLE "app"."payroll_component_versions" ADD CONSTRAINT "payroll_component_versions_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "component_id" WITH =, daterange("effective_from", "effective_to", '[)') WITH &&);`,
    );
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\);/g)].map(
      (m) => m[1] ?? '',
    );
    expect(attached.sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('S2 keeps the allow-lists equal to the exported lists', () => {
    expect(checkList('payroll_components_kind_check', 'kind')).toEqual([
      ...PAYROLL_COMPONENT_KINDS,
    ]);
    expect(checkList('payroll_components_calc_check', 'calc')).toEqual([
      ...PAYROLL_COMPONENT_CALCS,
    ]);
    expect(checkList('payroll_components_status_check', 'status')).toEqual([
      ...PAYROLL_COMPONENT_STATUSES,
    ]);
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
}

const inTx = inFixtureTx;

async function insertEntity(tenantId: string): Promise<string> {
  const id = randomUUID();
  await app.query(
    `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
     VALUES ($1, $2, $1, $3, $3, $3, false)`,
    [id, tenantId, `E-${id}`],
  );
  return id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:payroll-config-test'],
    ['bos.correlation_id', 'payroll-config-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('payroll configuration on a migrated database', () => {
  async function component(scope: Scope, code = 'BASIC'): Promise<{ id: string; userId: string }> {
    const { userId } = await createStaffUser(app, {
      ...scope,
      idpOrgId: await idpOrgOf(scope.tenantId),
    });
    const { rows } = await inTx(app, scope, (c) =>
      c.query<{ id: string }>(
        `INSERT INTO app.payroll_components (tenant_id, organization_id, code, name, kind, calc)
         VALUES ($1, $2, $3, 'Basic salary', 'earning', 'fixed') RETURNING id`,
        [scope.tenantId, scope.organizationId, code],
      ),
    );
    const row = rows[0];
    if (row === undefined) throw new Error('no payroll component row');
    return { id: row.id, userId };
  }

  async function idpOrgOf(tenantId: string): Promise<string> {
    const { rows } = await app.query<{ idp_org_id: string }>(
      'SELECT idp_org_id FROM app.users WHERE tenant_id = $1 LIMIT 1',
      [tenantId],
    );
    const existing = rows[0]?.idp_org_id;
    if (existing !== undefined) return existing;
    const { rows: orgs } = await app.query<{ id: string }>(
      `SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND kind = 'staff' LIMIT 1`,
      [tenantId],
    );
    if (orgs[0] === undefined) throw new Error('no staff idp org');
    return orgs[0].id;
  }

  it('S3 refuses overlapping versions of one component', async () => {
    const scope = await createTenantWithEntity(app);
    const { id: componentId, userId } = await component(scope);
    const insertVersion = (from: string, to: string | null) =>
      inTx(app, scope, (c) =>
        c.query(
          `INSERT INTO app.payroll_component_versions
             (tenant_id, organization_id, component_id, effective_from, effective_to, created_by)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [scope.tenantId, scope.organizationId, componentId, from, to, userId],
        ),
      );
    await insertVersion('2026-01-01', '2026-07-01');
    await insertVersion('2026-07-01', null);
    await expect(insertVersion('2026-06-01', null)).rejects.toMatchObject({
      code: '23P01',
      constraint: 'payroll_component_versions_no_overlap',
    });
  });

  it('S4 refuses a code that differs only in case and rows that are not a list', async () => {
    const scope = await createTenantWithEntity(app);
    await component(scope, 'Basic');
    await expect(component(scope, 'BASIC')).rejects.toMatchObject({
      code: '23505',
      constraint: 'payroll_components_tenant_org_code_unique',
    });
    await expect(
      inTx(app, scope, (c) =>
        c.query(
          `INSERT INTO app.payroll_tables (tenant_id, organization_id, key, effective_from, rows)
           VALUES ($1, $2, 'tax', '2026-01-01', '{}'::jsonb)`,
          [scope.tenantId, scope.organizationId],
        ),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_tables_rows_check',
    });
    const other: Scope = {
      tenantId: scope.tenantId,
      organizationId: await insertEntity(scope.tenantId),
    };
    const inserted = await component(other, 'BASIC');
    expect(inserted.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
