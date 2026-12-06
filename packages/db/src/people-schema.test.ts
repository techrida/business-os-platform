// 0370_employees and 0372_people_ops_tables (P7 unit H02), with src/schema/people.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/people-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL (columns, constraint names, index names) of the five tables;
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * an employee number is unique per entity, a login has one live employee per entity, an employee has one
//     active primary bank account, and the recalc queue and job runs keep one row per key;
//   * the audit trail never holds a personal, identity or account column.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set
// per transaction.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  attendanceRecalcQueue,
  employeeBankAccounts,
  employeeIdentifiers,
  employees,
  peopleJobRuns,
} from './schema/people.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = ['0370_employees', '0372_people_ops_tables']
  .map((name) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
  .join('\n');

const DRIZZLE: Record<string, PgTable> = {
  'app.employees': employees,
  'app.employee_identifiers': employeeIdentifiers,
  'app.employee_bank_accounts': employeeBankAccounts,
  'ops.attendance_recalc_queue': attendanceRecalcQueue,
  'ops.people_job_runs': peopleJobRuns,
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
      ['bos.actor_id', 'system:people-schema-test'],
      ['bos.correlation_id', `people-schema-test:${randomUUID()}`],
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

const newScope = (): Promise<Scope> => createTenantWithEntity(app);

/** A second legal entity of the scope's tenant. */
async function insertEntity(scope: Scope): Promise<Scope> {
  const id = randomUUID();
  await inTx(app, { tenantId: scope.tenantId, organizationId: id }, (c) =>
    c.query(
      `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
       VALUES ($1, $2, $1, $3, $3, $3, false)`,
      [id, scope.tenantId, `E-${id}`],
    ),
  );
  return { ...scope, organizationId: id };
}

async function staffUser(scope: Scope): Promise<string> {
  return (await createStaffUser(app, scope)).userId;
}

/** Inserts one row as bos_app and returns its id. Column names are SQL names. */
async function insertRow(
  scope: Scope,
  table: string,
  values: Record<string, unknown>,
): Promise<string> {
  const row = { tenant_id: scope.tenantId, organization_id: scope.organizationId, ...values };
  const columns = Object.keys(row);
  const { rows } = await inTx(app, scope, (c) =>
    c.query<{ id: string }>(
      `INSERT INTO ${table} (${columns.map((k) => `"${k}"`).join(', ')})
       VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(row),
    ),
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`no row inserted into ${table}`);
  return id;
}

const insertEmployee = (scope: Scope, values: Record<string, unknown> = {}) =>
  insertRow(scope, 'app.employees', {
    employee_no: `E-${randomUUID().slice(0, 8)}`,
    legal_name: 'Anita Break',
    ...values,
  });

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0370/0372 and src/schema/people.ts', () => {
  it('D1 the Drizzle tables describe the SQL of 0370 and 0372', async () => {
    const created = [...SQL_TEXT.matchAll(/CREATE TABLE "(app|ops)"\."(\w+)"/g)].map(
      (m) => `${m[1] ?? ''}.${m[2] ?? ''}`,
    );
    expect(created.sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [qualified, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, qualified).toBe(qualified.split('.')[0]);
      expect(sorted(drizzleShape(table)), qualified).toEqual(
        sorted(await catalogShape(owner, qualified)),
      );
    }
  });
});

describe('employee tables on a migrated database', () => {
  it('D2 checkTenancy, checkAudit and checkRls find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('D3 an employee number is unique per entity and free in another', async () => {
    const a1 = await newScope();
    await insertEmployee(a1, { employee_no: 'E-0001' });
    await expect(insertEmployee(a1, { employee_no: 'E-0001' })).rejects.toMatchObject({
      code: '23505',
      constraint: 'employees_tenant_org_employee_no_unique',
    });
    const a2 = await insertEntity(a1);
    await expect(insertEmployee(a2, { employee_no: 'E-0001' })).resolves.toEqual(
      expect.any(String),
    );
  });

  it('D4 a login has at most one live employee per entity', async () => {
    const a1 = await newScope();
    const userId = await staffUser(a1);
    const first = await insertEmployee(a1, { user_id: userId, status: 'active' });
    await expect(insertEmployee(a1, { user_id: userId })).rejects.toMatchObject({
      code: '23505',
      constraint: 'employees_tenant_org_user_live_unique',
    });
    await expect(
      inTx(app, a1, (c) =>
        c.query(`UPDATE app.employees SET status = 'exited' WHERE id = $1`, [first]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'employees_exit_check' });
    await inTx(app, a1, (c) =>
      c.query(
        `UPDATE app.employees SET status = 'exited', exit_date = '2026-11-30', exit_reason = 'Resigned'
          WHERE id = $1`,
        [first],
      ),
    );
    await expect(insertEmployee(a1, { user_id: userId })).resolves.toEqual(expect.any(String));
  });

  it('D5 one active primary bank account per employee', async () => {
    const a1 = await newScope();
    const createdBy = await staffUser(a1);
    const employeeId = await insertEmployee(a1);
    const account = (values: Record<string, unknown>) =>
      insertRow(a1, 'app.employee_bank_accounts', {
        employee_id: employeeId,
        bank_name: 'Himal Bank',
        account_name: 'Anita Break',
        account_number_enc: Buffer.from('sealed'),
        last4: '7890',
        created_by: createdBy,
        ...values,
      });
    await account({ is_primary: true });
    await expect(account({ is_primary: true })).rejects.toMatchObject({
      code: '23505',
      constraint: 'employee_bank_accounts_one_primary_per_employee',
    });
    await expect(
      account({
        is_primary: true,
        status: 'retired',
        retired_at: new Date('2026-11-30T00:00:00Z'),
      }),
    ).resolves.toEqual(expect.any(String));
    await expect(account({ status: 'retired' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'employee_bank_accounts_retired_at_check',
    });
    await expect(account({ account_number_enc: null })).rejects.toMatchObject({
      code: '23514',
      constraint: 'employee_bank_accounts_purged_check',
    });
  });

  it('D6 the recalc queue keeps one row per employee and day', async () => {
    const a1 = await newScope();
    const employeeId = await insertEmployee(a1);
    const queue = (reason: string) =>
      insertRow(a1, 'ops.attendance_recalc_queue', {
        employee_id: employeeId,
        work_date: '2026-12-01',
        reason,
      });
    await queue('import');
    await expect(queue('manual')).rejects.toMatchObject({
      code: '23505',
      constraint: 'attendance_recalc_queue_tenant_org_employee_date_unique',
    });
    await expect(
      insertRow(a1, 'ops.attendance_recalc_queue', {
        employee_id: employeeId,
        work_date: '2026-12-02',
        reason: 'other',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_recalc_queue_reason_check' });
    const run = () =>
      insertRow(a1, 'ops.people_job_runs', { job: 'people.daily', run_date: '2026-12-05' });
    await run();
    await expect(run()).rejects.toMatchObject({
      code: '23505',
      constraint: 'people_job_runs_tenant_org_job_date_unique',
    });
  });

  it('D7 the audit trail never holds a redacted column', async () => {
    const a1 = await newScope();
    const userId = await staffUser(a1);
    const employeeId = await insertEmployee(a1, {
      gender: 'female',
      personal_email: 'anita@example.test',
      date_of_birth: '1990-04-12',
      current_address: JSON.stringify({ line1: 'Ward 4', country: 'NP' }),
    });
    const identifierId = await insertRow(a1, 'app.employee_identifiers', {
      employee_id: employeeId,
      kind: 'pan',
      value_enc: Buffer.from('sealed-pan'),
      last4: '6789',
      updated_by: userId,
    });
    const bankId = await insertRow(a1, 'app.employee_bank_accounts', {
      employee_id: employeeId,
      bank_name: 'Himal Bank',
      account_name: 'Anita Break',
      account_number_enc: Buffer.from('sealed-account'),
      last4: '7890',
      is_primary: true,
      created_by: userId,
    });
    await inTx(app, a1, (c) =>
      c.query(`UPDATE app.employees SET personal_phone = '9800000000' WHERE id = $1`, [employeeId]),
    );

    const { rows } = await owner.query<{
      action: string;
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    }>(
      `SELECT action, before, after FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_id = ANY($2::text[]) ORDER BY occurred_at, id`,
      [a1.tenantId, [employeeId, identifierId, bankId]],
    );
    expect(rows.map((r) => r.action).sort()).toEqual([
      'employee_bank_accounts.insert',
      'employee_identifiers.insert',
      'employees.insert',
      'employees.update',
    ]);
    const redacted = [
      'gender',
      'personal_email',
      'date_of_birth',
      'personal_phone',
      'current_address',
      'value_enc',
      'account_number_enc',
    ];
    for (const row of rows) {
      for (const side of [row.before, row.after]) {
        for (const key of redacted) expect(side ?? {}, row.action).not.toHaveProperty(key);
      }
    }
  });
});
