// Integration test of leave accrual and year close on a real Postgres (P7 unit H11, tests W8, W9, W11, W12): a monthly
// run prorated by days employed, re-runs that add nothing, carry-forward and expiry at year close, and the daily step.
// Real: migrations, bos_app queries, the leave services. Faked: the caller and the clock (test/harness.ts).
// Run: pnpm --filter @bos/api exec vitest run src/modules/leave/leave-accrual.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { leaveYears, peopleJobRuns, scoped } from '@bos/db';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import {
  addDays,
  carryExpiryDay,
  dayCount,
  employedDays,
  fromHundredths,
  prorate,
} from '@bos/people-rules';
import { createTestDatabase } from '@bos/db/testing';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TxScope } from '../../platform/db/tx';
import type { EmployeeRow } from '../employees/employees.service';
import { PeopleDailyService } from '../employees/people-daily.service';
import type { WriteLeaveEntry } from './leave-balances.service';
import { bounds } from './leave-years.service';
import { leaveAccrualStep, leaveYearCloseStep } from './leave.daily';
import {
  HR,
  M,
  createEntity,
  createLeaveWorld,
  inTx,
  insertEmployee,
  ledgerOf,
  monthlyRule,
  seedDefaultTypes,
  typeIdOf,
  type LeaveWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/** The test database with a bos_app pool for the services and a no-RLS pool for seeding. */
async function openWorld(): Promise<LeaveWorld<Pool>> {
  const testDb = await createTestDatabase();
  const appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  const seedPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
  return createLeaveWorld({
    testDb,
    appPool,
    seedPool,
    db: drizzle({ client: appPool }),
    seedDb: drizzle({ client: seedPool }),
  });
}

let world: LeaveWorld<Pool>;
const people: Record<'e1' | 'e2' | 'e3' | 'e4' | 'e5', EmployeeRow> = {} as never;
let annualId = '';
/** The leave year covering M (2083/84). */
let yearId = '';
let runId = '';

const runCount = async (id: string): Promise<{ status: string; employees_count: number }> => {
  const { rows } = await world.seedPool.query<{ status: string; employees_count: number }>(
    'SELECT status, employees_count FROM app.leave_accrual_runs WHERE id = $1',
    [id],
  );
  return rows[0]!;
};

/** An open leave year covering `day`, made through the service as HR. */
async function openYearOf(
  day: string,
): Promise<{ id: string; startDate: string; endDate: string }> {
  const b = bounds('fiscal_year', day);
  return world.years.create({ label: b.label, startDate: b.start, endDate: b.end });
}

/** Annual leave earning 1.50 a month from 2026-01-01, activated, in the caller's entity. */
async function activeAnnual(scope: TxScope): Promise<string> {
  const id = await typeIdOf(world, scope, 'annual');
  const start = await world.config.getType(id);
  const withRule = await world.config.addPolicy(id, {
    expectedVersion: start.version,
    policy: monthlyRule('1.50', '2026-01-01'),
  });
  await world.config.activate(id, { expectedVersion: withRule.version });
  return id;
}

beforeAll(async () => {
  world = await openWorld();
  const scope = world.scopeA1;
  await seedDefaultTypes(world, scope);
  people.e1 = await insertEmployee(world, scope, {
    joinDate: '2020-01-01',
    gender: 'female',
    employmentType: 'permanent',
    userId: world.userU1,
  });
  people.e2 = await insertEmployee(world, scope, {
    joinDate: addDays(M.start, 15),
    gender: 'male',
    employmentType: 'contract',
  });
  people.e3 = await insertEmployee(world, scope, { joinDate: null });
  people.e4 = await insertEmployee(world, scope, {
    joinDate: '2020-01-01',
    status: 'exited',
    exitDate: addDays(M.start, -10),
    exitReason: 'Left before the period',
  });
  people.e5 = await insertEmployee(world, world.scopeA2, { joinDate: '2020-01-01' });
});

beforeEach(() => {
  world.current.scope = world.scopeA1;
  world.current.userId = world.userU1;
  world.current.grants = HR;
});

afterAll(async () => {
  await world?.close();
});

describe('LeaveAccrualService', () => {
  it('W8 a monthly run credits each eligible employee, prorated', async () => {
    const scope = world.scopeA1;
    yearId = (await openYearOf(M.start)).id;
    annualId = await activeAnnual(scope);

    const run = await inTx(world, scope, (tx) =>
      world.accrual.runPeriod(tx, scope, M.start, M.end, null),
    );
    runId = run.id;
    expect(run).toMatchObject({ status: 'completed', employeesCount: 3 });

    const credit = async (e: EmployeeRow) =>
      (await ledgerOf(world, e.id)).filter((r) => r.entryKind === 'accrual').map((r) => r.days);
    expect(await credit(people.e1)).toEqual(['1.50']);
    const e2Days = employedDays(
      {
        joinDate: people.e2.joinDate,
        exitDate: people.e2.exitDate,
        gender: people.e2.gender,
        employmentType: people.e2.employmentType,
      },
      M.start,
      M.end,
    );
    expect(await credit(people.e2)).toEqual([
      fromHundredths(prorate(150, e2Days, dayCount(M.start, M.end))),
    ]);
    expect(await credit(people.e3)).toEqual(['1.50']);
    expect(await credit(people.e4)).toEqual([]);
    expect(await credit(people.e5)).toEqual([]);
    const accrualRows = await ledgerOf(world, people.e1.id);
    expect(accrualRows[0]).toMatchObject({
      leaveTypeId: annualId,
      leaveYearId: yearId,
      sourceType: 'leave_accrual_run',
      sourceId: runId,
    });
  });

  it('W9 running the same period again adds nothing; a later joiner is added', async () => {
    const scope = world.scopeA1;
    const again = await inTx(world, scope, (tx) =>
      world.accrual.runPeriod(tx, scope, M.start, M.end, null),
    );
    expect(again.id).toBe(runId);
    expect(await runCount(runId)).toEqual({ status: 'completed', employees_count: 3 });
    expect(
      (await ledgerOf(world, people.e1.id)).filter((r) => r.entryKind === 'accrual'),
    ).toHaveLength(1);

    const e6 = await insertEmployee(world, scope, { joinDate: M.start });
    await inTx(world, scope, (tx) => world.accrual.runPeriod(tx, scope, M.start, M.end, null));
    expect((await ledgerOf(world, e6.id)).map((r) => [r.entryKind, r.days])).toEqual([
      ['accrual', '1.50'],
    ]);
    expect(
      (await ledgerOf(world, people.e1.id)).filter((r) => r.entryKind === 'accrual'),
    ).toHaveLength(1);
    expect(await runCount(runId)).toEqual({ status: 'completed', employees_count: 4 });
  });

  it('W11 closing a year carries up to the cap and expires the rest; carried days expire later', async () => {
    const scope = world.scopeA1;
    // Y is 2082/83 (it ended 2026-07-16); Y+1 is the year of W8.
    const y = await openYearOf('2026-07-16');
    const next = await world.years.list();
    const nextYear = next.find((r) => r.id === yearId)!;
    expect(y.endDate).toBe(addDays(nextYear.startDate, -1));

    const study = await world.config.createType({
      key: 'study',
      name: 'Study leave',
      paid: true,
      sensitive: false,
    });
    await world.config.addPolicy(study.id, {
      expectedVersion: study.version,
      policy: {
        effectiveFrom: '2025-01-01',
        accrualMethod: 'none',
        carryForwardCapDays: '5.00',
        carryForwardExpiryMonths: 3,
        eligibility: {},
        allowHalfDay: true,
        allowNegative: false,
        countNonWorkingDays: false,
        payrollImpact: 'none',
      },
    });
    const write = (entry: WriteLeaveEntry) =>
      inTx(world, scope, (tx) => world.balances.writeEntry(tx, scope, entry));
    await write({
      employeeId: people.e1.id,
      leaveTypeId: study.id,
      leaveYearId: y.id,
      entryKind: 'opening',
      days: '12.00',
      effectiveDate: y.startDate,
      sourceType: 'manual',
      sourceId: null,
      createdBy: world.userU1,
    });

    // R-92: the active annual rule requires the final monthly run to complete before close.
    const lastMonth = bsMonthOfDay(y.endDate);
    const last = bsMonthRange(lastMonth.bsYear, lastMonth.bsMonth);
    await inTx(world, scope, (tx) =>
      world.accrual.runPeriod(tx, scope, last.start, last.end, null),
    );
    const close = () => inTx(world, scope, (tx) => world.years.closeEnded(tx, scope, '2026-07-17'));
    expect(await close()).toBeGreaterThanOrEqual(2);
    const { rows: closed } = await world.seedPool.query<{
      status: string;
      closed_by: string | null;
    }>('SELECT status, closed_by FROM app.leave_years WHERE id = $1', [y.id]);
    expect(closed[0]).toEqual({ status: 'closed', closed_by: null });
    // Rows written in one transaction share created_at, so compare them in a fixed order.
    const studyRows = async () =>
      (await ledgerOf(world, people.e1.id))
        .filter((r) => r.leaveTypeId === study.id)
        .map((r) => [
          r.entryKind,
          r.days,
          r.leaveYearId === y.id ? 'Y' : 'Y+1',
          r.sourceId === y.id,
        ])
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    expect(await studyRows()).toEqual([
      ['carry_forward', '5.00', 'Y+1', true],
      ['expiry', '-7.00', 'Y', true],
      ['opening', '12.00', 'Y', false],
    ]);

    const expiry = carryExpiryDay(
      nextYear.startDate,
      3,
      (bsYear, bsMonth) => bsMonthRange(bsYear, bsMonth).start,
      bsMonthOfDay,
    )!;
    await write({
      employeeId: people.e1.id,
      leaveTypeId: study.id,
      leaveYearId: yearId,
      entryKind: 'taken',
      days: '-1.00',
      effectiveDate: addDays(nextYear.startDate, 10),
      sourceType: 'leave_request',
      sourceId: randomUUID(),
      createdBy: world.userU1,
    });
    const expire = () => inTx(world, scope, (tx) => world.years.expireCarried(tx, scope, expiry));
    expect(await expire()).toBe(1);
    expect(await studyRows()).toEqual([
      ['carry_forward', '5.00', 'Y+1', true],
      ['expiry', '-4.00', 'Y+1', true],
      ['expiry', '-7.00', 'Y', true],
      ['opening', '12.00', 'Y', false],
      ['taken', '-1.00', 'Y+1', false],
    ]);

    expect(await close()).toBe(0);
    expect(await expire()).toBe(0);
    expect(await studyRows()).toHaveLength(5);
  });

  it('keeps an ended year open after a failed final accrual and retries after the next month', async () => {
    const scope = await createEntity(world.seedDb, world.scopeA1.tenantId);
    world.current.scope = scope;
    await seedDefaultTypes(world, scope);
    const employee = await insertEmployee(world, scope, { joinDate: '2020-01-01' });
    const type = await activeAnnual(scope);
    const year = await openYearOf('2026-07-16');
    await openYearOf('2026-07-17');
    const accrual = leaveAccrualStep(world.config, world.accrual, world.years);
    const close = leaveYearCloseStep(world.years);
    const firstDay = addDays(year.endDate, 1);
    const failed = vi
      .spyOn(world.accrual, 'runPeriod')
      .mockRejectedValueOnce(new Error('test failure'));
    try {
      await inTx(world, scope, async (tx) => {
        await accrual.run(tx, scope, firstDay);
        await close.run(tx, scope, firstDay);
      });
      expect((await world.years.list()).find((y) => y.id === year.id)?.status).toBe('open');
      await expect(world.years.close(year.id, { expectedVersion: 1 })).rejects.toMatchObject({
        status: 409,
      });
    } finally {
      failed.mockRestore();
    }

    const retryDay = addDays(firstDay, 45);
    await inTx(world, scope, async (tx) => {
      await accrual.run(tx, scope, retryDay);
      await close.run(tx, scope, retryDay);
    });
    expect((await world.years.list()).find((y) => y.id === year.id)?.status).toBe('closed');
    expect(
      (await ledgerOf(world, employee.id)).filter(
        (row) =>
          row.leaveYearId === year.id && row.leaveTypeId === type && row.entryKind === 'accrual',
      ),
    ).toMatchObject([{ days: '1.50' }]);
  });

  it('closes years in order and settles expired carry before rolling the balance forward', async () => {
    const scope = await createEntity(world.seedDb, world.scopeA1.tenantId);
    world.current.scope = scope;
    const employee = await insertEmployee(world, scope, { joinDate: '2020-01-01' });
    const [old, middle, next] = [
      await openYearOf('2025-07-16'),
      await openYearOf('2026-07-16'),
      await openYearOf('2026-07-17'),
    ];
    const type = await world.config.createType({
      key: 'study',
      name: 'Study leave',
      paid: true,
      sensitive: false,
    });
    await world.config.addPolicy(type.id, {
      expectedVersion: type.version,
      policy: {
        ...monthlyRule('1.50', '2024-01-01'),
        accrualMethod: 'none',
        accrualDays: null,
        carryForwardExpiryMonths: 3,
      },
    });
    await expect(world.years.close(middle.id, { expectedVersion: 1 })).rejects.toMatchObject({
      status: 409,
    });
    await inTx(world, scope, (tx) =>
      world.balances.writeEntry(tx, scope, {
        employeeId: employee.id,
        leaveTypeId: type.id,
        leaveYearId: old.id,
        entryKind: 'opening',
        days: '5.00',
        effectiveDate: old.startDate,
        sourceType: 'manual',
        sourceId: null,
        createdBy: world.userU1,
      }),
    );
    await inTx(world, scope, (tx) => world.years.closeEnded(tx, scope, '2026-07-17'));
    const years = await world.years.list();
    expect(years.find((y) => y.id === old.id)?.status).toBe('closed');
    expect(years.find((y) => y.id === middle.id)?.status).toBe('closed');
    const ledger = await ledgerOf(world, employee.id);
    expect(
      ledger.filter((row) => row.leaveYearId === middle.id && row.entryKind === 'expiry'),
    ).toMatchObject([{ days: '-5.00' }]);
    expect(ledger.filter((row) => row.leaveYearId === next.id)).toEqual([]);
  });

  it('never carries into an already closed destination year', async () => {
    const scope = await createEntity(world.seedDb, world.scopeA1.tenantId);
    world.current.scope = scope;
    const year = await openYearOf('2025-07-16');
    const next = await openYearOf('2026-07-16');
    // Fixture for a historical out-of-order closure made before R-92.
    await inTx(world, scope, async (tx) => {
      await tx
        .update(leaveYears)
        .set({ status: 'closed', closedAt: new Date() })
        .where(scoped(scope).where(leaveYears, eq(leaveYears.id, next.id)));
    });
    await expect(world.years.close(year.id, { expectedVersion: 1 })).rejects.toMatchObject({
      status: 409,
    });
    await inTx(world, scope, (tx) => world.years.closeEnded(tx, scope, '2026-07-17'));
    expect((await world.years.list()).find((y) => y.id === year.id)?.status).toBe('open');
  });

  it('settles each overdue predecessor before crediting its successor under a cap', async () => {
    const scope = await createEntity(world.seedDb, world.scopeA1.tenantId);
    world.current.scope = scope;
    await seedDefaultTypes(world, scope);
    const employee = await insertEmployee(world, scope, { joinDate: '2020-01-01' });
    const old = await openYearOf('2025-07-16');
    const middle = await openYearOf('2026-07-16');
    await openYearOf('2026-07-17');
    const typeId = await typeIdOf(world, scope, 'annual');
    const type = await world.config.getType(typeId);
    const ruled = await world.config.addPolicy(typeId, {
      expectedVersion: type.version,
      policy: monthlyRule('1.50', '2024-01-01', {
        maxBalanceDays: '10.00',
        carryForwardCapDays: '10.00',
      }),
    });
    await world.config.activate(typeId, { expectedVersion: ruled.version });
    await inTx(world, scope, (tx) =>
      world.balances.writeEntry(tx, scope, {
        employeeId: employee.id,
        leaveTypeId: typeId,
        leaveYearId: old.id,
        entryKind: 'opening',
        days: '10.00',
        effectiveDate: old.startDate,
        sourceType: 'manual',
        sourceId: null,
        createdBy: world.userU1,
      }),
    );
    const finalMonth = bsMonthOfDay(middle.endDate);
    const period = bsMonthRange(finalMonth.bsYear, finalMonth.bsMonth);
    await expect(
      world.accrual.run({ periodStart: period.start, periodEnd: period.end }),
    ).rejects.toMatchObject({
      status: 409,
    });
    const accrual = leaveAccrualStep(world.config, world.accrual, world.years);
    const close = leaveYearCloseStep(world.years);
    await inTx(world, scope, async (tx) => {
      await accrual.run(tx, scope, '2026-07-17');
      await close.run(tx, scope, '2026-07-17');
    });
    const ledger = await ledgerOf(world, employee.id);
    expect(ledger.filter((row) => row.leaveYearId === middle.id)).toMatchObject([
      { entryKind: 'carry_forward', days: '10.00' },
    ]);
    expect((await world.years.list()).find((y) => y.id === middle.id)?.status).toBe('closed');
  });

  it('expires due carried leave before the final accrual uses the balance cap', async () => {
    const scope = await createEntity(world.seedDb, world.scopeA1.tenantId);
    world.current.scope = scope;
    await seedDefaultTypes(world, scope);
    const employee = await insertEmployee(world, scope, { joinDate: '2020-01-01' });
    const old = await openYearOf('2025-07-16');
    const middle = await openYearOf('2026-07-16');
    await openYearOf('2026-07-17');
    const typeId = await typeIdOf(world, scope, 'annual');
    const type = await world.config.getType(typeId);
    const ruled = await world.config.addPolicy(typeId, {
      expectedVersion: type.version,
      policy: monthlyRule('1.50', '2024-01-01', {
        maxBalanceDays: '10.00',
        carryForwardCapDays: '10.00',
        carryForwardExpiryMonths: 3,
      }),
    });
    await world.config.activate(typeId, { expectedVersion: ruled.version });
    await inTx(world, scope, (tx) =>
      world.balances.writeEntry(tx, scope, {
        employeeId: employee.id,
        leaveTypeId: typeId,
        leaveYearId: old.id,
        entryKind: 'opening',
        days: '10.00',
        effectiveDate: old.startDate,
        sourceType: 'manual',
        sourceId: null,
        createdBy: world.userU1,
      }),
    );
    const accrual = leaveAccrualStep(world.config, world.accrual, world.years);
    const close = leaveYearCloseStep(world.years);
    await inTx(world, scope, async (tx) => {
      await accrual.run(tx, scope, '2026-07-17');
      await close.run(tx, scope, '2026-07-17');
    });
    const ledger = (await ledgerOf(world, employee.id)).filter(
      (row) => row.leaveYearId === middle.id,
    );
    expect(ledger).toHaveLength(3);
    expect(ledger.find((row) => row.entryKind === 'expiry')?.days).toBe('-10.00');
    expect(ledger.find((row) => row.entryKind === 'accrual')?.days).toBe('1.50');
  });

  it('rejects unsupported new year dates and keeps daily accrual working with a legacy year', async () => {
    const scope = await createEntity(world.seedDb, world.scopeA1.tenantId);
    world.current.scope = scope;
    await expect(
      world.years.create({ label: 'Unsupported', startDate: '1800-01-01', endDate: '1800-12-31' }),
    ).rejects.toMatchObject({ status: 400 });
    await inTx(world, scope, async (tx) => {
      await tx.insert(leaveYears).values({
        ...scope,
        label: 'Legacy',
        startDate: '1800-01-01',
        endDate: '1800-12-31',
        basis: 'fiscal_year',
      });
    });
    await seedDefaultTypes(world, scope);
    const employee = await insertEmployee(world, scope, { joinDate: '2020-01-01' });
    const old = await openYearOf('2025-07-16');
    const middle = await openYearOf('2026-07-16');
    const current = await openYearOf(M.start);
    const typeId = await activeAnnual(scope);

    // The legacy gap must not block either manual or automatic closure of this separate chain.
    expect(await world.years.close(old.id, { expectedVersion: 1 })).toMatchObject({
      status: 'closed',
    });
    const daily = new PeopleDailyService();
    daily.registerStep(leaveAccrualStep(world.config, world.accrual, world.years));
    daily.registerStep(leaveYearCloseStep(world.years));
    const rollover = addDays(middle.endDate, 1);
    await inTx(world, scope, (tx) => daily.runFor(tx, scope, rollover));
    expect((await world.years.list()).find((y) => y.id === middle.id)?.status).toBe('closed');
    expect((await world.years.list()).find((y) => y.label === 'Legacy')?.status).toBe('open');
    const detail = await inTx(world, scope, async (tx) => {
      const [row] = await tx
        .select({ detail: peopleJobRuns.detail })
        .from(peopleJobRuns)
        .where(
          and(
            eq(peopleJobRuns.tenantId, scope.tenantId),
            eq(peopleJobRuns.organizationId, scope.organizationId),
            eq(peopleJobRuns.runDate, rollover),
          ),
        );
      return row?.detail;
    });
    expect(detail).toEqual({ 'leave.accrual': 1, 'leave.year_close': 1 });

    // The next ordinary monthly accrual is no longer blocked by the stranded older year.
    await inTx(world, scope, (tx) => daily.runFor(tx, scope, addDays(M.end, 1)));
    const ledger = (await ledgerOf(world, employee.id)).filter(
      (row) => row.leaveYearId === current.id && row.leaveTypeId === typeId,
    );
    expect(ledger.find((row) => row.entryKind === 'carry_forward')?.days).toBe('1.50');
    expect(ledger.find((row) => row.entryKind === 'accrual')?.days).toBe('1.50');
  });

  it("W12 the daily step runs a month with no completed run, never creates a year, and makes a new entity's types", async () => {
    // A fresh entity with W8's year and rule and no run for M yet.
    const a3 = await createEntity(world.seedDb, world.scopeA1.tenantId);
    await seedDefaultTypes(world, a3);
    await insertEmployee(world, a3, { joinDate: '2020-01-01' });
    world.current.scope = a3;
    await openYearOf(M.start);
    await activeAnnual(a3);

    const step = leaveAccrualStep(world.config, world.accrual, world.years);
    const next = bsMonthOfDay(addDays(M.end, 1));
    const day = addDays(bsMonthRange(next.bsYear, next.bsMonth).start, 2);
    expect(await inTx(world, a3, (tx) => step.run(tx, a3, day))).toBe(1);
    const { rows: runs } = await world.seedPool.query<{ status: string }>(
      `SELECT status FROM app.leave_accrual_runs
        WHERE tenant_id = $1 AND organization_id = $2 AND period_start = $3 AND period_end = $4`,
      [a3.tenantId, a3.organizationId, M.start, M.end],
    );
    expect(runs).toEqual([{ status: 'completed' }]);
    expect(await inTx(world, a3, (tx) => step.run(tx, a3, addDays(day, 1)))).toBe(0);

    const a2 = world.scopeA2;
    expect(await inTx(world, a2, (tx) => step.run(tx, a2, day))).toBe(0);
    const count = async (table: string) =>
      (
        await world.seedPool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM app.${table} WHERE tenant_id = $1 AND organization_id = $2`,
          [a2.tenantId, a2.organizationId],
        )
      ).rows[0]!.n;
    expect(await count('leave_types')).toBe(9);
    expect(await count('leave_years')).toBe(0);
  });
});
