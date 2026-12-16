import { randomUUID } from 'node:crypto';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { attendanceCorrections, attendancePeriods } from './schema/attendance-periods.js';
import { createStaffUser, createTenantWithEntity, createTwoTenants } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

interface Scope {
  tenantId: string;
  organizationId: string;
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let rlsApp: Pool;

async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:attendance-periods-schema-test'],
      ['bos.correlation_id', `attendance-periods-schema-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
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

async function insertEmployee(
  scope: Scope,
  values: { employeeNo?: string; userId?: string | null } = {},
): Promise<string> {
  const id = randomUUID();
  await inTx(app, scope, (c) =>
    c.query(
      `INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name, user_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        scope.tenantId,
        scope.organizationId,
        values.employeeNo ?? `E-${id.slice(0, 8)}`,
        'Attendance Employee',
        values.userId ?? null,
      ],
    ),
  );
  return id;
}

async function insertPeriod(
  scope: Scope,
  values: {
    periodStart: string;
    periodEnd: string;
    bsYear: number;
    bsMonth: number;
    status?: 'open' | 'locked';
    lockedAt?: string | null;
  },
): Promise<string> {
  const id = randomUUID();
  await inTx(app, scope, (c) =>
    c.query(
      `INSERT INTO app.attendance_periods
         (id, tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        scope.tenantId,
        scope.organizationId,
        values.periodStart,
        values.periodEnd,
        values.bsYear,
        values.bsMonth,
        values.status ?? 'open',
        values.lockedAt ?? null,
      ],
    ),
  );
  return id;
}

async function insertCorrection(
  scope: Scope,
  employeeId: string,
  userId: string,
  values: {
    kind?: string;
    workDate?: string;
    requestedIn?: string | null;
    requestedOut?: string | null;
    reason?: string;
    number?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  await inTx(app, scope, (c) =>
    c.query(
      `INSERT INTO app.attendance_corrections
         (id, tenant_id, organization_id, number, employee_id, work_date, kind,
          requested_in, requested_out, reason, filed_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        id,
        scope.tenantId,
        scope.organizationId,
        values.number ?? `ATC-${id.slice(0, 8)}`,
        employeeId,
        values.workDate ?? '2026-11-02',
        values.kind ?? 'missed_punch',
        values.requestedIn ?? null,
        values.requestedOut ?? null,
        values.reason ?? 'Forgot to punch in',
        userId,
      ],
    ),
  );
  return id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
  rlsApp = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await rlsApp?.end();
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('attendance periods and corrections on a migrated database', () => {
  it('D1 the Drizzle tables and migration 0465 use the same names', async () => {
    const tables = {
      attendance_periods: attendancePeriods,
      attendance_corrections: attendanceCorrections,
    };
    for (const [table, drizzleTable] of Object.entries(tables)) {
      const config = getTableConfig(drizzleTable);
      expect(config.schema).toBe('app');
      const constraints = await owner.query<{ conname: string }>(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = $1::regclass AND contype IN ('f', 'u', 'c', 'x')`,
        [`app.${table}`],
      );
      const actualConstraints = constraints.rows.map((r) => r.conname).sort();
      const expectedConstraints = [
        ...config.foreignKeys.map((fk) => fk.getName()),
        ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
        ...config.checks.map((c) => c.name),
        ...(table === 'attendance_periods' ? ['attendance_periods_no_overlap'] : []),
      ].sort();
      expect(actualConstraints, table).toEqual(expectedConstraints);
      const indexes = await owner.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'app' AND tablename = $1`,
        [table],
      );
      const actualIndexes = indexes.rows.map((r) => r.indexname);
      for (const index of config.indexes) {
        const name = index.config.name;
        if (name !== undefined) expect(actualIndexes, table).toContain(name);
      }
      if (table === 'attendance_periods') {
        expect(actualIndexes).toContain('attendance_periods_no_overlap');
      }
    }
    const periodFk = await owner.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
        WHERE conrelid = 'app.attendance_days'::regclass AND conname = 'attendance_days_period_fk'`,
    );
    expect(periodFk.rows).toHaveLength(1);
    const guard = await owner.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger
        WHERE tgrelid = 'app.attendance_days'::regclass
          AND tgname = 'attendance_days_guard' AND NOT tgisinternal`,
    );
    expect(guard.rows).toHaveLength(1);
  });

  it('D2 the database refuses impossible periods and corrections', async () => {
    const scope = await createTenantWithEntity(app);
    const { userId } = await createStaffUser(app, scope);
    const employeeId = await insertEmployee(scope, { userId });

    await expect(
      insertPeriod(scope, {
        periodStart: '2026-01-01',
        periodEnd: '2026-01-31',
        bsYear: 2082,
        bsMonth: 13,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_periods_bs_month_check' });

    await expect(
      insertPeriod(scope, {
        periodStart: '2026-01-01',
        periodEnd: '2026-01-31',
        bsYear: 2082,
        bsMonth: 1,
        status: 'locked',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_periods_locked_check' });

    await insertPeriod(scope, {
      periodStart: '2026-01-01',
      periodEnd: '2026-01-31',
      bsYear: 2082,
      bsMonth: 1,
    });
    await expect(
      insertPeriod(scope, {
        periodStart: '2026-01-31',
        periodEnd: '2026-02-28',
        bsYear: 2082,
        bsMonth: 2,
      }),
    ).rejects.toMatchObject({ code: '23P01', constraint: 'attendance_periods_no_overlap' });

    await expect(
      insertCorrection(scope, employeeId, userId, {
        kind: 'missed_punch',
        requestedIn: null,
        requestedOut: null,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_corrections_times_check' });

    await expect(
      insertCorrection(scope, employeeId, userId, {
        kind: 'wrong_time',
        requestedIn: '2026-11-02T09:00:00+05:45',
        requestedOut: '2026-11-02T09:00:00+05:45',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_corrections_times_check' });

    await expect(
      insertCorrection(scope, employeeId, userId, {
        reason: '  ',
        requestedIn: '2026-11-02T09:00:00+05:45',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_corrections_reason_check' });

    await expect(
      insertCorrection(scope, employeeId, userId, {
        kind: 'remote_work',
        requestedIn: null,
        requestedOut: null,
        reason: 'Worked remotely',
      }),
    ).resolves.toEqual(expect.any(String));
  });

  it('D3 a locked period refuses every change to its days', async () => {
    const scope = await createTenantWithEntity(app);
    const employeeOne = await insertEmployee(scope);
    const employeeTwo = await insertEmployee(scope);
    const periodId = await insertPeriod(scope, {
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      bsYear: 2082,
      bsMonth: 8,
    });
    const insertDay = (employeeId: string, workDate: string) =>
      inTx(app, scope, (c) =>
        c.query(
          `INSERT INTO app.attendance_days
             (tenant_id, organization_id, employee_id, work_date, day_kind, status)
           VALUES ($1, $2, $3, $4, 'workday', 'absent')`,
          [scope.tenantId, scope.organizationId, employeeId, workDate],
        ),
      );
    await insertDay(employeeOne, '2026-11-02');
    await insertDay(employeeOne, '2026-12-01');
    await inTx(app, scope, (c) =>
      c.query(
        `UPDATE app.attendance_periods SET status = 'locked', locked_at = now() WHERE id = $1`,
        [periodId],
      ),
    );
    const pastRow = await owner.query<{ id: string }>(
      `SELECT id FROM app.attendance_days WHERE tenant_id = $1 AND employee_id = $2 AND work_date = '2026-11-02'`,
      [scope.tenantId, employeeOne],
    );
    const curRow = await owner.query<{ id: string }>(
      `SELECT id FROM app.attendance_days WHERE tenant_id = $1 AND employee_id = $2 AND work_date = '2026-12-01'`,
      [scope.tenantId, employeeOne],
    );
    const pastId = pastRow.rows[0]?.id;
    const curId = curRow.rows[0]?.id;
    if (!pastId || !curId) throw new Error('attendance day rows were not inserted');

    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.attendance_days SET status = 'present' WHERE id = $1`, [pastId]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_days_locked_check' });

    await expect(insertDay(employeeTwo, '2026-11-01')).rejects.toMatchObject({
      code: '23514',
      constraint: 'attendance_days_locked_check',
    });

    await expect(
      inTx(app, scope, (c) => c.query(`DELETE FROM app.attendance_days WHERE id = $1`, [pastId])),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_days_locked_check' });

    await expect(
      inTx(app, scope, (c) =>
        c.query(`UPDATE app.attendance_days SET work_date = '2026-12-02' WHERE id = $1`, [pastId]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'attendance_days_locked_check' });

    await inTx(app, scope, (c) =>
      c.query(`UPDATE app.attendance_days SET status = 'present' WHERE id = $1`, [curId]),
    );

    await inTx(app, scope, (c) =>
      c.query(`UPDATE app.attendance_periods SET status = 'open', locked_at = NULL WHERE id = $1`, [
        periodId,
      ]),
    );
    await inTx(app, scope, (c) =>
      c.query(`UPDATE app.attendance_days SET status = 'present' WHERE id = $1`, [pastId]),
    );
  });

  it('D4 both tables are audited and hidden from other entities', async () => {
    const { a: a1, b: a2 } = await createTwoTenants(app);
    const { userId } = await createStaffUser(app, a1);
    const employeeId = await insertEmployee(a1, { userId });
    const periodId = await insertPeriod(a1, {
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      bsYear: 2082,
      bsMonth: 8,
    });
    const correctionId = await insertCorrection(a1, employeeId, userId, {
      requestedIn: '2026-11-02T09:15:00+05:45',
    });

    const latestAudit = async (entityType: string, entityId: string) => {
      const { rows } = await owner.query<{ action: string }>(
        `SELECT action FROM audit.audit_events
          WHERE tenant_id = $1 AND entity_type = $2 AND entity_id = $3
          ORDER BY occurred_at DESC, id DESC LIMIT 1`,
        [a1.tenantId, entityType, entityId],
      );
      return rows[0]?.action;
    };
    expect(await latestAudit('attendance_periods', periodId)).toBe('attendance_periods.insert');
    expect(await latestAudit('attendance_corrections', correctionId)).toBe(
      'attendance_corrections.insert',
    );

    const counts = await inTx(rlsApp, a2, async (c) => {
      const periods = await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.attendance_periods`,
      );
      const corrections = await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.attendance_corrections`,
      );
      return {
        periods: periods.rows[0]?.n ?? -1,
        corrections: corrections.rows[0]?.n ?? -1,
      };
    });
    expect(counts).toEqual({ periods: 0, corrections: 0 });
  });
});
