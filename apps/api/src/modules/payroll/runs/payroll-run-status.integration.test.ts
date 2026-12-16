// Integration test of People's PAYROLL_RUN_STATUS_PORT binding to Finance's PayrollRunStatusService (P7 unit F30; S1).
// Real: every migration, bos_app with RLS, the controller-free PayrollInputsCoreModule and its real provider line.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payroll/runs/payroll-run-status.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DB, type Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import {
  PAYROLL_RUN_STATUS_PORT,
  type PayrollRunStatusPort,
} from '../../payroll-inputs/payroll-run-status.port';
import { PayrollInputsCoreModule } from '../../payroll-inputs/payroll-inputs.core.module';
import { PayrollRunStatusService } from './payroll-run-status.service';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let port: PayrollRunStatusPort;

async function inTx<T>(pool: Pool, scope: TxScope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:payroll-run-status-test'],
      ['bos.correlation_id', `payroll-run-status-test:${randomUUID()}`],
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

async function seedEntity(): Promise<{
  scope: TxScope;
  otherScope: TxScope;
  runs: Record<'locked' | 'superseded' | 'calculated', string>;
  otherRunId: string;
}> {
  const tenant = await createTenantWithEntity(ownerPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const otherId = randomUUID();
  await inTx(ownerPool, scope, (c) =>
    c.query(
      `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
       VALUES ($1, $2, $1, $3, $3, $3, false)`,
      [otherId, scope.tenantId, `E-${otherId}`],
    ),
  );
  const otherScope = { tenantId: scope.tenantId, organizationId: otherId };
  const userId = (
    await createStaffUser(ownerPool, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      idpOrgId: tenant.idpOrgId,
    })
  ).userId;

  async function makeFiscalYear(target: TxScope): Promise<string> {
    const { rows } = await inTx(ownerPool, target, (c) =>
      c.query<{ id: string }>(
        `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
         VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
        [target.tenantId, target.organizationId],
      ),
    );
    return rows[0]!.id;
  }

  async function makeRun(
    target: TxScope,
    fyId: string,
    periodNo: number,
    status: 'locked' | 'superseded' | 'calculated',
  ): Promise<string> {
    const starts = ['2026-07-17', '2026-08-17', '2026-09-17'];
    const ends = ['2026-08-16', '2026-09-16', '2026-10-16'];
    const start = starts[periodNo - 1]!;
    const end = ends[periodNo - 1]!;
    const ids = await inTx(ownerPool, target, async (c) => {
      const fp = await c.query<{ id: string }>(
        `INSERT INTO app.fiscal_periods
           (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
         VALUES ($1, $2, $3, $4, 2083, $4, $5, $6, $7) RETURNING id`,
        [target.tenantId, target.organizationId, fyId, periodNo, `Month ${periodNo}`, start, end],
      );
      const ap = await c.query<{ id: string }>(
        `INSERT INTO app.attendance_periods
           (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
         VALUES ($1, $2, $3, $4, 2083, $5, 'locked', now(), $6) RETURNING id`,
        [target.tenantId, target.organizationId, start, end, periodNo, userId],
      );
      const reg = await c.query<{ id: string }>(
        `INSERT INTO app.payroll_input_registers
           (tenant_id, organization_id, period_id, status, locked_at, locked_by, source_digest, built_by)
         VALUES ($1, $2, $3, 'locked', now(), $4, 'digest', $4) RETURNING id`,
        [target.tenantId, target.organizationId, ap.rows[0]!.id, userId],
      );
      const run = await c.query<{ id: string }>(
        `INSERT INTO app.payroll_runs
           (tenant_id, organization_id, fiscal_period_id, kind, is_trial, input_register_id,
            input_register_version, status, prepared_by, locked_at)
         VALUES ($1, $2, $3, 'regular', false, $4, 1, $5, $6, $7) RETURNING id`,
        [
          target.tenantId,
          target.organizationId,
          fp.rows[0]!.id,
          reg.rows[0]!.id,
          status,
          userId,
          status === 'calculated' ? null : new Date().toISOString(),
        ],
      );
      return run.rows[0]!.id;
    });
    return ids;
  }

  const fyId = await makeFiscalYear(scope);
  const otherFyId = await makeFiscalYear(otherScope);
  const locked = await makeRun(scope, fyId, 1, 'locked');
  const superseded = await makeRun(scope, fyId, 2, 'superseded');
  const calculated = await makeRun(scope, fyId, 3, 'calculated');
  const otherRunId = await makeRun(otherScope, otherFyId, 1, 'locked');
  return { scope, otherScope, runs: { locked, superseded, calculated }, otherRunId };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });

  @Global()
  @Module({ providers: [{ provide: DB, useValue: db }], exports: [DB] })
  class TestDbModule {}

  const moduleRef = await Test.createTestingModule({
    imports: [TestDbModule, PayrollInputsCoreModule],
  }).compile();
  port = moduleRef.get<PayrollRunStatusPort>(PAYROLL_RUN_STATUS_PORT);
  await moduleRef.close();
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('People port asks Finance whether a run is locked (F30)', () => {
  it("S1 People's port answers from Finance's run status", async () => {
    expect(port).toBeInstanceOf(PayrollRunStatusService);
    const world = await seedEntity();
    const answer = (id: string) =>
      withTx(
        db,
        world.scope,
        systemActor('payroll-run-status-test'),
        (tx) => port.isRunLocked(tx, world.scope, id),
        { audit: 'lazy' },
      );
    await expect(answer(world.runs.locked)).resolves.toBe(true);
    await expect(answer(world.runs.superseded)).resolves.toBe(true);
    await expect(answer(world.runs.calculated)).resolves.toBe(false);
    await expect(answer(randomUUID())).resolves.toBe(false);
    await expect(answer(world.otherRunId)).resolves.toBe(false);
  });
});
