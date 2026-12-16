// Integration test of the payroll_run_locked close check (P7 unit F30; test C1) on real Postgres.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payroll/runs/payroll-run-locked.check.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Db } from '../../../platform/db/db.module';
import { withTx, type TxScope } from '../../../platform/db/tx';
import { CloseCheckRegistry } from '../../gl/periods/close-check.registry';
import { PayrollRunLockedCheck } from './payroll-run-locked.check';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let check: PayrollRunLockedCheck;
let registry: CloseCheckRegistry;

async function inTx<T>(pool: Pool, scope: TxScope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:payroll-locked-check-test'],
      ['bos.correlation_id', `payroll-locked-check-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ] as const) {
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

interface Seeded {
  scope: TxScope;
  userId: string;
  period: { id: string; startDate: string; endDate: string };
}

async function seedEntity(options: {
  employees: boolean;
  lockedRun: boolean;
  month: number;
  startDate: string;
  endDate: string;
}): Promise<Seeded> {
  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(appPool, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    idpOrgId: tenant.idpOrgId,
  });
  const ids = await inTx(appPool, scope, async (c) => {
    const fy = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const fp = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, $4, 2083, $4, $5, $6, $7) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        fy.rows[0]!.id,
        options.month,
        `Month ${options.month}`,
        options.startDate,
        options.endDate,
      ],
    );
    let registerId: string | null = null;
    if (options.lockedRun) {
      const ap = await c.query<{ id: string }>(
        `INSERT INTO app.attendance_periods
           (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
         VALUES ($1, $2, $3, $4, 2083, $5, 'locked', now(), $6) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          options.startDate,
          options.endDate,
          options.month,
          userId,
        ],
      );
      const reg = await c.query<{ id: string }>(
        `INSERT INTO app.payroll_input_registers
           (tenant_id, organization_id, period_id, status, locked_at, locked_by, source_digest, built_by)
         VALUES ($1, $2, $3, 'locked', now(), $4, 'digest', $4) RETURNING id`,
        [scope.tenantId, scope.organizationId, ap.rows[0]!.id, userId],
      );
      registerId = reg.rows[0]!.id;
      await c.query(
        `INSERT INTO app.payroll_runs
           (tenant_id, organization_id, fiscal_period_id, kind, is_trial, input_register_id,
            input_register_version, status, prepared_by, locked_at)
         VALUES ($1, $2, $3, 'regular', false, $4, 1, 'locked', $5, now())`,
        [scope.tenantId, scope.organizationId, fp.rows[0]!.id, registerId, userId],
      );
    }
    if (options.employees) {
      await c.query(
        `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status)
         VALUES ($1, $2, $3, 'Worker One', 'active')`,
        [scope.tenantId, scope.organizationId, `E-${randomUUID().slice(0, 8)}`],
      );
    }
    return { periodId: fp.rows[0]!.id };
  });
  return {
    scope,
    userId,
    period: { id: ids.periodId, startDate: options.startDate, endDate: options.endDate },
  };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  db = drizzle({ client: appPool });
  registry = new CloseCheckRegistry();
  check = new PayrollRunLockedCheck(registry);
  check.onModuleInit();
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('payroll_run_locked close check (F30)', () => {
  it('C1 close check: locked regular run, no employees, or a blocker', async () => {
    expect(check.key).toBe('payroll_run_locked');
    const locked = await seedEntity({
      employees: true,
      lockedRun: true,
      month: 1,
      startDate: '2026-07-17',
      endDate: '2026-08-16',
    });
    const open = await seedEntity({
      employees: true,
      lockedRun: false,
      month: 2,
      startDate: '2026-08-17',
      endDate: '2026-09-16',
    });
    const empty = await seedEntity({
      employees: false,
      lockedRun: false,
      month: 3,
      startDate: '2026-09-17',
      endDate: '2026-10-16',
    });
    const run = (s: Seeded) =>
      withTx(
        db,
        s.scope,
        { kind: 'system', id: 'payroll-locked-check-test', correlationId: randomUUID() },
        async (tx) => {
          const results = await registry.runAll(tx, s.scope, s.period);
          const row = results.find((item) => item.key === 'payroll_run_locked');
          return row;
        },
        { audit: 'lazy' },
      );
    expect(await run(locked)).toMatchObject({
      registered: true,
      result: { ok: true, blockers: 0, detail: 'Payroll run locked' },
    });
    expect(await run(open)).toMatchObject({
      registered: true,
      result: {
        ok: false,
        blockers: 1,
        detail: 'No locked payroll run for this month',
        link: '/payroll/runs',
      },
    });
    expect(await run(empty)).toMatchObject({
      registered: true,
      result: { ok: true, blockers: 0, detail: 'No employees to pay' },
    });
  });
});
