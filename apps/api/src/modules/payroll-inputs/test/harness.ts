import { randomUUID } from 'node:crypto';

import type { PayrollRegisterDetailDto } from '@bos/contracts';

import type { AttendanceDayRow } from '../../attendance/days/attendance-days-read.service';
import type { PayrollWorld } from '../payroll-inputs.test-support';

export function datesInclusive(from: string, to: string): string[] {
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

export function attendanceDayRow(
  employeeId: string,
  workDate: string,
  status: AttendanceDayRow['status'] = 'present',
  workedMinutes = status === 'present' ? 480 : 240,
): AttendanceDayRow {
  return {
    employeeId,
    workDate,
    dayKind: 'workday',
    status,
    workedMinutes,
    lateMinutes: 0,
    earlyMinutes: 0,
    overtimeMinutes: 0,
    leaveRequestId: null,
    exceptionCodes: [],
  };
}

export interface BuiltRegisterFixture {
  detail: PayrollRegisterDetailDto;
  handoffId: string;
  correctionId: string;
}

export interface SeedRegisterOptions {
  /** Optional work date on which E1 is marked `half_day` instead of `present`. */
  halfDayDate?: string;
  /** Worked minutes for E1's prior-period `2026-11-10` absent row (default 0). */
  absentWorkedMinutes?: number;
}

/** Seeds the standard H23 attendance, correction, handoff, and approved manual deduction, then builds period P. */
export async function seedAndBuildRegister(
  world: PayrollWorld,
  options: SeedRegisterOptions = {},
): Promise<BuiltRegisterFixture> {
  const handoffId = randomUUID();
  const correctionId = await world.addCorrection({
    employeeId: world.employees.E1,
    workDate: '2026-11-10',
    kind: 'remote_work',
    number: 'ATC-1',
    status: 'approved',
    lockedPeriod: true,
    filedBy: world.users.UH,
  });
  const rows: AttendanceDayRow[] = [];
  for (const date of datesInclusive(world.P.periodStart, world.P.periodEnd)) {
    const e1Status = options.halfDayDate === date ? 'half_day' : 'present';
    rows.push(attendanceDayRow(world.employees.E1, date, e1Status));
    rows.push(attendanceDayRow(world.employees.E2, date, 'present'));
  }
  rows.push(
    attendanceDayRow(world.employees.E1, '2026-11-10', 'absent', options.absentWorkedMinutes ?? 0),
  );
  world.dayRows = rows;
  world.handoffs = [
    {
      id: handoffId,
      kind: 'advance_payroll_recovery',
      sourceType: 'travel_advance',
      sourceId: 'a1',
      sourceNumber: 'ADV-1',
      employeeId: world.employees.E1,
      employeeName: 'Employee One',
      direction: 'collect_from_employee',
      amountNpr: '5000.00',
      status: 'open',
      financeRefId: null,
      version: 1,
    },
  ];
  world.as('UH');
  const manual = await world.manualInputs.create({
    employeeId: world.employees.E1,
    periodId: world.P.id,
    kind: 'deduction',
    amountNpr: '250.00',
    reason: 'Uniform',
  });
  world.as('UF');
  await world.manualInputs.approve(manual.id, { expectedVersion: manual.version });
  world.as('UH');
  const detail = await world.registers.build({ periodId: world.P.id });
  return { detail, handoffId, correctionId };
}

/** Seeds, builds, waives E2's `no_join_date` blocker, and locks the register for period P. */
export async function buildLockedRegisterFixture(
  world: PayrollWorld,
  options: SeedRegisterOptions = {},
): Promise<BuiltRegisterFixture & { locked: PayrollRegisterDetailDto; blockerId: string }> {
  const setup = await seedAndBuildRegister(world, options);
  const blocker = setup.detail.exceptions.find(
    (e) => e.code === 'no_join_date' && e.employeeId === world.employees.E2,
  );
  if (blocker === undefined) throw new Error('register fixture: no no_join_date blocker');
  world.as('UH');
  const waived = await world.registers.waive(blocker.id, {
    expectedVersion: blocker.version,
    reason: 'Known',
  });
  world.as('UL');
  const locked = await world.registers.lock(setup.detail.id, { expectedVersion: waived.version });
  return { ...setup, locked, blockerId: blocker.id };
}
