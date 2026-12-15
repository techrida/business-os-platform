// The Drizzle schema of 0570_payroll_config (src/schema/payroll.ts) must describe the SQL: the same tables and
// columns, defaults, foreign keys (name, columns, parent table and parent columns), unique keys, indexes (name and
// columns) and checks (name only), and the same allow-lists as the exported catalogues. The EXCLUDE constraint
// payroll_component_versions_no_overlap lives in SQL only. No database is needed for the static tests; the last two
// tests run against a migrated database.
// Run with: pnpm --filter @bos/db exec vitest run src/payroll-schema.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  PAYROLL_COMPONENT_CALCS,
  PAYROLL_COMPONENT_KINDS,
  PAYROLL_COMPONENT_STATUSES,
  payrollComponentVersions,
  payrollComponents,
  payrollTables,
} from './schema/payroll.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SQL_TEXT = readFileSync(
  new URL('../migrations/0570_payroll_config.sql', import.meta.url),
  'utf8',
);

type Kind = 'foreignKey' | 'unique' | 'check' | 'index';

interface Shape {
  columns: string[];
  defaults: string[];
  names: Record<Kind, string[]>;
}

const empty = (): Shape => ({
  columns: [],
  defaults: [],
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

/** Constraints that live in SQL only (Drizzle 0.45 cannot express EXCLUDE). */
const SQL_ONLY = ['payroll_component_versions_no_overlap'];

/** `"a", "b"` -> `a,b`. */
const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');

/** An index column list as one comparable string; an expression such as lower("code") becomes (sql). */
const indexColumns = (list: string[]) =>
  list.map((c) => (c.includes('(') ? '(sql)' : c.replaceAll('"', '').trim())).join(',');

/** One comparable line per constraint: the name, plus its columns (and parent, for a foreign key). */
function sqlEntry(kind: Kind, name: string, definition: string): string {
  if (kind === 'foreignKey') {
    const m = /^FOREIGN KEY \(([^)]*)\) REFERENCES "app"\."(\w+)"\(([^)]*)\)/.exec(definition);
    if (!m) throw new Error(`unparsed foreign key ${name}: ${definition}`);
    return `${name} (${cols(m[1] ?? '')}) -> ${m[2] ?? ''}(${cols(m[3] ?? '')})`;
  }
  if (kind === 'unique') {
    const m = /^UNIQUE\(([^)]*)\)/.exec(definition);
    if (!m) throw new Error(`unparsed unique key ${name}: ${definition}`);
    return `${name} (${cols(m[1] ?? '')})`;
  }
  return name;
}

function kindOf(definition: string): Kind {
  if (definition.startsWith('FOREIGN KEY')) return 'foreignKey';
  if (definition.startsWith('UNIQUE')) return 'unique';
  if (definition.startsWith('CHECK')) return 'check';
  throw new Error(`unknown constraint: ${definition}`);
}

/** Tables, columns, defaults and named constraints/indexes, read from the migration text. */
function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  const shapeOf = (table: string) => {
    const shape = tables.get(table) ?? empty();
    tables.set(table, shape);
    return shape;
  };
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape = shapeOf(block[1] ?? '');
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" (.*)$/.exec(line);
      if (constraint) {
        const kind = kindOf(constraint[2] ?? '');
        shape.names[kind].push(sqlEntry(kind, constraint[1] ?? '', constraint[2] ?? ''));
        continue;
      }
      const column = /^\s*"(\w+)" /.exec(line);
      if (column) {
        shape.columns.push(column[1] ?? '');
        if (/\bDEFAULT\b/.test(line)) shape.defaults.push(column[1] ?? '');
      }
    }
  }
  for (const m of text.matchAll(/ALTER TABLE "app"\."(\w+)" ADD CONSTRAINT "(\w+)" (.*);/g)) {
    if (SQL_ONLY.includes(m[2] ?? '')) continue;
    const kind = kindOf(m[3] ?? '');
    shapeOf(m[1] ?? '').names[kind].push(sqlEntry(kind, m[2] ?? '', m[3] ?? ''));
  }
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*)\);$/gm,
  )) {
    // Split on top-level commas only, so lower("code") stays one column.
    const parts = (m[3] ?? '').split(/,(?![^(]*\))/);
    shapeOf(m[2] ?? '').names.index.push(`${m[1] ?? ''} (${indexColumns(parts)})`);
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    defaults: config.columns.filter((c) => c.hasDefault).map((c) => c.name),
    names: {
      foreignKey: config.foreignKeys.map((fk) => {
        const ref = fk.reference();
        const parent = getTableConfig(ref.foreignTable).name;
        const own = ref.columns.map((c) => c.name).join(',');
        const theirs = ref.foreignColumns.map((c) => c.name).join(',');
        return `${fk.getName()} (${own}) -> ${parent}(${theirs})`;
      }),
      unique: config.uniqueConstraints.map(
        (u) => `${u.getName() ?? '(unnamed)'} (${u.columns.map((c) => c.name).join(',')})`,
      ),
      check: config.checks.map((c) => c.name),
      index: config.indexes.map(
        (i) =>
          `${i.config.name ?? '(unnamed)'} (${i.config.columns
            .map((c) => ('name' in c ? c.name : '(sql)'))
            .join(',')})`,
      ),
    },
  };
}

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  defaults: [...shape.defaults].sort(),
  names: {
    foreignKey: [...shape.names.foreignKey].sort(),
    unique: [...shape.names.unique].sort(),
    check: [...shape.names.check].sort(),
    index: [...shape.names.index].sort(),
  },
});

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
  const parsed = parseSql(SQL_TEXT);

  it('S1 matches the migration', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema).toBe('app');
      expect(sorted(drizzleShape(table))).toEqual(sorted(parsed.get(name) ?? empty()));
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

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:payroll-config-test'],
      ['bos.correlation_id', `payroll-config-test:${randomUUID()}`],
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
