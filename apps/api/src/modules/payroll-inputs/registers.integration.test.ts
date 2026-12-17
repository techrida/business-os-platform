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
import { buildPayrollWorld, type PayrollWorld } from './payroll-inputs.test-support';
import {
  attendanceDayRow as day,
  buildLockedRegisterFixture,
  datesInclusive,
  seedAndBuildRegister,
  type BuiltRegisterFixture,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: PayrollWorld;

beforeEach(async () => {
  world = await buildPayrollWorld();
});

afterEach(async () => {
  await world.close();
});

const W2_OPTIONS = { halfDayDate: '2026-12-01', absentWorkedMinutes: 240 } as const;

const setupW2 = (w: PayrollWorld): Promise<BuiltRegisterFixture> =>
  seedAndBuildRegister(w, W2_OPTIONS);

const setupLockedW2 = (w: PayrollWorld) => buildLockedRegisterFixture(w, W2_OPTIONS);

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
