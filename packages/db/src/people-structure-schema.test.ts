// 0380_people_structure (P7 unit H03), with src/schema/people-structure.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/people-structure-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL of 0380 (columns, constraint names, index names), and checkTenancy(),
//     checkAudit() and checkRls() find nothing on the migrated schema;
//   * an active position title is unique per department, a manager row names a project exactly when it is a
//     project row, nobody manages themselves, and an end date is never before its start;
//   * dated rows of one person never overlap (both ends count): primary positions, functional managers, and
//     project managers of one project;
//   * a functional manager row never closes a loop in the reporting line, on any day, also when two opposite rows
//     are written at the same time.
// Setup mirrors people-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set per
// transaction.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  employeeManagerAssignments,
  employeePositionAssignments,
  positions,
} from './schema/people-structure.js';
import {
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0380_people_structure.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  'app.positions': positions,
  'app.employee_position_assignments': employeePositionAssignments,
  'app.employee_manager_assignments': employeeManagerAssignments,
};

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    constraints: [
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
      ...config.checks.map((c) => c.name),
    ],
    indexes: config.indexes.map((i) => i.config.name ?? '(unnamed)'),
  };
}

/** The live table: columns, its foreign key, unique and check constraints, and the indexes no constraint owns. */
async function catalogShape(pool: Pool, qualified: string): Promise<Shape> {
  const [schema, table] = qualified.split('.');
  const columns = await pool.query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2`,
    [schema, table],
  );
  const constraints = await pool.query<{ name: string }>(
    `SELECT conname AS name FROM pg_catalog.pg_constraint
      WHERE conrelid = $1::regclass AND contype IN ('f', 'u', 'c')`,
    [qualified],
  );
  const indexes = await pool.query<{ name: string }>(
    `SELECT i.relname AS name
       FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
      WHERE x.indrelid = $1::regclass
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conindid = x.indexrelid)`,
    [qualified],
  );
  return {
    columns: columns.rows.map((r) => r.name),
    constraints: constraints.rows.map((r) => r.name),
    indexes: indexes.rows.map((r) => r.name),
  };
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
}

/** Opens a transaction on `c` with the actor and acting entity set (like withTx). */
async function begin(c: PoolClient, scope: Scope): Promise<void> {
  await c.query('BEGIN');
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:people-structure-schema-test'],
    ['bos.correlation_id', `people-structure-schema-test:${randomUUID()}`],
    ['bos.tenant_id', scope.tenantId],
    ['bos.organization_id', scope.organizationId],
  ]) {
    await c.query('SELECT set_config($1, $2, true)', [key, value]);
  }
}

/** Runs fn in one transaction on the app pool. */
async function inTx<T>(scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
  try {
    await begin(c, scope);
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

/** The INSERT text and values of one row; column names are SQL names. */
function insertSql(
  scope: Scope,
  table: string,
  values: Record<string, unknown>,
): [string, unknown[]] {
  const row = { tenant_id: scope.tenantId, organization_id: scope.organizationId, ...values };
  const columns = Object.keys(row);
  return [
    `INSERT INTO ${table} (${columns.map((k) => `"${k}"`).join(', ')})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(row),
  ];
}

async function insertRow(
  scope: Scope,
  table: string,
  values: Record<string, unknown>,
): Promise<string> {
  const [text, params] = insertSql(scope, table, values);
  const { rows } = await inTx(scope, (c) => c.query<{ id: string }>(text, params));
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`no row inserted into ${table}`);
  return id;
}

interface World {
  scope: Scope;
  createdBy: string;
  departmentId: string;
}

async function newWorld(): Promise<World> {
  const scope = await createTenantWithEntity(app);
  const createdBy = (await createStaffUser(app, scope)).userId;
  const departmentId = (await createDepartment(app, scope)).departmentId;
  return { scope, createdBy, departmentId };
}

const insertEmployee = (w: World) =>
  insertRow(w.scope, 'app.employees', {
    employee_no: `E-${randomUUID().slice(0, 8)}`,
    legal_name: 'Rich Moneyworth',
  });

const insertPosition = (w: World, values: Record<string, unknown> = {}) =>
  insertRow(w.scope, 'app.positions', {
    title: 'Site engineer',
    department_id: w.departmentId,
    created_by: w.createdBy,
    ...values,
  });

const positionRow = (w: World, values: Record<string, unknown>) =>
  insertRow(w.scope, 'app.employee_position_assignments', {
    created_by: w.createdBy,
    ...values,
  });

/** A functional manager row: `employee` reports to `manager` from `from` to `to`. */
const reportsTo = (w: World, employee: string, manager: string, from: string, to?: string) =>
  insertRow(w.scope, 'app.employee_manager_assignments', {
    employee_id: employee,
    manager_employee_id: manager,
    kind: 'functional',
    effective_from: from,
    effective_to: to ?? null,
    created_by: w.createdBy,
  });

/** A manual project with its customer (insert shape of projects.test.ts). */
async function insertProject(w: World): Promise<string> {
  const { partyId } = await createParty(app, {
    tenantId: w.scope.tenantId,
    kind: 'customer',
    organizationId: w.scope.organizationId,
  });
  await inTx(w.scope, (c) =>
    c.query(
      `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
       VALUES ($1, $2, $3, 'Acme Pvt. Ltd.', 'acme', 'Durbar Marg 1', 'Kathmandu')`,
      [partyId, w.scope.tenantId, `CUS-${partyId.slice(0, 8)}`],
    ),
  );
  return insertRow(w.scope, 'app.projects', {
    code: `PRJ-${randomUUID().slice(0, 8)}`,
    name: 'Website rebuild',
    origin: 'manual',
    type: 'software',
    customer_party_id: partyId,
    project_manager_user_id: w.createdBy,
    manual_reason: 'No handover yet',
  });
}

const LOOP = { code: '23514', constraint: 'employee_manager_assignments_loop_check' };

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('people structure constraints', () => {
  it('the Drizzle tables describe the SQL of 0380, and the tenancy, audit and RLS checks find nothing', async () => {
    const created = [...SQL_TEXT.matchAll(/CREATE TABLE "app"\."(\w+)"/g)].map(
      (m) => `app.${m[1] ?? ''}`,
    );
    expect(created.sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [qualified, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, qualified).toBe('app');
      expect(sorted(drizzleShape(table)), qualified).toEqual(
        sorted(await catalogShape(owner, qualified)),
      );
    }
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('D1 positions refuses a second active position with the same title in a department, and allows it once the first is retired', async () => {
    const w = await newWorld();
    const first = await insertPosition(w, { title: 'Site engineer' });
    await expect(insertPosition(w, { title: '  site ENGINEER ' })).rejects.toMatchObject({
      code: '23505',
      constraint: 'positions_tenant_org_department_active_title_unique',
    });
    await inTx(w.scope, (c) =>
      c.query(`UPDATE app.positions SET status = 'retired', retired_at = now() WHERE id = $1`, [
        first,
      ]),
    );
    await expect(insertPosition(w, { title: 'Site engineer' })).resolves.toEqual(
      expect.any(String),
    );
  });

  it('D2 a project row needs a project and a functional row none', async () => {
    const w = await newWorld();
    const [a, b] = [await insertEmployee(w), await insertEmployee(w)];
    const projectId = await insertProject(w);
    const row = (kind: string, project: string | null) =>
      insertRow(w.scope, 'app.employee_manager_assignments', {
        employee_id: a,
        manager_employee_id: b,
        kind,
        project_id: project,
        effective_from: '2026-01-01',
        created_by: w.createdBy,
      });
    const check = { code: '23514', constraint: 'employee_manager_assignments_project_check' };
    await expect(row('project', null)).rejects.toMatchObject(check);
    await expect(row('functional', projectId)).rejects.toMatchObject(check);
  });

  it('D3 an employee cannot be their own manager, and an end date before the start is refused', async () => {
    const w = await newWorld();
    const [a, b] = [await insertEmployee(w), await insertEmployee(w)];
    await expect(reportsTo(w, a, a, '2026-01-01')).rejects.toMatchObject({
      code: '23514',
      constraint: 'employee_manager_assignments_self_check',
    });
    await expect(reportsTo(w, a, b, '2026-02-01', '2026-01-31')).rejects.toMatchObject({
      code: '23514',
      constraint: 'employee_manager_assignments_dates_check',
    });
  });
});

describe('people structure overlaps', () => {
  it('D4 two primary position rows of one person may not overlap, a secondary one may', async () => {
    const w = await newWorld();
    const employeeId = await insertEmployee(w);
    const positionId = await insertPosition(w);
    await positionRow(w, {
      employee_id: employeeId,
      position_id: positionId,
      effective_from: '2026-01-01',
      effective_to: '2026-06-30',
    });
    await expect(
      positionRow(w, {
        employee_id: employeeId,
        position_id: positionId,
        effective_from: '2026-06-30',
      }),
    ).rejects.toMatchObject({
      code: '23P01',
      constraint: 'employee_position_assignments_primary_no_overlap',
    });
    await expect(
      positionRow(w, {
        employee_id: employeeId,
        position_id: positionId,
        effective_from: '2026-07-01',
      }),
    ).resolves.toEqual(expect.any(String));
    await expect(
      positionRow(w, {
        employee_id: employeeId,
        position_id: positionId,
        effective_from: '2026-03-01',
        is_primary: false,
      }),
    ).resolves.toEqual(expect.any(String));
  });

  it('D5 functional rows may not overlap; project rows overlap only within the same project', async () => {
    const w = await newWorld();
    const [a, b, c] = [await insertEmployee(w), await insertEmployee(w), await insertEmployee(w)];
    await reportsTo(w, a, b, '2026-01-01');
    await expect(reportsTo(w, a, c, '2026-05-01')).rejects.toMatchObject({
      code: '23P01',
      constraint: 'employee_manager_assignments_functional_no_overlap',
    });
    const [p1, p2] = [await insertProject(w), await insertProject(w)];
    const projectRow = (manager: string, projectId: string) =>
      insertRow(w.scope, 'app.employee_manager_assignments', {
        employee_id: a,
        manager_employee_id: manager,
        kind: 'project',
        project_id: projectId,
        effective_from: '2026-01-01',
        created_by: w.createdBy,
      });
    await projectRow(b, p1);
    await expect(projectRow(c, p2)).resolves.toEqual(expect.any(String));
    await expect(projectRow(c, p1)).rejects.toMatchObject({
      code: '23P01',
      constraint: 'employee_manager_assignments_project_no_overlap',
    });
  });
});

describe('people structure loop guard', () => {
  it('D6 refuses a direct loop', async () => {
    const w = await newWorld();
    const [a, b] = [await insertEmployee(w), await insertEmployee(w)];
    await reportsTo(w, a, b, '2026-01-01');
    await expect(reportsTo(w, b, a, '2026-01-01')).rejects.toMatchObject(LOOP);
  });

  it('D7 refuses a loop that appears only on a later start day', async () => {
    const w = await newWorld();
    const [a, b, c] = [await insertEmployee(w), await insertEmployee(w), await insertEmployee(w)];
    await reportsTo(w, a, b, '2026-01-01');
    await reportsTo(w, c, a, '2026-03-01');
    // On 2026-02-01 the chain above C is empty; on 2026-03-01 it is C -> A -> B -> C.
    await expect(reportsTo(w, b, c, '2026-02-01')).rejects.toMatchObject(LOOP);
  });

  it('D8 allows rows that touch only after one ended', async () => {
    const w = await newWorld();
    const [a, b] = [await insertEmployee(w), await insertEmployee(w)];
    await reportsTo(w, a, b, '2026-01-01', '2026-01-31');
    await expect(reportsTo(w, b, a, '2026-02-01')).resolves.toEqual(expect.any(String));
  });

  it('D10 refuses an end date moved later when that closes a loop', async () => {
    const w = await newWorld();
    const [a, b] = [await insertEmployee(w), await insertEmployee(w)];
    const ab = await reportsTo(w, a, b, '2026-01-01', '2026-01-31');
    await reportsTo(w, b, a, '2026-02-01');
    await expect(
      inTx(w.scope, (c) =>
        c.query(
          `UPDATE app.employee_manager_assignments SET effective_to = '2026-12-31' WHERE id = $1`,
          [ab],
        ),
      ),
    ).rejects.toMatchObject(LOOP);
  });

  it('D9 two opposite rows written at the same time cannot both pass', async () => {
    const w = await newWorld();
    const [a, b] = [await insertEmployee(w), await insertEmployee(w)];
    const first = await app.connect();
    const second = await app.connect();
    try {
      await begin(first, w.scope);
      await begin(second, w.scope);
      const row = (employee: string, manager: string) =>
        insertSql(w.scope, 'app.employee_manager_assignments', {
          employee_id: employee,
          manager_employee_id: manager,
          kind: 'functional',
          effective_from: '2026-01-01',
          created_by: w.createdBy,
        });
      await first.query(...row(a, b));
      const pending = second.query(...row(b, a)).then(
        () => null,
        (error: unknown) => error,
      );
      // Wait until the second insert is blocked on the guard's advisory lock.
      for (let i = 0; i < 100; i += 1) {
        const { rows } = await owner.query<{ n: string }>(
          `SELECT count(*) AS n FROM pg_catalog.pg_locks WHERE locktype = 'advisory' AND NOT granted`,
        );
        if (Number(rows[0]?.n ?? 0) > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await first.query('COMMIT');
      expect(await pending).toMatchObject(LOOP);
      await second.query('ROLLBACK');
    } finally {
      first.release();
      second.release();
    }
  });
});
