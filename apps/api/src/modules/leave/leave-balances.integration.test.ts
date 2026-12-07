// Integration test of LeaveBalancesService on a real Postgres (P7 unit H11, tests W7, W10, W13): the one ledger writer,
// HR's adjustments and the private types a caller without leave.sensitive.read never sees.
// Real: migrations, bos_app queries, the leave services. Faked: the caller and the clock (test/harness.ts).
// Run: pnpm --filter @bos/api exec vitest run src/modules/leave/leave-balances.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { LeaveBalanceDtoSchema, LeaveBalanceEntryDtoSchema } from '@bos/contracts';
import { createStaffUser, leaveYears } from '@bos/db';
import { createTestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../platform/db/tx';
import type { EmployeeRow } from '../employees/employees.service';
import { bounds } from './leave-years.service';
import {
  HR,
  createLeaveWorld,
  inTx,
  insertEmployee,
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
let e1: EmployeeRow;
let e2: EmployeeRow;
let annualId = '';
let sickId = '';
/** The open leave year holding today (2083/84). */
let yearId = '';
let yearStart = '';
/** A closed leave year (2082/83). */
let closedYearId = '';

/** Adds a rule to the type and activates it. */
async function activateWithRule(typeId: string): Promise<void> {
  const start = await world.config.getType(typeId);
  const withRule = await world.config.addPolicy(typeId, {
    expectedVersion: start.version,
    policy: monthlyRule('1.50', '2026-01-01'),
  });
  await world.config.activate(typeId, { expectedVersion: withRule.version });
}

beforeAll(async () => {
  world = await openWorld();
  const scope = world.scopeA1;
  await seedDefaultTypes(world, scope);
  annualId = await typeIdOf(world, scope, 'annual');
  sickId = await typeIdOf(world, scope, 'sick');
  e1 = await insertEmployee(world, scope, {
    joinDate: '2020-01-01',
    gender: 'female',
    userId: world.userU1,
  });
  e2 = await insertEmployee(world, scope, { joinDate: '2021-01-01', gender: 'male' });

  const b = bounds('fiscal_year', '2026-12-07');
  const year = await world.years.create({ label: b.label, startDate: b.start, endDate: b.end });
  yearId = year.id;
  yearStart = year.startDate;
  const old = bounds('fiscal_year', '2026-01-01');
  closedYearId = await withTx(world.seedDb, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(leaveYears)
      .values({
        ...scope,
        label: old.label,
        startDate: old.start,
        endDate: old.end,
        basis: 'fiscal_year',
        status: 'closed',
        closedAt: new Date('2026-07-20T00:00:00Z'),
      })
      .returning({ id: leaveYears.id });
    return row!.id;
  });
  await activateWithRule(annualId);
});

beforeEach(() => {
  world.current.scope = world.scopeA1;
  world.current.userId = world.userU1;
  world.current.grants = HR;
});

afterAll(async () => {
  await world?.close();
});

describe('LeaveBalancesService', () => {
  it('W7 writeEntry is idempotent per source; manual rows use their own id', async () => {
    const scope = world.scopeA1;
    const sourceR = randomUUID();
    const entry = {
      employeeId: e1.id,
      leaveTypeId: annualId,
      leaveYearId: yearId,
      entryKind: 'accrual' as const,
      days: '1.50',
      effectiveDate: yearStart,
      sourceType: 'leave_accrual_run' as const,
      sourceId: sourceR,
      createdBy: null,
    };
    const first = await inTx(world, scope, (tx) => world.balances.writeEntry(tx, scope, entry));
    const again = await inTx(world, scope, (tx) => world.balances.writeEntry(tx, scope, entry));
    expect(first.created).toBe(true);
    expect(again).toEqual({ id: first.id, created: false });

    const manual = {
      ...entry,
      entryKind: 'adjustment' as const,
      sourceType: 'manual' as const,
      sourceId: null,
      createdBy: world.userU1,
    };
    const m1 = await inTx(world, scope, (tx) =>
      world.balances.writeEntry(tx, scope, { ...manual, days: '2.00' }),
    );
    const m2 = await inTx(world, scope, (tx) =>
      world.balances.writeEntry(tx, scope, { ...manual, days: '3.00' }),
    );
    expect(m1.created && m2.created).toBe(true);
    expect(m1.id).not.toBe(m2.id);
    const { rows } = await world.seedPool.query<{ id: string; source_id: string }>(
      `SELECT id, source_id FROM app.leave_balance_entries WHERE id = ANY($1::uuid[])`,
      [[m1.id, m2.id]],
    );
    expect(rows.every((r) => r.id === r.source_id)).toBe(true);

    const balance = await inTx(world, scope, (tx) =>
      world.balances.balanceOf(tx, scope, e1.id, annualId, yearId),
    );
    expect(balance).toBe('6.50');
  });

  it('W10 adjustments: closed years, wrong dates, signs and negative balances', async () => {
    const body = {
      employeeId: e2.id,
      leaveTypeId: annualId,
      leaveYearId: yearId,
      entryKind: 'opening' as const,
      days: '5',
      effectiveDate: yearStart,
      note: 'Opening balance from the old system',
    };
    const opened = await world.balances.adjust(body, 'k1');
    expect(LeaveBalanceEntryDtoSchema.parse(opened)).toMatchObject({
      days: '5.00',
      entryKind: 'opening',
      sourceType: 'manual',
      sourceId: opened.id,
      createdBy: world.userU1,
    });
    expect(await world.balances.adjust(body, 'k1')).toEqual(opened);

    await expect(
      world.balances.adjust({ ...body, entryKind: 'adjustment', days: '-10' }, 'k2'),
    ).rejects.toMatchObject({ status: 409, response: { code: 'conflict' } });
    await expect(
      world.balances.adjust({ ...body, entryKind: 'comp_credit', days: '-1' }, 'k3'),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      world.balances.adjust(
        { ...body, entryKind: 'adjustment', effectiveDate: '2027-08-01' },
        'k4',
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      world.balances.adjust(
        { ...body, leaveYearId: closedYearId, effectiveDate: '2026-01-01' },
        'k5',
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'conflict', message: 'This leave year is closed.' },
    });
  });

  it('applies employee-reference permissions to the leave balance response', async () => {
    const scope = world.scopeA1;
    const colleagueUser = await createStaffUser(world.seedPool, {
      ...scope,
      idpOrgId: world.idpOrgId,
    });
    const colleague = await insertEmployee(world, scope, { userId: colleagueUser.userId });
    world.current.grants = new Map([
      ['leave.read', 'all'],
      ['employee.read', 'own'],
    ]);

    const { items } = await world.balances.list({ limit: 200, offset: 0 });
    expect(items.find((b) => b.employee.id === e1.id)?.employee).toMatchObject({
      employeeNo: e1.employeeNo,
      userId: world.userU1,
    });
    expect(items.find((b) => b.employee.id === colleague.id)?.employee).toMatchObject({
      employeeNo: '',
      userId: null,
    });
  });

  it('W13 private types are hidden without leave.sensitive.read', async () => {
    const scope = world.scopeA1;
    await activateWithRule(sickId);
    await inTx(world, scope, (tx) =>
      world.balances.writeEntry(tx, scope, {
        employeeId: e1.id,
        leaveTypeId: sickId,
        leaveYearId: yearId,
        entryKind: 'opening',
        days: '4.00',
        effectiveDate: yearStart,
        sourceType: 'manual',
        sourceId: null,
        createdBy: world.userU1,
      }),
    );

    world.current.grants = new Map([['leave.read', 'all']]);
    const hidden = await world.balances.list({ limit: 200, offset: 0 });
    expect(hidden.items.length).toBeGreaterThan(0);
    expect(hidden.items.every((b) => b.leaveTypeId === annualId)).toBe(true);
    const e1Annual = hidden.items.find((b) => b.employee.id === e1.id);
    expect(LeaveBalanceDtoSchema.parse(e1Annual)).toMatchObject({
      balanceDays: '6.50',
      accruedDays: '1.50',
      takenDays: '0.00',
      pendingDays: '0.00',
      leaveYearId: yearId,
    });
    const hiddenEntries = await world.balances.entries(e1.id, {});
    expect(hiddenEntries.length).toBeGreaterThan(0);
    expect(hiddenEntries.every((e) => e.leaveTypeId === annualId)).toBe(true);

    world.current.grants = new Map([
      ['leave.read', 'all'],
      ['leave.sensitive.read', 'all'],
    ]);
    const shown = await world.balances.list({ limit: 200, offset: 0 });
    expect(new Set(shown.items.map((b) => b.leaveTypeId))).toEqual(new Set([annualId, sickId]));
    expect(
      shown.items.find((b) => b.employee.id === e1.id && b.leaveTypeId === sickId),
    ).toMatchObject({
      balanceDays: '4.00',
    });
    const shownEntries = await world.balances.entries(e1.id, {});
    expect(shownEntries.some((e) => e.leaveTypeId === sickId)).toBe(true);
  });
});
