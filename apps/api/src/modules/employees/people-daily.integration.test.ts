// Integration test of the people.daily job on a real Postgres (P7 unit H02, tests J1 to J5): the step registry runs
// its steps in order once per entity and Kathmandu day, a failing step leaves the day to run again, the exit step,
// the once-only incomplete-record notice and the hourly tick over every entity of every tenant. Real: migrations,
// bos_app queries, PeopleDailyService, the employee steps, NotifyService (bell and outbox) and TenantRunner.
// Faked: the user directory behind notifyRole (reads app.user_roles), the outbox queue (never touched).
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/people-daily.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { RoleKey } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, employees } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { UserDirectory } from '../../platform/authz/user-directory';
import type { CoreConfig } from '../../platform/config/config';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { TenantRunner } from '../../platform/db/tenant-run';
import { NotifyService } from '../../platform/notify/notify.service';
import { employeeExitStep, employeeRecordIncompleteStep } from './employees.daily';
import { PeopleDailyProcessor } from './people-daily.processor';
import { PeopleDailyService, type PeopleDailyStep } from './people-daily.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;
let idpOrgId = '';

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpOrgId = tenant.idpOrgId;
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

let employeeSeq = 0;

/** An employee row written straight to the table; returns its id. */
function insertEmployee(values: Partial<typeof employees.$inferInsert> = {}): Promise<string> {
  employeeSeq += 1;
  return inTx(async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo: `E-${String(employeeSeq).padStart(4, '0')}`,
        legalName: `Person ${employeeSeq}`,
        employmentType: 'permanent',
        status: 'active',
        joinDate: '2026-01-05',
        ...values,
      })
      .returning({ id: employees.id });
    return row!.id;
  });
}

/** The status of an employee, read as owner. */
async function statusOf(id: string): Promise<string | undefined> {
  const { rows } = await ownerPool.query<{ status: string }>(
    'SELECT status FROM app.employees WHERE id = $1',
    [id],
  );
  return rows[0]?.status;
}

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

  it('J3 the exit step exits only records whose exit date has passed', async () => {
    const passed = await insertEmployee({ exitDate: '2026-12-04', exitReason: 'Moved abroad' });
    const today = await insertEmployee({ exitDate: '2026-12-05', exitReason: 'Moved abroad' });
    const staying = await insertEmployee();

    const exited = await inTx((tx) => employeeExitStep().run(tx, scope, '2026-12-05'));

    expect(exited).toBe(1);
    expect(await statusOf(passed)).toBe('exited');
    expect(await statusOf(today)).toBe('active');
    expect(await statusOf(staying)).toBe('active');
  });

  it('J4 HR is told once about a record incomplete for more than 7 days', async () => {
    const { userId: founderId } = await createStaffUser(appPool, {
      ...scope,
      idpOrgId,
      roleKeys: ['founder'],
    });
    // The holders of a role, read from app.user_roles in the step's transaction; every holder has an address, so
    // the email is rendered and its link checked against the template's areas.
    const directory = {
      userIdsWithRole: async (where: TxScope, role: RoleKey, q?: Db | DbTransaction) => {
        const result = await (q ?? db).execute<{ user_id: string }>(
          sql`SELECT user_id FROM app.user_roles WHERE tenant_id = ${where.tenantId} AND role_key = ${role}`,
        );
        return result.rows.map((r) => r.user_id);
      },
      emailOf: () => Promise.resolve('hr@example.test'),
    } as unknown as UserDirectory;
    const notify = new NotifyService(
      db,
      {
        WORKSPACE_PUBLIC_URL: 'https://workspace.example.com',
        PORTAL_PUBLIC_URL: 'https://portal.example.com',
      } as CoreConfig,
      directory,
      {} as Queue,
    );
    const stale = await insertEmployee({
      recordComplete: false,
      createdAt: new Date('2026-11-20T04:00:00Z'),
    });
    await insertEmployee({ recordComplete: false, createdAt: new Date('2026-12-01T04:00:00Z') });
    await insertEmployee({ recordComplete: true, createdAt: new Date('2026-11-20T04:00:00Z') });

    const step = employeeRecordIncompleteStep(notify);
    expect(await inTx((tx) => step.run(tx, scope, '2026-12-05'))).toBe(1);
    await inTx((tx) => step.run(tx, scope, '2026-12-05'));

    const { rows } = await ownerPool.query<{ user_id: string; dedupe_key: string }>(
      `SELECT user_id, dedupe_key FROM app.notifications
        WHERE tenant_id = $1 AND dedupe_key LIKE 'people.record.incomplete:%'`,
      [scope.tenantId],
    );
    expect(rows).toEqual([{ user_id: founderId, dedupe_key: `people.record.incomplete:${stale}` }]);
  });

  it('J5 the hourly tick runs each entity of each tenant once a day', async () => {
    const first = await createTenantWithEntity(appPool);
    const second = await createTenantWithEntity(appPool);
    const extraEntity = randomUUID();
    await withTx(
      db,
      { tenantId: first.tenantId, organizationId: first.organizationId },
      systemActor('test'),
      async (tx) =>
        await tx.execute(
          sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
              VALUES (${extraEntity}, ${first.tenantId}, ${extraEntity}, ${`E-${extraEntity}`},
                      ${`E-${extraEntity}`}, ${`E-${extraEntity}`}, false)`,
        ),
    );
    const mine = new Set([first.tenantId, second.tenantId]);
    const calls: string[] = [];
    const daily = new PeopleDailyService();
    daily.registerStep({
      key: 'test.count',
      order: 10,
      run: (_tx, where) => {
        if (mine.has(where.tenantId)) calls.push(where.organizationId);
        return Promise.resolve(1);
      },
    });
    const processor = new PeopleDailyProcessor(new TenantRunner(db), daily);

    await processor.tick(new Date('2026-12-05T06:00:00Z'));
    await processor.tick(new Date('2026-12-05T06:00:00Z'));

    expect([...calls].sort()).toEqual(
      [first.organizationId, extraEntity, second.organizationId].sort(),
    );
    const { rows } = await ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ops.people_job_runs
        WHERE tenant_id = ANY($1::uuid[]) AND job = 'people.daily' AND run_date = '2026-12-05'`,
      [[first.tenantId, second.tenantId]],
    );
    expect(rows[0]!.n).toBe(3);
  });

  it("J6 the tick fails when an entity fails, after the other entities' days ran", async () => {
    const tenant = await createTenantWithEntity(appPool);
    // Entities run in id order: the broken one sorts first, so the healthy one's run proves the tick went on.
    const broken = `00000000-0000-4000-8000-${randomUUID().slice(-12)}`;
    expect(broken < tenant.organizationId).toBe(true);
    await withTx(
      db,
      { tenantId: tenant.tenantId, organizationId: tenant.organizationId },
      systemActor('test'),
      async (tx) =>
        await tx.execute(
          sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
              VALUES (${broken}, ${tenant.tenantId}, ${broken}, ${`E-${broken}`},
                      ${`E-${broken}`}, ${`E-${broken}`}, false)`,
        ),
    );
    const daily = new PeopleDailyService();
    daily.registerStep({
      key: 'test.breaks',
      order: 10,
      run: (_tx, where) =>
        where.organizationId === broken
          ? Promise.reject(new Error('step failed'))
          : Promise.resolve(1),
    });
    const processor = new PeopleDailyProcessor(new TenantRunner(db), daily);

    await expect(processor.tick(new Date('2026-12-03T06:00:00Z'))).rejects.toThrow(broken);

    const healthy = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
    expect(await runRows(healthy, '2026-12-03')).toHaveLength(1);
    expect(
      await runRows({ tenantId: tenant.tenantId, organizationId: broken }, '2026-12-03'),
    ).toEqual([]);
  });
});
