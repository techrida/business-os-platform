// 0595_salaries (P7 unit F29) and src/schema/payroll-salaries.ts. The Drizzle tables must describe the SQL: the same
// tables, columns, defaults, foreign keys, unique keys, indexes and checks. The EXCLUDE constraint
// employee_salaries_no_overlap lives in SQL only (Drizzle 0.45 has no EXCLUDE). checkTenancy, checkAudit and checkRls
// find nothing on the migrated schema. M2 proves the overlap rule; M3 proves the audit trail redacts amounts.
// Run with: pnpm --filter @bos/db exec vitest run src/payroll-salaries-schema.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  EMPLOYEE_SALARY_STATUSES,
  SALARY_STRUCTURE_STATUSES,
  employeeSalaries,
  salaryStructures,
} from './schema/payroll-salaries.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SQL_TEXT = readFileSync(new URL('../migrations/0595_salaries.sql', import.meta.url), 'utf8');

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
const SQL_ONLY = ['employee_salaries_no_overlap'];

const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');
const indexColumns = (list: string[]) =>
  list.map((c) => (c.includes('(') ? '(sql)' : c.replaceAll('"', '').trim())).join(',');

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
  salary_structures: salaryStructures,
  employee_salaries: employeeSalaries,
};

/** The quoted values of `"<column>" in ('a', 'b')` inside the named CHECK constraint. */
function checkList(constraint: string, column: string): string[] {
  const line = new RegExp(`CONSTRAINT "${constraint}" CHECK \\((.*)\\)[,;]?$`, 'm').exec(SQL_TEXT);
  if (!line) throw new Error(`no CHECK ${constraint} in the migration`);
  const list = new RegExp(`"${column}" in \\(([^)]*)\\)`).exec(line[1] ?? '');
  if (!list) throw new Error(`no "${column}" in (...) in ${constraint}`);
  return [...(list[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
}

const CONSTRAINT_NAMES = [
  'salary_structures_tenant_id_tenants_id_fk',
  'salary_structures_tenant_org_fk',
  'salary_structures_tenant_org_id_unique',
  'salary_structures_status_check',
  'salary_structures_version_check',
  'salary_structures_name_check',
  'salary_structures_tenant_org_name_unique',
  'employee_salaries_tenant_id_tenants_id_fk',
  'employee_salaries_tenant_org_fk',
  'employee_salaries_tenant_org_id_unique',
  'employee_salaries_employee_fk',
  'employee_salaries_structure_fk',
  'employee_salaries_status_check',
  'employee_salaries_approval_request_fk',
  'employee_salaries_requested_by_user_fk',
  'employee_salaries_version_check',
  'employee_salaries_period_check',
  'employee_salaries_amounts_check',
  'employee_salaries_no_overlap',
  'employee_salaries_tenant_org_employee_idx',
];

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
      ['bos.actor_id', 'system:payroll-salaries-test'],
      ['bos.correlation_id', `payroll-salaries-test:${randomUUID()}`],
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

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:payroll-salaries-test'],
    ['bos.correlation_id', 'payroll-salaries-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0595_salaries and src/schema/payroll-salaries.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('M1 salary tables have their keys, checks, index, audit and tenant rule', async () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema).toBe('app');
      expect(sorted(drizzleShape(table))).toEqual(sorted(parsed.get(name) ?? empty()));
    }
    const allNames = [...parsed.values()].flatMap((shape) => [
      ...shape.names.foreignKey.map((n) => n.split(' ')[0] ?? ''),
      ...shape.names.unique.map((n) => n.split(' ')[0] ?? ''),
      ...shape.names.check,
      ...shape.names.index.map((n) => n.split(' ')[0] ?? ''),
    ]);
    allNames.push(
      ...[...SQL_TEXT.matchAll(/ALTER TABLE "app"\."\w+" ADD CONSTRAINT "(\w+)" /g)].map(
        (m) => m[1] ?? '',
      ),
    );
    for (const name of CONSTRAINT_NAMES) expect(allNames, name).toContain(name);
    expect(SQL_TEXT).toContain(
      `ALTER TABLE "app"."employee_salaries" ADD CONSTRAINT "employee_salaries_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, "employee_id" WITH =, daterange("effective_from", "effective_to", '[)') WITH &&) WHERE ("status" = 'active');`,
    );
    expect(SQL_TEXT).toContain(`SELECT audit.attach('app.salary_structures');`);
    expect(SQL_TEXT).toContain(`SELECT audit.attach('app.employee_salaries', ARRAY['amounts']);`);
    expect(SQL_TEXT).toContain(`SELECT app.enable_tenant_rls('app.salary_structures');`);
    expect(SQL_TEXT).toContain(`SELECT app.enable_tenant_rls('app.employee_salaries');`);
    expect(checkList('salary_structures_status_check', 'status')).toEqual([
      ...SALARY_STRUCTURE_STATUSES,
    ]);
    expect(checkList('employee_salaries_status_check', 'status')).toEqual([
      ...EMPLOYEE_SALARY_STATUSES,
    ]);

    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    await expect(checkRls(owner)).resolves.toEqual([]);
  });
});

interface Base {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
  userId: string;
  employeeId: string;
  structureId: string;
}

async function base(): Promise<Base> {
  const scope = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, scope);
  const ids = await inTx(app, scope, async (c) => {
    const employee = await c.query<{ id: string }>(
      `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name)
       VALUES ($1, $2, 'E-001', 'Rich Moneyworth') RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const structure = await c.query<{ id: string }>(
      `INSERT INTO app.salary_structures (tenant_id, organization_id, name)
       VALUES ($1, $2, 'Staff A') RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    return { employeeId: employee.rows[0]!.id, structureId: structure.rows[0]!.id };
  });
  return { ...scope, userId, ...ids };
}

function insertSalary(
  b: Base,
  salary: {
    from: string;
    to?: string | null;
    status?: 'pending_approval' | 'active' | 'rejected' | 'superseded';
    amounts?: { componentId: string; amount: string }[];
  },
) {
  return inTx(app, b, (c) =>
    c.query<{ id: string }>(
      `INSERT INTO app.employee_salaries
         (tenant_id, organization_id, employee_id, effective_from, effective_to, structure_id,
          amounts, status, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9) RETURNING id`,
      [
        b.tenantId,
        b.organizationId,
        b.employeeId,
        salary.from,
        salary.to ?? null,
        b.structureId,
        JSON.stringify(salary.amounts ?? [{ componentId: randomUUID(), amount: '123456.78' }]),
        salary.status ?? 'active',
        b.userId,
      ],
    ),
  );
}

describe('employee salaries on a migrated database', () => {
  it('M2 two active salaries of one person cannot overlap', async () => {
    const b = await base();
    const first = await insertSalary(b, { from: '2026-01-01' });
    await expect(insertSalary(b, { from: '2026-06-01' })).rejects.toMatchObject({
      code: '23P01',
      constraint: 'employee_salaries_no_overlap',
    });
    await inTx(app, b, (c) =>
      c.query(`UPDATE app.employee_salaries SET effective_to = '2026-06-01' WHERE id = $1`, [
        first.rows[0]!.id,
      ]),
    );
    await expect(insertSalary(b, { from: '2026-06-01' })).resolves.toBeDefined();
    await expect(
      insertSalary(b, { from: '2026-05-01', status: 'pending_approval' }),
    ).resolves.toBeDefined();
  });

  it('M3 the audit trail redacts salary amounts', async () => {
    const b = await base();
    const inserted = await insertSalary(b, { from: '2026-01-01' });
    const salaryId = inserted.rows[0]!.id;
    const { rows } = await owner.query<{ action: string; after_text: string }>(
      `SELECT action, after::text AS after_text FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'employee_salaries' AND entity_id = $2`,
      [b.tenantId, salaryId],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.after_text).not.toContain('123456.78');
  });
});
