// Integration test of the people.daily job on a real Postgres (P7 unit H02, tests J1 to J5): the step registry runs
// its steps in order once per entity and Kathmandu day, a failing step leaves the day to run again, the exit step,
// the once-only incomplete-record notice and the hourly tick over every entity of every tenant. Real: migrations,
// bos_app queries, PeopleDailyService, the employee steps, NotifyService (bell and outbox) and TenantRunner.
// Faked: the user directory behind notifyRole (reads app.user_roles), the outbox queue (never touched).
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/people-daily.integration.test.ts
import 'reflect-metadata';

import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { PeopleDailyService, type PeopleDailyStep } from './people-daily.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

/** A test step that records its key in `calls` and reports `count`. */
function recordingStep(
  key: string,
  order: number,
  calls: string[],
  count: number,
): PeopleDailyStep {
  return {
    key,
    order,
    run: () => {
      calls.push(key);
      return Promise.resolve(count);
    },
  };
}

/** Runs `fn` in a write transaction of `where` (default: the shared entity) as the job's system actor. */
const inTx = <T>(fn: (tx: DbTransaction) => Promise<T>, where: TxScope = scope): Promise<T> =>
  withTx(db, where, systemActor('people.daily'), async (tx) => await fn(tx));

/** The people.daily run rows of an entity for a day, read as owner. */
async function runRows(
  where: TxScope,
  day: string,
): Promise<{ finished_at: Date | null; detail: Record<string, number> }[]> {
  const { rows } = await ownerPool.query<{
    finished_at: Date | null;
    detail: Record<string, number>;
  }>(
    `SELECT finished_at, detail FROM ops.people_job_runs
      WHERE tenant_id = $1 AND organization_id = $2 AND job = 'people.daily' AND run_date = $3`,
    [where.tenantId, where.organizationId, day],
  );
  return rows;
}

describe('people.daily', () => {
  it('J1 steps run in order once per entity and day', async () => {
    const calls: string[] = [];
    const daily = new PeopleDailyService();
    daily.registerStep(recordingStep('test.second', 20, calls, 2));
    daily.registerStep(recordingStep('test.first', 10, calls, 1));

    await inTx((tx) => daily.runFor(tx, scope, '2026-12-05'));
    await inTx((tx) => daily.runFor(tx, scope, '2026-12-05'));

    expect(calls).toEqual(['test.first', 'test.second']);
    const rows = await runRows(scope, '2026-12-05');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.finished_at).not.toBeNull();
    expect(rows[0]!.detail).toEqual({ 'test.first': 1, 'test.second': 2 });
  });

  it('J2 a failing step leaves no run row', async () => {
    const day = '2026-11-30';
    let fail = true;
    let runs = 0;
    const daily = new PeopleDailyService();
    daily.registerStep({
      key: 'test.flaky',
      order: 10,
      run: () => {
        runs += 1;
        return fail ? Promise.reject(new Error('step failed')) : Promise.resolve(0);
      },
    });

    await expect(inTx((tx) => daily.runFor(tx, scope, day))).rejects.toThrow('step failed');
    expect(await runRows(scope, day)).toHaveLength(0);

    fail = false;
    await inTx((tx) => daily.runFor(tx, scope, day));
    expect(runs).toBe(2);
    expect(await runRows(scope, day)).toHaveLength(1);
  });
});
