// Integration tests of PayrollInputsPort (P7 H23, W9): the locked register Finance reads, consume exactly once and
// advance recovery. Real Postgres, migrations and services; the attendance reads are fixtures and the advance
// recorder is the test world's recording fake.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll-inputs/payroll-inputs.port.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { PayrollRegisterDetailDto } from '@bos/contracts';
import { payrollInputRegisters, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { READ_ONLY, withTx } from '../../platform/db/tx';
import type { AttendanceDayRow } from '../attendance/days/attendance-days-read.service';
import { PayrollInputsPort } from './payroll-inputs.port';
import { buildPayrollWorld, type PayrollWorld } from './payroll-inputs.test-support';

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

describe('payroll-inputs port', () => {
  it('W9 the port returns the locked register and marks it consumed and recovered', async () => {
    const locked = await lockedRegister(world);
    const port = new PayrollInputsPort(world.audit);
    port.registerAdvanceRecovery(world.advancesReal as never);
    expect(() => port.registerAdvanceRecovery(world.advancesReal as never)).toThrow(
      'payroll inputs: advance recovery already registered',
    );
    const unregistered = new PayrollInputsPort(world.audit);
    world.as('UF');
    const { scope, actor } = world.caller.current();

    const register = await withTx(
      world.db,
      scope,
      actor,
      async (tx) => await port.getLockedRegister(tx, scope, world.P.periodStart, world.P.periodEnd),
      READ_ONLY,
    );
    expect(register).not.toBeNull();
    expect(register).toMatchObject({
      id: locked.id,
      periodId: world.P.id,
      periodStart: world.P.periodStart,
      periodEnd: world.P.periodEnd,
      versionNo: 1,
      sourceDigest: locked.sourceDigest,
    });
    expect(register?.lines).toHaveLength(locked.lines.length);
    expect(register?.exceptions.find((e) => e.code === 'no_join_date')).toMatchObject({
      waived: true,
    });

    const onQ = await withTx(
      world.db,
      scope,
      actor,
      async (tx) => await port.getLockedRegister(tx, scope, world.Q.periodStart, world.Q.periodEnd),
      READ_ONLY,
    );
    expect(onQ).toBeNull();

    const financeRef = randomUUID();
    await withTx(world.db, scope, actor, async (tx) => {
      await port.markConsumed(tx, scope, locked.id, financeRef);
    });
    const afterFirst = await world.db
      .select({ version: payrollInputRegisters.version })
      .from(payrollInputRegisters)
      .where(scoped(scope).where(payrollInputRegisters, eq(payrollInputRegisters.id, locked.id)));
    await withTx(world.db, scope, actor, async (tx) => {
      await port.markConsumed(tx, scope, locked.id, financeRef);
    });
    const afterSecond = await world.db
      .select({ version: payrollInputRegisters.version })
      .from(payrollInputRegisters)
      .where(scoped(scope).where(payrollInputRegisters, eq(payrollInputRegisters.id, locked.id)));
    expect(afterSecond[0]?.version).toBe(afterFirst[0]?.version);

    const consumedAudit = await world.ownerPool.query<{ meta: { financeRefId: string } }>(
      `SELECT meta FROM audit.audit_events
        WHERE entity_id = $1 AND action = 'payroll_input.register.consumed'`,
      [locked.id],
    );
    expect(consumedAudit.rows).toHaveLength(1);
    expect(consumedAudit.rows[0]?.meta.financeRefId).toBe(financeRef);

    await expect(
      withTx(world.db, scope, actor, async (tx) => {
        await port.markConsumed(tx, scope, locked.id, randomUUID());
      }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'register_consumed' } });

    const recoveryLine = locked.lines.find((l) => l.kind === 'advance_recovery')!;
    await withTx(world.db, scope, actor, async (tx) => {
      await port.markRecovered(tx, scope, recoveryLine.id, '5000.00');
    });
    await withTx(world.db, scope, actor, async (tx) => {
      await port.markRecovered(tx, scope, recoveryLine.id, '5000.00');
    });
    expect(world.advancesReal.calls).toHaveLength(2);
    for (const call of world.advancesReal.calls) {
      expect(call).toEqual({
        advanceId: 'a1',
        payrollInputLineId: recoveryLine.id,
        amountNpr: '5000.00',
        entryDate: world.P.periodEnd,
      });
    }

    const periodLine = locked.lines.find((l) => l.kind === 'period_days')!;
    await expect(
      withTx(world.db, scope, actor, async (tx) => {
        await port.markRecovered(tx, scope, periodLine.id, '1.00');
      }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'line_not_recoverable' } });
    await expect(
      withTx(world.db, scope, actor, async (tx) => {
        await port.markRecovered(tx, scope, recoveryLine.id, '6000.00');
      }),
    ).rejects.toMatchObject({ status: 400, response: { code: 'bad_request' } });
    await expect(
      withTx(world.db, scope, actor, async (tx) => {
        await unregistered.markRecovered(tx, scope, recoveryLine.id, '5000.00');
      }),
    ).rejects.toThrow('payroll inputs: advance recovery is not registered in this process');
  });
});
