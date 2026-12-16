// Integration tests of the payroll-register reopen hook (P7 H23, W7 and W8). Real Postgres, migrations and services;
// the attendance reads are fixtures (see payroll-inputs.test-support.ts).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll-inputs/register-reopen.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { PayrollRegisterDetailDto } from '@bos/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import type { AttendanceDayRow } from '../attendance/days/attendance-days-read.service';
import { LockedByDefaultRunStatus } from './payroll-run-status.port';
import { PayrollInputsPort } from './payroll-inputs.port';
import { buildPayrollWorld, type PayrollWorld } from './payroll-inputs.test-support';
import { RegisterReopenListener } from './register-reopen.listener';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: PayrollWorld;

beforeEach(async () => {
  world = await buildPayrollWorld();
});

afterEach(async () => {
  await world.close();
});

function datesInclusive(from: string, to: string): string[] {
  const out: string[] = [];
  for (
    let t = Date.parse(`${from}T00:00:00Z`);
    t <= Date.parse(`${to}T00:00:00Z`);
    t += 86_400_000
  ) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

function day(employeeId: string, workDate: string): AttendanceDayRow {
  return {
    employeeId,
    workDate,
    dayKind: 'workday',
    status: 'present',
    workedMinutes: 480,
    lateMinutes: 0,
    earlyMinutes: 0,
    overtimeMinutes: 0,
    leaveRequestId: null,
    exceptionCodes: [],
  };
}

async function lockedRegister(w: PayrollWorld): Promise<PayrollRegisterDetailDto> {
  const handoffId = randomUUID();
  await w.addCorrection({
    employeeId: w.employees.E1,
    workDate: '2026-11-10',
    kind: 'remote_work',
    number: 'ATC-1',
    status: 'approved',
    lockedPeriod: true,
    filedBy: w.users.UH,
  });
  const rows: AttendanceDayRow[] = [];
  for (const date of datesInclusive(w.P.periodStart, w.P.periodEnd)) {
    rows.push(day(w.employees.E1, date));
    rows.push(day(w.employees.E2, date));
  }
  rows.push({ ...day(w.employees.E1, '2026-11-10'), status: 'absent', workedMinutes: 0 });
  w.dayRows = rows;
  w.handoffs = [
    {
      id: handoffId,
      kind: 'advance_payroll_recovery',
      sourceType: 'travel_advance',
      sourceId: 'a1',
      sourceNumber: 'ADV-1',
      employeeId: w.employees.E1,
      employeeName: 'Employee One',
      direction: 'collect_from_employee',
      amountNpr: '5000.00',
      status: 'open',
      financeRefId: null,
      version: 1,
    },
  ];
  w.as('UH');
  const manual = await w.manualInputs.create({
    employeeId: w.employees.E1,
    periodId: w.P.id,
    kind: 'deduction',
    amountNpr: '250.00',
    reason: 'Uniform',
  });
  w.as('UF');
  await w.manualInputs.approve(manual.id, { expectedVersion: manual.version });
  w.as('UH');
  const built = await w.registers.build({ periodId: w.P.id });
  const blocker = built.exceptions.find((e) => e.code === 'no_join_date')!;
  const waived = await w.registers.waive(blocker.id, {
    expectedVersion: blocker.version,
    reason: 'Known',
  });
  w.as('UL');
  return await w.registers.lock(built.id, { expectedVersion: waived.version });
}

describe('payroll register reopen', () => {
  it('W7 an approved reopen makes version 2 and keeps version 1', async () => {
    const locked = await lockedRegister(world);
    world.as('UF');
    const { scope, actor } = world.caller.current();
    const listener = new RegisterReopenListener(new LockedByDefaultRunStatus());
    await withTx(world.db, scope, actor, async (tx) => {
      await listener.onReopened(tx, scope, world.P.id, 'register_only', 'Wrong overtime');
    });

    const r1 = await world.registers.detail(locked.id);
    expect(r1).toMatchObject({ status: 'superseded', reopenReason: 'Wrong overtime' });
    expect(r1.lines).toEqual(locked.lines);

    const listed = await world.registers.list({
      periodId: world.P.id,
      limit: 25,
      offset: 0,
    });
    expect(listed.total).toBe(2);
    expect(listed.items).toHaveLength(2);
    const versions = listed.items
      .map((r) => [r.versionNo, r.status])
      .sort((a, b) => Number(a[0]) - Number(b[0]));
    expect(versions).toEqual([
      [1, 'superseded'],
      [2, 'draft'],
    ]);
    const r2Summary = listed.items.find((r) => r.versionNo === 2)!;
    const r2 = await world.registers.detail(r2Summary.id);
    expect(r2).toMatchObject({ versionNo: 2, status: 'draft' });
    expect(r2.lines).toEqual([]);

    world.as('UH');
    const rebuilt = await world.registers.rebuild(r2.id, { expectedVersion: r2.version });
    expect(rebuilt.lines.length).toBeGreaterThan(0);
    expect(rebuilt.status).toBe('draft');
  });

  it('W8 a consumed register vetoes the reopen', async () => {
    const locked = await lockedRegister(world);
    const port = new PayrollInputsPort(world.audit);
    world.as('UF');
    const { scope, actor } = world.caller.current();
    const financeRef = randomUUID();
    await withTx(world.db, scope, actor, async (tx) => {
      await port.markConsumed(tx, scope, locked.id, financeRef);
    });

    const listener = new RegisterReopenListener(new LockedByDefaultRunStatus());
    const notLocked = new RegisterReopenListener({
      isRunLocked: async () => false,
    } as never);
    const canReopen = (l: RegisterReopenListener, periodId: string) =>
      withTx(world.db, scope, actor, async (tx: DbTransaction, _s?: TxScope) =>
        l.canReopen(tx, scope, periodId, 'register_only'),
      );

    await expect(canReopen(listener, world.P.id)).resolves.toMatchObject({
      ok: false,
      code: 'register_consumed',
    });
    await expect(canReopen(notLocked, world.P.id)).resolves.toEqual({ ok: true });
    await expect(canReopen(listener, world.Q.id)).resolves.toEqual({ ok: true });
  });
});
