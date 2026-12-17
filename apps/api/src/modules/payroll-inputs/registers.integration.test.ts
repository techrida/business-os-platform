// Integration tests of payroll registers (P7 H23, W2 to W6, W10). Real Postgres, migrations, services, audit and
// notifications; the attendance/leave/calendar/payout/advance reads are fixtures (see payroll-inputs.test-support.ts).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll-inputs/registers.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { PayrollInputLineDto, PayrollRegisterDetailDto } from '@bos/contracts';
import { payrollInputLines, scoped } from '@bos/db';
import { registerDigest, type RegisterLine } from '@bos/people-rules';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../platform/db/tx';
import type { AttendanceDayRow } from '../attendance/days/attendance-days-read.service';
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

function day(
  employeeId: string,
  workDate: string,
  status: AttendanceDayRow['status'] = 'present',
): AttendanceDayRow {
  return {
    employeeId,
    workDate,
    dayKind: 'workday',
    status,
    workedMinutes: status === 'present' ? 480 : 240,
    lateMinutes: 0,
    earlyMinutes: 0,
    overtimeMinutes: 0,
    leaveRequestId: null,
    exceptionCodes: [],
  };
}

interface W2Setup {
  detail: PayrollRegisterDetailDto;
  handoffId: string;
  correctionId: string;
}

async function setupW2(w: PayrollWorld): Promise<W2Setup> {
  const handoffId = randomUUID();
  const correctionId = await w.addCorrection({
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
    rows.push(day(w.employees.E1, date, date === '2026-12-01' ? 'half_day' : 'present'));
    rows.push(day(w.employees.E2, date, 'present'));
  }
  rows.push(day(w.employees.E1, '2026-11-10', 'absent'));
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
  const detail = await w.registers.build({ periodId: w.P.id });
  return { detail, handoffId, correctionId };
}

async function setupLockedW2(
  w: PayrollWorld,
): Promise<W2Setup & { locked: PayrollRegisterDetailDto; blockerId: string }> {
  const setup = await setupW2(w);
  const blocker = setup.detail.exceptions.find(
    (e) => e.code === 'no_join_date' && e.employeeId === w.employees.E2,
  );
  if (blocker === undefined) throw new Error('W2 setup: no no_join_date blocker');
  w.as('UH');
  const waived = await w.registers.waive(blocker.id, {
    expectedVersion: blocker.version,
    reason: 'Known',
  });
  w.as('UL');
  const locked = await w.registers.lock(setup.detail.id, { expectedVersion: waived.version });
  return { ...setup, locked, blockerId: blocker.id };
}

function asRegisterLine(line: PayrollInputLineDto): RegisterLine {
  return {
    employeeId: line.employeeId,
    kind: line.kind,
    unit: line.unit,
    quantity: line.quantity,
    amountNpr: line.amountNpr,
    sourceType: line.sourceType,
    sourceId: line.sourceId,
    note: line.note,
  };
}

describe('payroll registers', () => {
  it('W2 a build from fixtures gives the expected lines per kind', async () => {
    const { detail, handoffId, correctionId } = await setupW2(world);
    expect(detail.status).toBe('draft');
    expect(detail.versionNo).toBe(1);
    expect(detail.employees).toBe(2);
    expect(detail.openBlockers).toBe(1);
    expect(detail.builtByName).toBe(world.names.UH);

    const attendanceKinds = [
      'period_days',
      'working_days',
      'present_days',
      'paid_leave_days',
      'unpaid_leave_days',
      'absent_days',
      'late_minutes',
      'overtime_minutes',
      'worked_non_working_days',
    ];
    for (const employeeId of [world.employees.E1, world.employees.E2]) {
      const own = detail.lines.filter(
        (l) => l.employeeId === employeeId && attendanceKinds.includes(l.kind),
      );
      expect(own).toHaveLength(9);
      expect(own.map((l) => l.kind).sort()).toEqual([...attendanceKinds].sort());
    }
    expect(detail.lines.filter((l) => l.employeeId === world.employees.E3)).toEqual([]);

    const recovery = detail.lines.filter((l) => l.kind === 'advance_recovery');
    expect(recovery).toHaveLength(1);
    expect(recovery[0]).toMatchObject({
      employeeId: world.employees.E1,
      unit: 'npr',
      quantity: null,
      amountNpr: '5000.00',
      sourceType: 'expense_payment_handoff',
      sourceId: handoffId,
      sourceSnapshot: { handoffId, advanceNumber: 'ADV-1', advanceId: 'a1', amountNpr: '5000.00' },
    });

    const manual = detail.lines.filter((l) => l.kind === 'manual_deduction');
    expect(manual).toHaveLength(1);
    expect(manual[0]).toMatchObject({
      employeeId: world.employees.E1,
      unit: 'npr',
      quantity: null,
      amountNpr: '250.00',
      sourceType: 'payroll_manual_input',
    });

    const adjustment = detail.lines.filter((l) => l.kind === 'prior_period_adjustment');
    expect(adjustment).toHaveLength(1);
    expect(adjustment[0]).toMatchObject({
      employeeId: world.employees.E1,
      unit: 'days',
      quantity: '1.00',
      amountNpr: null,
      sourceType: 'attendance_correction',
      sourceId: correctionId,
      sourceSnapshot: {
        correctionId,
        number: 'ATC-1',
        workDate: '2026-11-10',
        kind: 'remote_work',
        dayStatusBefore: 'absent',
      },
    });

    const blocker = detail.exceptions.find((e) => e.code === 'no_join_date');
    expect(blocker).toMatchObject({
      employeeId: world.employees.E2,
      severity: 'blocker',
      waivedBy: null,
    });
  });

  it('W3 build is refused for an open period and a second live register', async () => {
    world.as('UH');
    await expect(world.registers.build({ periodId: world.Q.id })).rejects.toMatchObject({
      status: 409,
      response: { code: 'period_not_locked' },
    });
    await world.registers.build({ periodId: world.P.id });
    await expect(world.registers.build({ periodId: world.P.id })).rejects.toMatchObject({
      status: 409,
      response: { code: 'register_exists' },
    });
  });

  it('W4 rebuild of unchanged data gives the same lines and digest and keeps waivers', async () => {
    world.as('UH');
    const built = await setupW2(world);
    const blocker = built.detail.exceptions.find((e) => e.code === 'no_join_date')!;
    const waived = await world.registers.waive(blocker.id, {
      expectedVersion: blocker.version,
      reason: 'Known',
    });
    const digest = registerDigest(waived.lines.map(asRegisterLine));
    const strip = (detail: PayrollRegisterDetailDto) =>
      detail.lines.map(({ id: _id, createdAt: _createdAt, ...rest }) => rest);
    world.as('UH');
    const rebuilt = await world.registers.rebuild(built.detail.id, {
      expectedVersion: waived.version,
    });
    expect(strip(rebuilt)).toEqual(strip(waived));
    const waivedAgain = rebuilt.exceptions.find((e) => e.code === 'no_join_date');
    expect(waivedAgain?.waiveReason).toBe('Known');
    expect(waivedAgain?.waivedBy).toBe(world.users.UH);

    world.as('UL');
    const locked = await world.registers.lock(built.detail.id, {
      expectedVersion: rebuilt.version,
    });
    expect(locked.status).toBe('locked');
    expect(locked.sourceDigest).toBe(digest);
  });

  it('W5 lock: refused with a blocker, refused for the builder, then locked with audit and notice', async () => {
    world.as('UH');
    const built = await setupW2(world);
    world.as('UL');
    await expect(
      world.registers.lock(built.detail.id, { expectedVersion: built.detail.version }),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'register_has_blockers',
        message: 'Clear or waive the blocker before locking.',
      },
    });
    const blocker = built.detail.exceptions.find((e) => e.code === 'no_join_date')!;
    world.as('UH');
    const waived = await world.registers.waive(blocker.id, {
      expectedVersion: blocker.version,
      reason: 'Known',
    });
    await expect(
      world.registers.lock(built.detail.id, { expectedVersion: waived.version }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'second_person_required' },
    });
    world.as('UL');
    const locked = await world.registers.lock(built.detail.id, {
      expectedVersion: waived.version,
    });
    expect(locked).toMatchObject({ status: 'locked', lockedBy: world.users.UL });
    expect(locked.sourceDigest).toMatch(/^[0-9a-f]{64}$/);

    const lockAudit = await world.ownerPool.query<{
      action: string;
      meta: { sourceDigest: string };
    }>(
      `SELECT action, meta FROM audit.audit_events
        WHERE entity_id = $1 AND action = 'payroll_input.register.locked'`,
      [built.detail.id],
    );
    expect(lockAudit.rows).toHaveLength(1);
    expect(lockAudit.rows[0]?.meta.sourceDigest).toBe(locked.sourceDigest);
    const waiveAudit = await world.ownerPool.query<{ action: string; meta: { reason: string } }>(
      `SELECT action, meta FROM audit.audit_events
        WHERE entity_id = $1 AND action = 'payroll_input.exception.waived'`,
      [blocker.id],
    );
    expect(waiveAudit.rows).toHaveLength(1);
    expect(waiveAudit.rows[0]?.meta.reason).toBe('Known');

    const bells = await world.ownerPool.query<{
      user_id: string;
      title: string;
      link: string;
    }>(
      `SELECT user_id, title, link FROM app.notifications
        WHERE tenant_id = $1 AND dedupe_key = $2`,
      [world.scope.tenantId, `people.register.locked:${built.detail.id}`],
    );
    const notified = bells.rows.map((r) => r.user_id);
    expect(notified).toContain(world.users.UF);
    expect(notified).toContain(world.users.UH);
    expect(notified).not.toContain(world.users.UX);
    for (const row of bells.rows) {
      expect(row.title).toBe('Payroll inputs locked');
      expect(row.link).toBe(`/payroll-inputs/${built.detail.id}`);
    }
  });

  it('W6 nothing changes after lock', async () => {
    const { detail, locked, blockerId } = await setupLockedW2(world);
    world.as('UH');
    await expect(
      world.registers.rebuild(detail.id, { expectedVersion: locked.version }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'register_locked' } });
    const exception = locked.exceptions.find((e) => e.id === blockerId)!;
    await expect(
      world.registers.waive(exception.id, {
        expectedVersion: exception.version,
        reason: 'Again',
      }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'register_locked' } });
    const line = locked.lines.find((l) => l.kind === 'present_days')!;
    await expect(
      withTx(world.db, world.scope, systemActor('test'), async (tx) => {
        await tx
          .update(payrollInputLines)
          .set({ quantity: '1.00' })
          .where(scoped(world.scope).where(payrollInputLines, eq(payrollInputLines.id, line.id)));
      }),
    ).rejects.toMatchObject({
      cause: { code: '23514', constraint: 'payroll_input_lines_locked_check' },
    });
  });

  it('W10 a recovery or correction taken by a locked register is not taken again', async () => {
    await setupLockedW2(world);
    const p2 = await world.addPeriod({
      periodStart: '2027-01-15',
      periodEnd: '2027-02-12',
      bsYear: 2083,
      bsMonth: 10,
      status: 'locked',
    });
    world.as('UH');
    const detail = await world.registers.build({ periodId: p2 });
    const kinds = detail.lines.map((l) => l.kind);
    expect(kinds).not.toContain('advance_recovery');
    expect(kinds).not.toContain('prior_period_adjustment');
  });
});
