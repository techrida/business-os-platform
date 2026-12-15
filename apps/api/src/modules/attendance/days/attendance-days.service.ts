import {
  attendanceDays,
  attendanceRecalcQueue,
  ATTENDANCE_DAY_EXCEPTION_CODES,
  employees,
  scoped,
} from '@bos/db';
import type { RecalculateAttendanceBody, RecalculateAttendanceResult } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import {
  ATTENDANCE_CALC_VERSION,
  calculateDay,
  punchWindow,
  type ShiftInput,
} from '@bos/people-rules';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, between, eq, inArray, ne } from 'drizzle-orm';

import { enqueueAttendanceRecalc } from '../../employees/attendance-recalc';
import { AttendanceCaller } from '../attendance.caller';
import { addDays, daysFrom } from '../shifts/shifts.rules';
import { ShiftsService, type ShiftOnDate } from '../shifts/shifts.service';
import { LeaveRequestsReadService } from '../../leave/requests/leave-requests-read.service';
import { WorkCalendarService } from '../../work-calendar/work-calendar.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import {
  ATTENDANCE_SETTLE_DAYS,
  ATTENDANCE_SETTLE_EVERY_MINUTES,
  ATTENDANCE_FIRST_RUN_DAYS,
  assertDaysRange,
  periodLocked,
  badRequest,
} from './attendance-days.rules';
import { AttendanceDayInputsService } from './attendance-day-inputs';

/** Which days are in a locked period. H22 registers the real one; until then nothing is locked. */
export interface AttendanceDayLockCheck {
  lockedDays(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
  ): Promise<ReadonlySet<string>>;
}

export const ATTENDANCE_CLOCK = Symbol('ATTENDANCE_CLOCK');

@Injectable()
export class AttendanceDaysService {
  private lockCheck: AttendanceDayLockCheck | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly shifts: ShiftsService,
    private readonly calendar: WorkCalendarService,
    private readonly leave: LeaveRequestsReadService,
    private readonly inputs: AttendanceDayInputsService,
    @Optional() @Inject(ATTENDANCE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  registerLockCheck(check: AttendanceDayLockCheck): void {
    if (this.lockCheck !== null) throw new Error('attendance lock check already registered');
    this.lockCheck = check;
  }

  async lockedDays(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
  ): Promise<ReadonlySet<string>> {
    return this.lockCheck === null ? new Set() : this.lockCheck.lockedDays(tx, scope, from, to);
  }

  async ensureRecentDays(tx: DbTransaction, scope: TxScope, now: Date): Promise<number> {
    const today = kathmanduDateString(now);
    const [any] = await tx
      .select({ id: attendanceDays.id })
      .from(attendanceDays)
      .where(scoped(scope).where(attendanceDays))
      .limit(1);
    const first = addDays(today, any ? -ATTENDANCE_SETTLE_DAYS : -ATTENDANCE_FIRST_RUN_DAYS);
    const people = await tx
      .select({ id: employees.id, joinDate: employees.joinDate, exitDate: employees.exitDate })
      .from(employees)
      .where(scoped(scope).where(employees, ne(employees.status, 'exited')));
    const existing = await tx
      .select({
        employeeId: attendanceDays.employeeId,
        workDate: attendanceDays.workDate,
        computedAt: attendanceDays.computedAt,
      })
      .from(attendanceDays)
      .where(scoped(scope).where(attendanceDays, between(attendanceDays.workDate, first, today)));
    const byPersonDay = new Map(existing.map((row) => [`${row.employeeId}:${row.workDate}`, row]));
    const staleBefore = new Date(now.getTime() - ATTENDANCE_SETTLE_EVERY_MINUTES * 60_000);
    const queued: { employeeId: string; workDate: string }[] = [];
    for (const person of people) {
      for (const day of daysFrom(first, today)) {
        if (
          (person.joinDate !== null && day < person.joinDate) ||
          (person.exitDate !== null && day > person.exitDate)
        )
          continue;
        const row = byPersonDay.get(`${person.id}:${day}`);
        if (
          row === undefined ||
          (day >= addDays(today, -ATTENDANCE_SETTLE_DAYS) && row.computedAt < staleBefore)
        )
          queued.push({ employeeId: person.id, workDate: day });
      }
    }
    return enqueueAttendanceRecalc(tx, scope, queued, 'first_run');
  }

  async drainBatch(tx: DbTransaction, scope: TxScope, now: Date): Promise<number> {
    const rows = await tx
      .select({
        id: attendanceRecalcQueue.id,
        employeeId: attendanceRecalcQueue.employeeId,
        workDate: attendanceRecalcQueue.workDate,
      })
      .from(attendanceRecalcQueue)
      .where(scoped(scope).where(attendanceRecalcQueue))
      .orderBy(asc(attendanceRecalcQueue.queuedAt), asc(attendanceRecalcQueue.id))
      .limit(500)
      .for('update', { skipLocked: true });
    if (rows.length === 0) return 0;
    const grouped = new Map<string, string[]>();
    for (const row of rows)
      grouped.set(row.employeeId, [...(grouped.get(row.employeeId) ?? []), row.workDate]);
    const allDays = rows.map((row) => row.workDate).sort();
    const locked = await this.lockedDays(tx, scope, allDays[0]!, allDays.at(-1)!);
    for (const [employeeId, queuedDays] of grouped) {
      const days = new Set(queuedDays.filter((day) => !locked.has(day)));
      for (const day of queuedDays) {
        if ((await this.shifts.shiftOn(tx, scope, employeeId, addDays(day, -1)))?.crossesMidnight) {
          const prior = addDays(day, -1);
          if (!locked.has(prior)) days.add(prior);
        }
      }
      await this.recalculate(tx, scope, employeeId, [...days], now);
    }
    await tx.delete(attendanceRecalcQueue).where(
      scoped(scope).where(
        attendanceRecalcQueue,
        inArray(
          attendanceRecalcQueue.id,
          rows.map((row) => row.id),
        ),
      ),
    );
    return rows.length;
  }

  async recalculate(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    days: readonly string[],
    now: Date,
  ): Promise<number> {
    if (days.length === 0) return 0;
    const ordered = [...new Set(days)].sort();
    const [employee] = await tx
      .select({
        id: employees.id,
        joinDate: employees.joinDate,
        exitDate: employees.exitDate,
        status: employees.status,
      })
      .from(employees)
      .where(scoped(scope).where(employees, eq(employees.id, employeeId)))
      .limit(1);
    if (!employee) return 0;
    const first = ordered[0]!;
    const last = ordered.at(-1)!;
    const from = addDays(first, -1);
    const calendarMap = new Map<
      string,
      Awaited<ReturnType<WorkCalendarService['daysBetween']>>[number]
    >();
    for (let offset = 0; offset < ordered.length;) {
      let endOffset = offset;
      while (
        endOffset + 1 < ordered.length &&
        daysFrom(ordered[offset]!, ordered[endOffset + 1]!).length <= 399
      )
        endOffset += 1;
      const group = await this.calendar.daysBetween(
        tx,
        scope,
        addDays(ordered[offset]!, -1),
        ordered[endOffset]!,
        employeeId,
      );
      for (const day of group) calendarMap.set(day.date, day);
      offset = endOffset + 1;
    }
    const shiftMap = new Map<string, ShiftOnDate | null>();
    for (const day of ordered) {
      for (const date of [addDays(day, -1), day]) {
        if (!shiftMap.has(date))
          shiftMap.set(date, await this.shifts.shiftOn(tx, scope, employeeId, date));
      }
    }
    const leaveRows = await this.leave.approvedDaysBetween(tx, scope, from, last, [employeeId]);
    const leaveMap = new Map<string, (typeof leaveRows)[number]>();
    for (const row of leaveRows) {
      const old = leaveMap.get(row.date);
      if (!old || row.part === 'full') leaveMap.set(row.date, row);
    }
    const firstShift = shiftMap.get(first) ?? null;
    const previousShift = shiftMap.get(addDays(first, -1)) ?? null;
    const finalShift = shiftMap.get(last) ?? null;
    const finalPrevious = shiftMap.get(addDays(last, -1)) ?? null;
    const windowFrom = punchWindow(first, firstShift, previousShift).from;
    const windowTo = punchWindow(last, finalShift, finalPrevious).to;
    const punches = await this.inputs.punchesFor(
      tx,
      scope,
      employeeId,
      new Date(windowFrom),
      new Date(windowTo),
    );
    let changed = 0;
    for (const day of ordered) {
      if (
        (employee.joinDate !== null && day < employee.joinDate) ||
        (employee.exitDate !== null && day > employee.exitDate)
      ) {
        const removed = await tx
          .delete(attendanceDays)
          .where(
            scoped(scope).where(
              attendanceDays,
              and(eq(attendanceDays.employeeId, employeeId), eq(attendanceDays.workDate, day)),
            ),
          )
          .returning({ id: attendanceDays.id });
        changed += removed.length;
        continue;
      }
      const calendarDay = calendarMap.get(day);
      if (!calendarDay) throw new Error(`attendance calendar day missing: ${day}`);
      const shift = shiftMap.get(day) ?? null;
      const window = punchWindow(day, shift, shiftMap.get(addDays(day, -1)) ?? null);
      const dayPunches = punches.filter((punch) => window.from <= punch.at && punch.at < window.to);
      const leave = leaveMap.get(day) ?? null;
      const shiftInput: ShiftInput | null =
        shift === null
          ? null
          : {
              startTime: shift.startTime,
              endTime: shift.endTime,
              crossesMidnight: shift.crossesMidnight,
              breakMinutes: shift.breakMinutes,
              graceInMinutes: shift.graceInMinutes,
              graceOutMinutes: shift.graceOutMinutes,
              fullDayMinutes: shift.fullDayMinutes,
              halfDayMinutes: shift.halfDayMinutes,
              overtimeAfterMinutes: shift.overtimeAfterMinutes,
            };
      const result = calculateDay({
        workDate: day,
        dayKind: calendarDay.kind,
        shift: shiftInput,
        punches: dayPunches.map(({ at, direction, source, id }) => ({ at, direction, source, id })),
        leave: leave === null ? null : { requestId: leave.requestId, part: leave.part },
        calendarPublished: calendarDay.published,
        photoMissing: dayPunches.some((punch) => punch.photoMissing),
        now: now.toISOString(),
      });
      const sources = [
        ...dayPunches.map(({ source, id, at, direction, label }) => ({
          kind: source,
          id,
          at,
          direction,
          label,
        })),
        ...(leave === null
          ? []
          : [
              {
                kind: 'leave' as const,
                id: leave.requestId,
                at: null,
                direction: null,
                label: leave.part === 'full' ? 'Leave' : 'Half-day leave',
              },
            ]),
      ];
      const values = {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId,
        workDate: day,
        dayKind: result.dayKind,
        shiftId: shift?.shiftId ?? null,
        firstIn: result.firstIn === null ? null : new Date(result.firstIn),
        lastOut: result.lastOut === null ? null : new Date(result.lastOut),
        workedMinutes: result.workedMinutes,
        lateMinutes: result.lateMinutes,
        earlyMinutes: result.earlyMinutes,
        overtimeMinutes: result.overtimeMinutes,
        status: result.status,
        leaveRequestId: leave?.requestId ?? null,
        sources,
        exceptionCodes: result.exceptionCodes as (typeof ATTENDANCE_DAY_EXCEPTION_CODES)[number][],
        calcVersion: ATTENDANCE_CALC_VERSION,
        computedAt: now,
      };
      await tx
        .insert(attendanceDays)
        .values(values)
        .onConflictDoUpdate({
          target: [
            attendanceDays.tenantId,
            attendanceDays.organizationId,
            attendanceDays.employeeId,
            attendanceDays.workDate,
          ],
          set: {
            dayKind: values.dayKind,
            shiftId: values.shiftId,
            firstIn: values.firstIn,
            lastOut: values.lastOut,
            workedMinutes: values.workedMinutes,
            lateMinutes: values.lateMinutes,
            earlyMinutes: values.earlyMinutes,
            overtimeMinutes: values.overtimeMinutes,
            status: values.status,
            leaveRequestId: values.leaveRequestId,
            sources: values.sources,
            exceptionCodes: values.exceptionCodes,
            calcVersion: values.calcVersion,
            computedAt: now,
            updatedAt: now,
          },
        });
      changed += 1;
    }
    return changed;
  }

  async queueRange(body: RecalculateAttendanceBody): Promise<RecalculateAttendanceResult> {
    const { scope, actor } = this.caller.current();
    assertDaysRange(body.from, body.to);
    const today = kathmanduDateString(this.clock());
    if (body.to > today) throw badRequest('Days in the future cannot be recalculated');
    const queued = await withTx(this.db, scope, actor, async (tx) => {
      const locked = await this.lockedDays(tx, scope, body.from, body.to);
      if (locked.size > 0) throw periodLocked();
      const people = await tx
        .select({ id: employees.id, joinDate: employees.joinDate, exitDate: employees.exitDate })
        .from(employees)
        .where(
          scoped(scope).where(
            employees,
            body.employeeIds === undefined
              ? ne(employees.status, 'exited')
              : inArray(employees.id, body.employeeIds),
          ),
        );
      const days = daysFrom(body.from, body.to);
      const pairs: { employeeId: string; workDate: string }[] = [];
      for (const person of people)
        for (const day of days) {
          if (
            (person.joinDate === null || day >= person.joinDate) &&
            (person.exitDate === null || day <= person.exitDate)
          )
            pairs.push({ employeeId: person.id, workDate: day });
        }
      return enqueueAttendanceRecalc(tx, scope, pairs, 'manual');
    });
    return { queued };
  }
}
