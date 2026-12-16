// Schema and guard tests for 0470_payroll_inputs.sql and src/schema/payroll-inputs.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/payroll-inputs-schema.test.ts
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  payrollInputExceptions,
  payrollInputLines,
  payrollInputRegisters,
  payrollManualInputs,
} from './schema/payroll-inputs.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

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

async function inTx<T>(pool: Pool, s: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:payroll-inputs-schema-test'],
      ['bos.correlation_id', `payroll-inputs-schema-test:${randomUUID()}`],
      ['bos.tenant_id', s.tenantId],
      ['bos.organization_id', s.organizationId],
    ]) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const value = await fn(c);
    await c.query('COMMIT');
    return value;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function insertManual(
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    employeeId: employee1,
    periodId,
    kind: 'deduction',
    amountNpr: '250.00',
    reason: 'Uniform',
    enteredBy: user1,
    ...overrides,
  };
  const cols = Object.keys(values);
  const params = cols.map((c) => values[c]);
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
  const snake = cols.map((c) => c.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`));
  const { rows } = await inTx(owner, scope, (c) =>
    c.query<Record<string, unknown>>(
      `INSERT INTO app.payroll_manual_inputs (${snake.join(', ')}) VALUES (${placeholders}) RETURNING *`,
      params,
    ),
  );
  return rows[0] ?? {};
}

async function insertRegister(
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    periodId,
    builtBy: user1,
    ...overrides,
  };
  const cols = Object.keys(values);
  const params = cols.map((c) => values[c]);
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
  const snake = cols.map((c) => c.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`));
  const { rows } = await inTx(owner, scope, (c) =>
    c.query<Record<string, unknown>>(
      `INSERT INTO app.payroll_input_registers (${snake.join(', ')}) VALUES (${placeholders}) RETURNING *`,
      params,
    ),
  );
  return rows[0] ?? {};
}

async function insertLine(
  registerId: string,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    registerId,
    employeeId: employee1,
    kind: 'present_days',
    quantity: '1.00',
    unit: 'days',
    sourceType: 'attendance_period',
    ...overrides,
  };
  const cols = Object.keys(values);
  const params = cols.map((c) => values[c]);
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
  const snake = cols.map((c) => c.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`));
  const { rows } = await inTx(owner, scope, (c) =>
    c.query<Record<string, unknown>>(
      `INSERT INTO app.payroll_input_lines (${snake.join(', ')}) VALUES (${placeholders}) RETURNING *`,
      params,
    ),
  );
  return rows[0] ?? {};
}

async function insertException(
  registerId: string,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    registerId,
    code: 'no_join_date',
    severity: 'blocker',
    detail: 'The employee record has no join date.',
    ...overrides,
  };
  const cols = Object.keys(values);
  const params = cols.map((c) => values[c]);
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
  const snake = cols.map((c) => c.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`));
  const { rows } = await inTx(owner, scope, (c) =>
    c.query<Record<string, unknown>>(
      `INSERT INTO app.payroll_input_exceptions (${snake.join(', ')}) VALUES (${placeholders}) RETURNING *`,
      params,
    ),
  );
  return rows[0] ?? {};
}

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
    const tables = {
      payroll_manual_inputs: payrollManualInputs,
      payroll_input_registers: payrollInputRegisters,
      payroll_input_lines: payrollInputLines,
      payroll_input_exceptions: payrollInputExceptions,
    };
    expect(Object.keys(tables)).toHaveLength(4);
    const expectedConstraints: Record<string, string[]> = {
      payroll_manual_inputs: [
        'payroll_manual_inputs_pkey',
        'payroll_manual_inputs_tenant_id_unique',
        'payroll_manual_inputs_tenant_org_id_unique',
        'payroll_manual_inputs_tenant_id_tenants_id_fk',
        'payroll_manual_inputs_tenant_org_fk',
        'payroll_manual_inputs_employee_fk',
        'payroll_manual_inputs_period_fk',
        'payroll_manual_inputs_entered_by_user_fk',
        'payroll_manual_inputs_approved_by_user_fk',
        'payroll_manual_inputs_kind_check',
        'payroll_manual_inputs_status_check',
        'payroll_manual_inputs_amount_check',
        'payroll_manual_inputs_approved_check',
        'payroll_manual_inputs_sod_check',
        'payroll_manual_inputs_version_check',
      ],
      payroll_input_registers: [
        'payroll_input_registers_pkey',
        'payroll_input_registers_tenant_id_unique',
        'payroll_input_registers_tenant_org_id_unique',
        'payroll_input_registers_tenant_org_period_version_unique',
        'payroll_input_registers_tenant_id_tenants_id_fk',
        'payroll_input_registers_tenant_org_fk',
        'payroll_input_registers_period_fk',
        'payroll_input_registers_built_by_user_fk',
        'payroll_input_registers_locked_by_user_fk',
        'payroll_input_registers_status_check',
        'payroll_input_registers_locked_check',
        'payroll_input_registers_consumed_check',
        'payroll_input_registers_version_no_check',
        'payroll_input_registers_version_check',
      ],
      payroll_input_lines: [
        'payroll_input_lines_pkey',
        'payroll_input_lines_tenant_id_unique',
        'payroll_input_lines_tenant_org_id_unique',
        'payroll_input_lines_tenant_id_tenants_id_fk',
        'payroll_input_lines_tenant_org_fk',
        'payroll_input_lines_register_fk',
        'payroll_input_lines_employee_fk',
        'payroll_input_lines_kind_check',
        'payroll_input_lines_unit_check',
        'payroll_input_lines_value_check',
        'payroll_input_lines_source_type_check',
      ],
      payroll_input_exceptions: [
        'payroll_input_exceptions_pkey',
        'payroll_input_exceptions_tenant_id_unique',
        'payroll_input_exceptions_tenant_org_id_unique',
        'payroll_input_exceptions_tenant_id_tenants_id_fk',
        'payroll_input_exceptions_tenant_org_fk',
        'payroll_input_exceptions_register_fk',
        'payroll_input_exceptions_employee_fk',
        'payroll_input_exceptions_waived_by_user_fk',
        'payroll_input_exceptions_code_check',
        'payroll_input_exceptions_severity_check',
        'payroll_input_exceptions_waived_check',
        'payroll_input_exceptions_version_check',
      ],
    };
    const expectedIndexes: Record<string, string[]> = {
      payroll_manual_inputs: [
        'payroll_manual_inputs_pkey',
        'payroll_manual_inputs_tenant_id_unique',
        'payroll_manual_inputs_tenant_org_id_unique',
        'payroll_manual_inputs_tenant_org_period_idx',
      ],
      payroll_input_registers: [
        'payroll_input_registers_pkey',
        'payroll_input_registers_tenant_id_unique',
        'payroll_input_registers_tenant_org_id_unique',
        'payroll_input_registers_tenant_org_period_version_unique',
        'payroll_input_registers_one_live_per_period',
      ],
      payroll_input_lines: [
        'payroll_input_lines_pkey',
        'payroll_input_lines_tenant_id_unique',
        'payroll_input_lines_tenant_org_id_unique',
        'payroll_input_lines_tenant_org_register_employee_idx',
        'payroll_input_lines_tenant_org_source_idx',
      ],
      payroll_input_exceptions: [
        'payroll_input_exceptions_pkey',
        'payroll_input_exceptions_tenant_id_unique',
        'payroll_input_exceptions_tenant_org_id_unique',
        'payroll_input_exceptions_tenant_org_register_idx',
      ],
    };
    for (const table of Object.keys(tables)) {
      const constraints = await owner.query<{ conname: string }>(
        `SELECT conname FROM pg_constraint WHERE conrelid = $1::regclass`,
        [`app.${table}`],
      );
      expect(constraints.rows.map((r) => r.conname).sort(), table).toEqual(
        [...(expectedConstraints[table] ?? [])].sort(),
      );
      const indexes = await owner.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'app' AND tablename = $1`,
        [table],
      );
      expect(indexes.rows.map((r) => r.indexname).sort(), table).toEqual(
        [...(expectedIndexes[table] ?? [])].sort(),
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
