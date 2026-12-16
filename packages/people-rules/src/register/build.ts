import type {
  RegisterBuildInput,
  RegisterDayRow,
  RegisterException,
  RegisterLine,
} from './types.js';

/** The line kinds this builder writes, in display and sort order (PAYROLL_INPUT_LINE_KINDS of tables.md 21). */
export const REGISTER_LINE_KINDS = [
  'period_days',
  'working_days',
  'present_days',
  'paid_leave_days',
  'unpaid_leave_days',
  'absent_days',
  'late_minutes',
  'overtime_minutes',
  'worked_non_working_days',
  'advance_recovery',
  'manual_deduction',
  'manual_addition',
  'prior_period_adjustment',
] as const;
export const REGISTER_EXCEPTION_CODES = [
  'attendance_incomplete',
  'pending_leave',
  'pending_correction',
  'unmapped_punches',
  'no_shift',
  'no_join_date',
  'calendar_unpublished',
  'advance_overdue',
] as const;
export const REGISTER_EXCEPTION_SEVERITY: Readonly<
  Record<(typeof REGISTER_EXCEPTION_CODES)[number], 'blocker' | 'warning'>
> = {
  attendance_incomplete: 'blocker',
  pending_leave: 'blocker',
  pending_correction: 'blocker',
  unmapped_punches: 'warning',
  no_shift: 'warning',
  no_join_date: 'blocker',
  calendar_unpublished: 'blocker',
  advance_overdue: 'warning',
};

const days = (halves: number) => (halves / 2).toFixed(2);
const count = (n: number) => n.toFixed(2);
const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const kindIndex = (kind: string) => {
  const index = (REGISTER_LINE_KINDS as readonly string[]).indexOf(kind);
  return index === -1 ? REGISTER_LINE_KINDS.length : index;
};
const codeIndex = (code: string) => (REGISTER_EXCEPTION_CODES as readonly string[]).indexOf(code);
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function buildRegisterLines(input: RegisterBuildInput): {
  lines: RegisterLine[];
  exceptions: RegisterException[];
} {
  const lines: RegisterLine[] = [];
  const exceptions: RegisterException[] = [];
  const p = input.period;

  for (const e of input.employees) {
    const from = e.joinDate !== null && e.joinDate > p.start ? e.joinDate : p.start;
    const to = e.exitDate !== null && e.exitDate < p.end ? e.exitDate : p.end;
    if (to < from) continue;

    const rows = input.days.filter(
      (r) => r.employeeId === e.id && from <= r.workDate && r.workDate <= to,
    );
    const leave = input.leaveDays.filter(
      (l) => l.employeeId === e.id && from <= l.date && l.date <= to,
    );
    const leaveHalves = (date: string) =>
      Math.min(
        2,
        leave
          .filter((l) => l.date === date)
          .reduce((sum, l) => sum + (l.part === 'full' ? 2 : 1), 0),
      );

    const periodDays = daysInclusive(from, to);
    const working = rows.filter((r) => r.dayKind === 'workday').length;
    const presentHalves = rows.reduce(
      (sum, r) => sum + (r.status === 'present' ? 2 : r.status === 'half_day' ? 1 : 0),
      0,
    );
    const leaveHalvesOf = (l: (typeof leave)[number]) => (l.part === 'full' ? 2 : 1);
    const paidHalves = leave.filter((l) => l.paid).reduce((sum, l) => sum + leaveHalvesOf(l), 0);
    const unpaidHalves = leave.filter((l) => !l.paid).reduce((sum, l) => sum + leaveHalvesOf(l), 0);
    const absentHalves = rows
      .filter(
        (r) =>
          r.dayKind === 'workday' &&
          (r.status === 'present' ||
            r.status === 'half_day' ||
            r.status === 'absent' ||
            r.status === 'on_leave'),
      )
      .reduce(
        (sum, r) =>
          sum +
          Math.max(
            0,
            2 -
              (r.status === 'present' ? 2 : r.status === 'half_day' ? 1 : 0) -
              leaveHalves(r.workDate),
          ),
        0,
      );
    const late = rows.reduce((sum, r) => sum + r.lateMinutes, 0);
    const overtime = rows.reduce((sum, r) => sum + r.overtimeMinutes, 0);
    const nonWorking = rows.filter((r) => r.dayKind !== 'workday' && r.workedMinutes > 0).length;

    const pushDayLine = (kind: string, unit: 'days' | 'minutes', quantity: string): void => {
      lines.push({
        employeeId: e.id,
        kind,
        unit,
        quantity,
        amountNpr: null,
        sourceType: 'attendance_period',
        sourceId: p.id,
        note: null,
      });
    };
    pushDayLine('period_days', 'days', count(periodDays));
    pushDayLine('working_days', 'days', count(working));
    pushDayLine('present_days', 'days', days(presentHalves));
    pushDayLine('paid_leave_days', 'days', days(paidHalves));
    pushDayLine('unpaid_leave_days', 'days', days(unpaidHalves));
    pushDayLine('absent_days', 'days', days(absentHalves));
    pushDayLine('late_minutes', 'minutes', count(late));
    pushDayLine('overtime_minutes', 'minutes', count(overtime));
    pushDayLine('worked_non_working_days', 'days', count(nonWorking));

    const incompleteDays =
      rows.filter((r) => r.status === 'incomplete').length + Math.max(0, periodDays - rows.length);
    if (incompleteDays > 0) {
      exceptions.push({
        employeeId: e.id,
        code: 'attendance_incomplete',
        severity: REGISTER_EXCEPTION_SEVERITY.attendance_incomplete,
        detail: `Attendance is missing or incomplete for ${plural(incompleteDays, 'day', 'days')}.`,
      });
    }
    const pl = input.pendingLeave.find((r) => r.employeeId === e.id);
    if (pl !== undefined && pl.count > 0) {
      exceptions.push({
        employeeId: e.id,
        code: 'pending_leave',
        severity: REGISTER_EXCEPTION_SEVERITY.pending_leave,
        detail:
          pl.count === 1
            ? '1 leave request is waiting for a decision.'
            : `${pl.count} leave requests are waiting for a decision.`,
      });
    }
    const pc = input.pendingCorrections.find((r) => r.employeeId === e.id);
    if (pc !== undefined && pc.count > 0) {
      exceptions.push({
        employeeId: e.id,
        code: 'pending_correction',
        severity: REGISTER_EXCEPTION_SEVERITY.pending_correction,
        detail:
          pc.count === 1
            ? '1 attendance correction is waiting for a decision.'
            : `${pc.count} attendance corrections are waiting for a decision.`,
      });
    }
    const noShift = rows.filter((r) => r.exceptionCodes.includes('no_shift')).length;
    if (noShift > 0) {
      exceptions.push({
        employeeId: e.id,
        code: 'no_shift',
        severity: REGISTER_EXCEPTION_SEVERITY.no_shift,
        detail: `No shift applies on ${plural(noShift, 'day', 'days')}.`,
      });
    }
    if (e.joinDate === null) {
      exceptions.push({
        employeeId: e.id,
        code: 'no_join_date',
        severity: REGISTER_EXCEPTION_SEVERITY.no_join_date,
        detail: 'The employee record has no join date.',
      });
    }
  }

  for (const r of input.recoveries) {
    lines.push({
      employeeId: r.employeeId,
      kind: 'advance_recovery',
      unit: 'npr',
      quantity: null,
      amountNpr: r.amountNpr,
      sourceType: 'expense_payment_handoff',
      sourceId: r.handoffId,
      note: null,
    });
  }
  for (const m of input.manualInputs) {
    lines.push({
      employeeId: m.employeeId,
      kind: m.kind === 'deduction' ? 'manual_deduction' : 'manual_addition',
      unit: 'npr',
      quantity: null,
      amountNpr: m.amountNpr,
      sourceType: 'payroll_manual_input',
      sourceId: m.id,
      note: null,
    });
  }
  for (const a of input.adjustments) {
    lines.push({
      employeeId: a.employeeId,
      kind: 'prior_period_adjustment',
      unit: a.unit,
      quantity: a.quantity,
      amountNpr: null,
      sourceType: 'attendance_correction',
      sourceId: a.correctionId,
      note: null,
    });
  }

  if (input.unmappedPunches > 0) {
    exceptions.push({
      employeeId: null,
      code: 'unmapped_punches',
      severity: REGISTER_EXCEPTION_SEVERITY.unmapped_punches,
      detail:
        input.unmappedPunches === 1
          ? '1 device punch belongs to no employee.'
          : `${input.unmappedPunches} device punches belong to no employee.`,
    });
  }
  for (const y of [...new Set(input.unpublishedBsYears)].sort((a, b) => a - b)) {
    exceptions.push({
      employeeId: null,
      code: 'calendar_unpublished',
      severity: REGISTER_EXCEPTION_SEVERITY.calendar_unpublished,
      detail: `The holiday list of ${y} is not published.`,
    });
  }
  for (const a of input.overdueAdvances) {
    exceptions.push({
      employeeId: a.employeeId,
      code: 'advance_overdue',
      severity: REGISTER_EXCEPTION_SEVERITY.advance_overdue,
      detail: 'A travel advance is past its settlement date.',
    });
  }

  lines.sort(
    (a, b) =>
      compareText(a.employeeId, b.employeeId) ||
      kindIndex(a.kind) - kindIndex(b.kind) ||
      compareText(a.sourceId ?? '', b.sourceId ?? ''),
  );
  exceptions.sort(
    (a, b) =>
      codeIndex(a.code) - codeIndex(b.code) ||
      (a.employeeId === null
        ? b.employeeId === null
          ? 0
          : -1
        : b.employeeId === null
          ? 1
          : compareText(a.employeeId, b.employeeId)) ||
      compareText(a.detail, b.detail),
  );
  return { lines, exceptions };
}

/** Calendar days from `from` to `to`, both inclusive (AD date strings); 0 when `to` is before `from`. */
export function daysInclusive(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const ms = Date.UTC(ty ?? 0, (tm ?? 1) - 1, td ?? 0) - Date.UTC(fy ?? 0, (fm ?? 1) - 1, fd ?? 0);
  return Math.max(0, Math.round(ms / 86_400_000) + 1);
}
