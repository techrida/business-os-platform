import { describe, expect, it } from 'vitest';

import { buildRegisterLines, REGISTER_LINE_KINDS } from './build.js';
import type { RegisterBuildInput, RegisterDayRow } from './types.js';

const P = { id: 'p1', start: '2026-12-01', end: '2026-12-05' };
const E = { id: 'e1', joinDate: '2025-01-01', exitDate: null };

function row(
  date: string,
  status: RegisterDayRow['status'],
  extra: Partial<RegisterDayRow> = {},
): RegisterDayRow {
  return {
    employeeId: 'e1',
    workDate: date,
    dayKind: 'workday',
    status,
    workedMinutes: 480,
    lateMinutes: 0,
    overtimeMinutes: 0,
    exceptionCodes: [],
    ...extra,
  };
}

function inputWith(over: Partial<RegisterBuildInput> = {}): RegisterBuildInput {
  return {
    period: P,
    employees: [E],
    days: [],
    leaveDays: [],
    pendingLeave: [],
    pendingCorrections: [],
    recoveries: [],
    manualInputs: [],
    adjustments: [],
    unmappedPunches: 0,
    unpublishedBsYears: [],
    overdueAdvances: [],
    ...over,
  };
}

const p1Input: RegisterBuildInput = inputWith({
  days: [
    row('2026-12-01', 'present'),
    row('2026-12-02', 'half_day'),
    row('2026-12-03', 'absent'),
    row('2026-12-04', 'weekend', { dayKind: 'weekend', workedMinutes: 120 }),
    row('2026-12-05', 'present', { lateMinutes: 15, overtimeMinutes: 30 }),
  ],
});

describe('payroll register build', () => {
  it('P1 day lines for a plain week', () => {
    const { lines, exceptions } = buildRegisterLines(p1Input);
    expect(exceptions).toEqual([]);
    expect(lines.map((l) => l.kind)).toEqual([...REGISTER_LINE_KINDS].slice(0, 9));
    expect(lines.map((l) => [l.kind, l.unit, l.quantity])).toEqual([
      ['period_days', 'days', '5.00'],
      ['working_days', 'days', '4.00'],
      ['present_days', 'days', '2.50'],
      ['paid_leave_days', 'days', '0.00'],
      ['unpaid_leave_days', 'days', '0.00'],
      ['absent_days', 'days', '1.50'],
      ['late_minutes', 'minutes', '15.00'],
      ['overtime_minutes', 'minutes', '30.00'],
      ['worked_non_working_days', 'days', '1.00'],
    ]);
    for (const line of lines) {
      expect(line.employeeId).toBe('e1');
      expect(line.sourceType).toBe('attendance_period');
      expect(line.sourceId).toBe('p1');
      expect(line.amountNpr).toBeNull();
      expect(line.note).toBeNull();
    }
  });

  it('P2 leave halves count as paid or unpaid and reduce absence', () => {
    const base = p1Input.days;
    const { lines } = buildRegisterLines(
      inputWith({
        days: base.map((d) =>
          d.workDate === '2026-12-03' ? { ...d, status: 'on_leave' as const } : d,
        ),
        leaveDays: [
          { employeeId: 'e1', date: '2026-12-03', part: 'full', paid: true },
          { employeeId: 'e1', date: '2026-12-02', part: 'second_half', paid: false },
        ],
      }),
    );
    const q = (kind: string) => lines.find((l) => l.kind === kind)?.quantity;
    expect(q('paid_leave_days')).toBe('1.00');
    expect(q('unpaid_leave_days')).toBe('0.50');
    expect(q('absent_days')).toBe('0.00');
  });

  it('P3 a join or exit inside the period narrows the window', () => {
    const { lines } = buildRegisterLines(
      inputWith({
        employees: [
          { id: 'e1', joinDate: '2026-12-03', exitDate: null },
          { id: 'e2', joinDate: '2025-01-01', exitDate: '2026-11-30' },
        ],
        days: [
          row('2026-12-03', 'present'),
          row('2026-12-04', 'present'),
          row('2026-12-05', 'present'),
        ],
      }),
    );
    expect(lines.filter((l) => l.employeeId === 'e2')).toEqual([]);
    const q = (kind: string) => lines.find((l) => l.kind === kind)?.quantity;
    expect(q('period_days')).toBe('3.00');
    expect(q('present_days')).toBe('3.00');
  });

  it('P4 each exception code with its severity and sentence', () => {
    const { exceptions } = buildRegisterLines(
      inputWith({
        employees: [{ id: 'e1', joinDate: null, exitDate: null }],
        days: [
          row('2026-12-01', 'present'),
          row('2026-12-02', 'incomplete', { exceptionCodes: ['no_shift'] }),
        ],
        pendingLeave: [{ employeeId: 'e1', count: 2 }],
        pendingCorrections: [{ employeeId: 'e1', count: 1 }],
        unmappedPunches: 1,
        unpublishedBsYears: [2083],
        overdueAdvances: [{ employeeId: 'e1', advanceId: 'a1' }],
      }),
    );
    expect(exceptions).toEqual([
      {
        employeeId: 'e1',
        code: 'attendance_incomplete',
        severity: 'blocker',
        detail: 'Attendance is missing or incomplete for 4 days.',
      },
      {
        employeeId: 'e1',
        code: 'pending_leave',
        severity: 'blocker',
        detail: '2 leave requests are waiting for a decision.',
      },
      {
        employeeId: 'e1',
        code: 'pending_correction',
        severity: 'blocker',
        detail: '1 attendance correction is waiting for a decision.',
      },
      {
        employeeId: null,
        code: 'unmapped_punches',
        severity: 'warning',
        detail: '1 device punch belongs to no employee.',
      },
      {
        employeeId: 'e1',
        code: 'no_shift',
        severity: 'warning',
        detail: 'No shift applies on 1 day.',
      },
      {
        employeeId: 'e1',
        code: 'no_join_date',
        severity: 'blocker',
        detail: 'The employee record has no join date.',
      },
      {
        employeeId: null,
        code: 'calendar_unpublished',
        severity: 'blocker',
        detail: 'The holiday list of 2083 is not published.',
      },
      {
        employeeId: 'e1',
        code: 'advance_overdue',
        severity: 'warning',
        detail: 'A travel advance is past its settlement date.',
      },
    ]);
  });

  it('P5 money and adjustment lines', () => {
    const { lines } = buildRegisterLines(
      inputWith({
        employees: [],
        recoveries: [{ handoffId: 'h1', employeeId: 'e2', amountNpr: '5000.00' }],
        manualInputs: [
          { id: 'm1', employeeId: 'e1', kind: 'deduction', amountNpr: '250.00' },
          { id: 'm2', employeeId: 'e1', kind: 'addition', amountNpr: '100.00' },
        ],
        adjustments: [{ correctionId: 'c1', employeeId: 'e1', unit: 'days', quantity: '0.50' }],
      }),
    );
    expect(lines).toEqual([
      {
        employeeId: 'e1',
        kind: 'manual_deduction',
        unit: 'npr',
        quantity: null,
        amountNpr: '250.00',
        sourceType: 'payroll_manual_input',
        sourceId: 'm1',
        note: null,
      },
      {
        employeeId: 'e1',
        kind: 'manual_addition',
        unit: 'npr',
        quantity: null,
        amountNpr: '100.00',
        sourceType: 'payroll_manual_input',
        sourceId: 'm2',
        note: null,
      },
      {
        employeeId: 'e1',
        kind: 'prior_period_adjustment',
        unit: 'days',
        quantity: '0.50',
        amountNpr: null,
        sourceType: 'attendance_correction',
        sourceId: 'c1',
        note: null,
      },
      {
        employeeId: 'e2',
        kind: 'advance_recovery',
        unit: 'npr',
        quantity: null,
        amountNpr: '5000.00',
        sourceType: 'expense_payment_handoff',
        sourceId: 'h1',
        note: null,
      },
    ]);
  });

  it('P6 the result does not depend on input order', () => {
    const original = buildRegisterLines({
      ...p1Input,
      employees: [
        { id: 'e1', joinDate: '2025-01-01', exitDate: null },
        { id: 'e2', joinDate: '2025-01-01', exitDate: null },
      ],
    });
    const reversed = buildRegisterLines({
      ...p1Input,
      employees: [
        { id: 'e2', joinDate: '2025-01-01', exitDate: null },
        { id: 'e1', joinDate: '2025-01-01', exitDate: null },
      ],
      days: [...p1Input.days].reverse(),
    });
    expect(reversed.lines).toEqual(original.lines);
  });
});
