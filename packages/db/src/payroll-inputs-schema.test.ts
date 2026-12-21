// Schema and guard tests for 0470_payroll_inputs.sql and src/schema/payroll-inputs.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/payroll-inputs-schema.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  payrollInputExceptions,
  payrollInputLines,
  payrollInputRegisters,
  payrollManualInputs,
} from './schema/payroll-inputs.js';
import { createStaffUser, createTenantWithEntity, inFixtureTx } from './testing/fixtures.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
  type SchemaShapeOptions,
} from './testing/schema-shape.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0470_payroll_inputs.sql', import.meta.url),
  'utf8',
);
const SHAPE_OPTIONS: SchemaShapeOptions = { includeColumnTypes: false, alterMode: 'existing' };

interface Scope {
  tenantId: string;
  organizationId: string;
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let scope: Scope;
let user1: string;
let user2: string;
let employee1: string;
let periodId: string;

const inTx = inFixtureTx;

async function insertRow(
  table: string,
  defaults: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    ...defaults,
    ...overrides,
  };
  const cols = Object.keys(values);
  const params = cols.map((c) => values[c]);
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
  const snake = cols.map((c) => c.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`));
  const { rows } = await inTx(owner, scope, (c) =>
    c.query<Record<string, unknown>>(
      `INSERT INTO app.${table} (${snake.join(', ')}) VALUES (${placeholders}) RETURNING *`,
      params,
    ),
  );
  return rows[0] ?? {};
}

const insertManual = (overrides: Record<string, unknown> = {}) =>
  insertRow(
    'payroll_manual_inputs',
    {
      employeeId: employee1,
      periodId,
      kind: 'deduction',
      amountNpr: '250.00',
      reason: 'Uniform',
      enteredBy: user1,
    },
    overrides,
  );

const insertRegister = (overrides: Record<string, unknown> = {}) =>
  insertRow('payroll_input_registers', { periodId, builtBy: user1 }, overrides);

const insertLine = (registerId: string, overrides: Record<string, unknown> = {}) =>
  insertRow(
    'payroll_input_lines',
    {
      registerId,
      employeeId: employee1,
      kind: 'present_days',
      quantity: '1.00',
      unit: 'days',
      sourceType: 'attendance_period',
    },
    overrides,
  );

const insertException = (registerId: string, overrides: Record<string, unknown> = {}) =>
  insertRow(
    'payroll_input_exceptions',
    {
      registerId,
      code: 'no_join_date',
      severity: 'blocker',
      detail: 'The employee record has no join date.',
    },
    overrides,
  );

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
  const tenant = await createTenantWithEntity(owner);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  user1 = (
    await createStaffUser(owner, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      idpOrgId: tenant.idpOrgId,
    })
  ).userId;
  user2 = (
    await createStaffUser(owner, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      idpOrgId: tenant.idpOrgId,
    })
  ).userId;
  employee1 = randomUUID();
  await inTx(owner, scope, (c) =>
    c.query(
      `INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name)
       VALUES ($1, $2, $3, 'E1', 'Employee One')`,
      [employee1, scope.tenantId, scope.organizationId],
    ),
  );
  periodId = randomUUID();
  await inTx(owner, scope, (c) =>
    c.query(
      `INSERT INTO app.attendance_periods
         (id, tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
       VALUES ($1, $2, $3, '2026-11-17', '2026-12-15', 2083, 8, 'locked', now(), $4)`,
      [periodId, scope.tenantId, scope.organizationId, user1],
    ),
  );
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('payroll-input register schema and guards (0470)', () => {
  it('D1 the four tables, their constraints and indexes exist', async () => {
    const tables: Record<string, PgTable> = {
      payroll_manual_inputs: payrollManualInputs,
      payroll_input_registers: payrollInputRegisters,
      payroll_input_lines: payrollInputLines,
      payroll_input_exceptions: payrollInputExceptions,
    };
    const parsed = parseSql(SQL_TEXT, SHAPE_OPTIONS);
    expect([...parsed.keys()].sort()).toEqual(Object.keys(tables).sort());
    for (const [name, table] of Object.entries(tables)) {
      expect(getTableConfig(table).schema).toBe('app');
      expect(sortedTableShape(drizzleShape(table, SHAPE_OPTIONS)), name).toEqual(
        sortedTableShape(parsed.get(name) ?? emptyTableShape()),
      );
    }
    const { rows } = await owner.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'app' AND tablename = 'payroll_input_registers'
         AND indexname = 'payroll_input_registers_one_live_per_period'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.indexdef).toMatch(/UNIQUE INDEX/i);
    expect(rows[0]?.indexdef).toMatch(/WHERE/i);
  });

  it('D2 manual input checks', async () => {
    await expect(insertManual({ amountNpr: '0.00' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_manual_inputs_amount_check',
    });
    await expect(insertManual({ status: 'approved' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_manual_inputs_approved_check',
    });
    await expect(
      insertManual({
        status: 'approved',
        approvedBy: user1,
        approvedAt: '2026-12-16T10:00:00Z',
      }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_manual_inputs_sod_check',
    });
    void user2;
  });

  it('D3 one live register per period; lock and consume fields agree', async () => {
    const p2 = randomUUID();
    const p3 = randomUUID();
    const p4 = randomUUID();
    for (const [id, from, to, month] of [
      [p2, '2026-12-16', '2027-01-14', 9],
      [p3, '2027-01-15', '2027-02-12', 10],
      [p4, '2027-02-13', '2027-03-14', 11],
    ] as const) {
      await inTx(owner, scope, (c) =>
        c.query(
          `INSERT INTO app.attendance_periods
             (id, tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
           VALUES ($1, $2, $3, $4, $5, 2083, $6, 'locked', now(), $7)`,
          [id, scope.tenantId, scope.organizationId, from, to, month, user1],
        ),
      );
    }
    await insertRegister({ periodId: p2 });
    await expect(insertRegister({ periodId: p2, versionNo: 2 })).rejects.toMatchObject({
      code: '23505',
      constraint: 'payroll_input_registers_one_live_per_period',
    });
    await expect(
      insertRegister({
        periodId: p3,
        status: 'locked',
        lockedAt: '2026-12-16T10:00:00Z',
        lockedBy: user1,
      }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_input_registers_locked_check',
    });
    await expect(
      insertRegister({
        periodId: p4,
        consumedRefId: randomUUID(),
        consumedAt: '2026-12-16T10:00:00Z',
      }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_input_registers_consumed_check',
    });
  });

  it('D4 a locked register is frozen except for consume and supersede', async () => {
    const p = randomUUID();
    await inTx(owner, scope, (c) =>
      c.query(
        `INSERT INTO app.attendance_periods
           (id, tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
         VALUES ($1, $2, $3, '2027-03-15', '2027-04-13', 2083, 12, 'locked', now(), $4)`,
        [p, scope.tenantId, scope.organizationId, user1],
      ),
    );
    const reg = await insertRegister({
      periodId: p,
      status: 'locked',
      lockedAt: '2026-12-16T10:00:00Z',
      lockedBy: user1,
      sourceDigest: 'x',
    });
    const id = reg.id as string;
    await expect(
      inTx(app, scope, (c) =>
        c.query('UPDATE app.payroll_input_registers SET built_by = $1 WHERE id = $2', [user2, id]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payroll_input_registers_frozen_check' });
    const ref = randomUUID();
    await inTx(app, scope, (c) =>
      c.query(
        'UPDATE app.payroll_input_registers SET consumed_ref_id = $1, consumed_at = now() WHERE id = $2',
        [ref, id],
      ),
    );
    await expect(
      inTx(app, scope, (c) =>
        c.query(
          'UPDATE app.payroll_input_registers SET consumed_ref_id = $1, consumed_at = now() WHERE id = $2',
          [randomUUID(), id],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payroll_input_registers_frozen_check' });
    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.payroll_input_registers SET status = 'superseded' WHERE id = $1`, [id]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payroll_input_registers_frozen_check' });
    await inTx(app, scope, (c) =>
      c.query(
        `UPDATE app.payroll_input_registers SET status = 'superseded', reopen_reason = 'Fix' WHERE id = $1`,
        [id],
      ),
    );
    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.payroll_input_registers SET reopen_reason = 'Again' WHERE id = $1`, [
          id,
        ]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payroll_input_registers_frozen_check' });
    await expect(
      inTx(app, scope, (c) =>
        c.query('DELETE FROM app.payroll_input_registers WHERE id = $1', [id]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payroll_input_registers_frozen_check' });
  });

  it('D5 lines of a non-draft register cannot change', async () => {
    const pA = randomUUID();
    const pB = randomUUID();
    for (const [id, from, to, month] of [
      [pA, '2027-04-14', '2027-05-13', 1],
      [pB, '2027-05-14', '2027-06-13', 2],
    ] as const) {
      await inTx(owner, scope, (c) =>
        c.query(
          `INSERT INTO app.attendance_periods
             (id, tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
           VALUES ($1, $2, $3, $4, $5, 2084, $6, 'locked', now(), $7)`,
          [id, scope.tenantId, scope.organizationId, from, to, month, user1],
        ),
      );
    }
    const r1 = await insertRegister({ periodId: pA });
    const l1 = await insertLine(r1.id as string);
    const r2 = await insertRegister({ periodId: pB });
    const l2 = await insertLine(r2.id as string);
    await inTx(app, scope, (c) =>
      c.query(
        `UPDATE app.payroll_input_registers
            SET status = 'locked', locked_at = now(), locked_by = $1, source_digest = 'y'
          WHERE id = $2`,
        [user1, r2.id],
      ),
    );
    await expect(insertLine(r2.id as string, { kind: 'working_days' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_input_lines_locked_check',
    });
    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.payroll_input_lines SET quantity = '2.00' WHERE id = $1`, [l2.id]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payroll_input_lines_locked_check' });
    await expect(
      inTx(app, scope, (c) =>
        c.query('DELETE FROM app.payroll_input_lines WHERE id = $1', [l2.id]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payroll_input_lines_locked_check' });
    await inTx(app, scope, (c) =>
      c.query(`UPDATE app.payroll_input_lines SET quantity = '2.00' WHERE id = $1`, [l1.id]),
    );
    await inTx(owner, scope, (c) =>
      c.query('DELETE FROM app.payroll_input_registers WHERE id = $1', [r1.id]),
    );
    const gone = await owner.query('SELECT 1 FROM app.payroll_input_lines WHERE id = $1', [l1.id]);
    expect(gone.rowCount).toBe(0);
  });

  it('D6 exceptions of a non-draft register cannot change', async () => {
    const p = randomUUID();
    await inTx(owner, scope, (c) =>
      c.query(
        `INSERT INTO app.attendance_periods
           (id, tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
         VALUES ($1, $2, $3, '2027-06-14', '2027-07-13', 2084, 3, 'locked', now(), $4)`,
        [p, scope.tenantId, scope.organizationId, user1],
      ),
    );
    const r = await insertRegister({ periodId: p });
    const ex = await insertException(r.id as string);
    await inTx(app, scope, (c) =>
      c.query(
        `UPDATE app.payroll_input_registers
            SET status = 'locked', locked_at = now(), locked_by = $1, source_digest = 'z'
          WHERE id = $2`,
        [user1, r.id],
      ),
    );
    await expect(
      insertException(r.id as string, { code: 'attendance_incomplete', severity: 'warning' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_input_exceptions_locked_check',
    });
    await expect(
      inTx(app, scope, (c) =>
        c.query(
          'UPDATE app.payroll_input_exceptions SET waived_by = $1, waived_at = now(), waive_reason = $2 WHERE id = $3',
          [user1, 'ok', ex.id],
        ),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_input_exceptions_locked_check',
    });
    await expect(
      inTx(app, scope, (c) =>
        c.query('DELETE FROM app.payroll_input_exceptions WHERE id = $1', [ex.id]),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_input_exceptions_locked_check',
    });
  });

  it('D7 a line has a quantity or an amount, never both', async () => {
    const p = randomUUID();
    await inTx(owner, scope, (c) =>
      c.query(
        `INSERT INTO app.attendance_periods
           (id, tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
         VALUES ($1, $2, $3, '2027-07-14', '2027-08-12', 2084, 4, 'locked', now(), $4)`,
        [p, scope.tenantId, scope.organizationId, user1],
      ),
    );
    const r = await insertRegister({ periodId: p });
    await expect(
      insertLine(r.id as string, {
        unit: 'npr',
        quantity: '1.00',
        amountNpr: '1.00',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payroll_input_lines_value_check' });
    await expect(
      insertLine(r.id as string, { unit: 'days', amountNpr: '1.00', quantity: null }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payroll_input_lines_value_check' });
    await expect(insertLine(r.id as string, { kind: 'Bad Kind' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_input_lines_kind_check',
    });
  });
});
