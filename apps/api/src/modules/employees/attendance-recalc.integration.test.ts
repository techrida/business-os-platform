// Integration test of the attendance recalculation queue on a real Postgres (P7 unit H02, test Q1): new (employee,
// day) rows are added, known ones skipped and keep their first reason. Real: migrations, bos_app queries.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/attendance-recalc.integration.test.ts
import 'reflect-metadata';

import { createTenantWithEntity, employees } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { enqueueAttendanceRecalc } from './attendance-recalc';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;
let employeeId = '';

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  employeeId = await withTx(db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo: 'E-0001',
        legalName: 'Anita Break',
        employmentType: 'permanent',
        status: 'active',
        joinDate: '2026-01-05',
      })
      .returning({ id: employees.id });
    return row!.id;
  });
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('enqueueAttendanceRecalc', () => {
  it('Q1 the recalc queue adds new days and skips known ones', async () => {
    const enqueue = (days: string[], reason: 'import' | 'manual') =>
      withTx(
        db,
        scope,
        systemActor('test'),
        async (tx) =>
          await enqueueAttendanceRecalc(
            tx,
            scope,
            days.map((workDate) => ({ employeeId, workDate })),
            reason,
          ),
      );

    expect(await enqueue(['2026-12-01', '2026-12-02'], 'import')).toBe(2);
    expect(await enqueue(['2026-12-02', '2026-12-03'], 'manual')).toBe(1);
    expect(await enqueue([], 'manual')).toBe(0);

    const { rows } = await ownerPool.query<{ work_date: string; reason: string }>(
      `SELECT work_date::text AS work_date, reason FROM ops.attendance_recalc_queue
        WHERE employee_id = $1 ORDER BY work_date`,
      [employeeId],
    );
    expect(rows).toEqual([
      { work_date: '2026-12-01', reason: 'import' },
      { work_date: '2026-12-02', reason: 'import' },
      { work_date: '2026-12-03', reason: 'manual' },
    ]);
  });
});
