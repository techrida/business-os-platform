import {
  buildRegisterLines,
  priorPeriodDayDelta,
  type RegisterException,
  type RegisterLine,
} from '@bos/people-rules';
import {
  attendanceCorrections,
  employees,
  payrollInputLines,
  payrollInputRegisters,
  payrollManualInputs,
  scoped,
} from '@bos/db';
import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { AttendanceDaysReadService } from '../attendance/days/attendance-days-read.service';
import type { AttendancePeriodRef } from '../attendance/periods/periods.service';
import { ShiftsService } from '../attendance/shifts/shifts.service';
import { isOverdue } from '../expenses/advances/travel-advances.rules';
import { AdvancesService } from '../expenses/advances/travel-advances.service';
import { ExpensePayoutPort } from '../expenses/handoffs/expense-payout.port';
import { LeaveRequestsReadService } from '../leave/requests/leave-requests-read.service';
import { WorkCalendarService } from '../work-calendar/work-calendar.service';

export interface BuiltRegister {
  lines: (RegisterLine & { sourceSnapshot: Record<string, unknown> })[];
  exceptions: RegisterException[];
}

@Injectable()
export class PayrollRegisterBuilder {
  constructor(
    private readonly days: AttendanceDaysReadService,
    private readonly leave: LeaveRequestsReadService,
    private readonly calendar: WorkCalendarService,
    private readonly payouts: ExpensePayoutPort,
    private readonly advances: AdvancesService,
    private readonly shifts: ShiftsService,
  ) {}

  /** Reads every source of one period and returns the lines and exceptions. The caller opens the transaction. */
  async build(
    tx: DbTransaction,
    scope: TxScope,
    period: AttendancePeriodRef,
  ): Promise<BuiltRegister> {
    const emps = await tx
      .select({
        id: employees.id,
        joinDate: employees.joinDate,
        exitDate: employees.exitDate,
      })
      .from(employees)
      .where(
        scoped(scope).where(
          employees,
          and(
            inArray(employees.status, ['active', 'suspended', 'exited']),
            or(isNull(employees.joinDate), lte(employees.joinDate, period.periodEnd)),
            or(isNull(employees.exitDate), gte(employees.exitDate, period.periodStart)),
          ),
        ),
      )
      .orderBy(asc(employees.id));
    const ids = emps.map((e) => e.id);

    const days =
      ids.length === 0
        ? []
        : await this.days.daysBetween(tx, scope, period.periodStart, period.periodEnd, ids);
    const leaveDays =
      ids.length === 0
        ? []
        : await this.leave.approvedDaysBetween(
            tx,
            scope,
            period.periodStart,
            period.periodEnd,
            ids,
          );
    const pendingLeave = await this.leave.pendingCountBetween(
      tx,
      scope,
      period.periodStart,
      period.periodEnd,
    );

    const pendingCorrections = await tx
      .select({
        employeeId: attendanceCorrections.employeeId,
        count: sql<number>`count(*)::int`,
      })
      .from(attendanceCorrections)
      .where(
        scoped(scope).where(
          attendanceCorrections,
          and(
            inArray(attendanceCorrections.status, ['submitted', 'manager_approved']),
            sql`${attendanceCorrections.workDate} between ${period.periodStart} and ${period.periodEnd}`,
          ),
        ),
      )
      .groupBy(attendanceCorrections.employeeId)
      .orderBy(asc(attendanceCorrections.employeeId));

    const named = async (sourceType: 'expense_payment_handoff' | 'attendance_correction') => {
      const rows = await tx
        .selectDistinct({ sourceId: payrollInputLines.sourceId })
        .from(payrollInputLines)
        .innerJoin(
          payrollInputRegisters,
          and(
            eq(payrollInputRegisters.tenantId, payrollInputLines.tenantId),
            eq(payrollInputRegisters.organizationId, payrollInputLines.organizationId),
            eq(payrollInputRegisters.id, payrollInputLines.registerId),
          ),
        )
        .where(
          scoped(scope).where(
            payrollInputLines,
            and(
              eq(payrollInputLines.sourceType, sourceType),
              eq(payrollInputRegisters.status, 'locked'),
            ),
          ),
        );
      return new Set(rows.map((r) => r.sourceId).filter((id): id is string => id !== null));
    };

    const handoffs = await this.payouts.listOpenHandoffs(tx, scope, {
      kind: ['advance_payroll_recovery'],
    });
    const taken = await named('expense_payment_handoff');
    const recoveries = handoffs
      .filter((h) => !taken.has(h.id))
      .map((h) => ({ handoffId: h.id, employeeId: h.employeeId, amountNpr: h.amountNpr }));

    const manual = await tx
      .select({
        id: payrollManualInputs.id,
        employeeId: payrollManualInputs.employeeId,
        kind: payrollManualInputs.kind,
        amountNpr: payrollManualInputs.amountNpr,
        reason: payrollManualInputs.reason,
        enteredBy: payrollManualInputs.enteredBy,
        approvedBy: payrollManualInputs.approvedBy,
      })
      .from(payrollManualInputs)
      .where(
        scoped(scope).where(
          payrollManualInputs,
          and(
            eq(payrollManualInputs.periodId, period.id),
            eq(payrollManualInputs.status, 'approved'),
          ),
        ),
      )
      .orderBy(asc(payrollManualInputs.createdAt), asc(payrollManualInputs.id));

    const takenCorrections = await named('attendance_correction');
    const correctionRows = await tx
      .select({
        id: attendanceCorrections.id,
        number: attendanceCorrections.number,
        employeeId: attendanceCorrections.employeeId,
        workDate: attendanceCorrections.workDate,
        kind: attendanceCorrections.kind,
        requestedIn: attendanceCorrections.requestedIn,
        requestedOut: attendanceCorrections.requestedOut,
      })
      .from(attendanceCorrections)
      .where(
        scoped(scope).where(
          attendanceCorrections,
          and(
            eq(attendanceCorrections.status, 'approved'),
            eq(attendanceCorrections.lockedPeriod, true),
            lt(attendanceCorrections.workDate, period.periodStart),
            takenCorrections.size === 0
              ? undefined
              : notInArray(attendanceCorrections.id, [...takenCorrections]),
          ),
        ),
      )
      .orderBy(asc(attendanceCorrections.workDate), asc(attendanceCorrections.id));

    const corrections: {
      correction: (typeof correctionRows)[number];
      before:
        | 'present'
        | 'half_day'
        | 'absent'
        | 'on_leave'
        | 'holiday'
        | 'weekend'
        | 'incomplete'
        | null;
    }[] = [];
    const adjustments: {
      correctionId: string;
      employeeId: string;
      unit: 'days' | 'minutes';
      quantity: string;
    }[] = [];
    for (const c of correctionRows) {
      const dayRow = (
        await this.days.daysBetween(tx, scope, c.workDate, c.workDate, [c.employeeId])
      )[0];
      const before = dayRow?.status ?? null;
      const shift = await this.shifts.shiftOn(tx, scope, c.employeeId, c.workDate);
      const worked =
        c.requestedIn !== null && c.requestedOut !== null
          ? Math.max(
              0,
              Math.round((c.requestedOut.getTime() - c.requestedIn.getTime()) / 60_000) -
                (shift?.breakMinutes ?? 0),
            )
          : null;
      const quantity = priorPeriodDayDelta({
        kind: c.kind,
        requestedWorkedMinutes: worked,
        shift:
          shift === null
            ? null
            : { fullDayMinutes: shift.fullDayMinutes, halfDayMinutes: shift.halfDayMinutes },
        before,
      });
      corrections.push({ correction: c, before });
      adjustments.push({
        correctionId: c.id,
        employeeId: c.employeeId,
        unit: 'days',
        quantity,
      });
    }

    const unmappedResult = await tx.execute<{ count: number }>(sql`
      SELECT count(*)::int AS count
        FROM app.raw_attendance_logs r
       WHERE r.tenant_id = ${scope.tenantId}
         AND r.organization_id = ${scope.organizationId}
         AND (r.punched_at AT TIME ZONE 'Asia/Kathmandu')::date
             BETWEEN ${period.periodStart}::date AND ${period.periodEnd}::date
         AND NOT EXISTS (
           SELECT 1
             FROM app.attendance_device_users m
            WHERE m.tenant_id = r.tenant_id
              AND m.organization_id = r.organization_id
              AND m.device_user_id = r.device_user_id
              AND (m.device_id = r.device_id OR m.device_id IS NULL)
              AND m.effective_from <= (r.punched_at AT TIME ZONE 'Asia/Kathmandu')::date
              AND (m.effective_to IS NULL
                   OR m.effective_to >= (r.punched_at AT TIME ZONE 'Asia/Kathmandu')::date)
         )
    `);
    const unmappedPunches = Number(unmappedResult.rows[0]?.count ?? 0);

    const calendarResult = await this.calendar.workingDaysBetween(
      tx,
      scope,
      period.periodStart,
      period.periodEnd,
    );
    const unpublishedBsYears = calendarResult.unpublishedBsYears;

    const balances = await this.advances.outstandingOn(tx, scope, period.periodEnd);
    const overdueAdvances = balances
      .filter((b) => isOverdue(b.settlementDueDate, b.outstandingNpr, period.periodEnd))
      .map((b) => ({ employeeId: b.employeeId, advanceId: b.advanceId }));

    const { lines, exceptions } = buildRegisterLines({
      period: { id: period.id, start: period.periodStart, end: period.periodEnd },
      employees: emps.map((e) => ({ id: e.id, joinDate: e.joinDate, exitDate: e.exitDate })),
      days,
      leaveDays,
      pendingLeave,
      pendingCorrections,
      recoveries,
      manualInputs: manual.map(({ id, employeeId, kind, amountNpr }) => ({
        id,
        employeeId,
        kind,
        amountNpr,
      })),
      adjustments,
      unmappedPunches,
      unpublishedBsYears,
      overdueAdvances,
    });

    const handoffById = new Map(handoffs.map((h) => [h.id, h]));
    const manualById = new Map(manual.map((m) => [m.id, m]));
    const correctionById = new Map(corrections.map((c) => [c.correction.id, c]));
    const withSnapshot = lines.map((line) => {
      let sourceSnapshot: Record<string, unknown>;
      if (line.sourceType === 'attendance_period') {
        sourceSnapshot = {
          periodId: period.id,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          bsYear: period.bsYear,
          bsMonth: period.bsMonth,
        };
      } else if (line.sourceType === 'expense_payment_handoff') {
        const h = handoffById.get(line.sourceId ?? '');
        if (h === undefined) throw new Error(`payroll register: handoff ${line.sourceId} vanished`);
        sourceSnapshot = {
          handoffId: h.id,
          advanceNumber: h.sourceNumber,
          advanceId: h.sourceId,
          amountNpr: h.amountNpr,
        };
      } else if (line.sourceType === 'payroll_manual_input') {
        const m = manualById.get(line.sourceId ?? '');
        if (m === undefined)
          throw new Error(`payroll register: manual input ${line.sourceId} vanished`);
        sourceSnapshot = {
          manualInputId: m.id,
          kind: m.kind,
          amountNpr: m.amountNpr,
          reason: m.reason,
          enteredBy: m.enteredBy,
          approvedBy: m.approvedBy,
        };
      } else {
        const c = correctionById.get(line.sourceId ?? '');
        if (c === undefined)
          throw new Error(`payroll register: correction ${line.sourceId} vanished`);
        sourceSnapshot = {
          correctionId: c.correction.id,
          number: c.correction.number,
          workDate: c.correction.workDate,
          kind: c.correction.kind,
          dayStatusBefore: c.before,
        };
      }
      return { ...line, sourceSnapshot };
    });
    return { lines: withSnapshot, exceptions };
  }
}
