import { describe, expect, it } from 'vitest';

import { buildRegisterLines } from './build.js';
import { registerDigest } from './digest.js';
import type { RegisterBuildInput } from './types.js';

const p1Input: RegisterBuildInput = {
  period: { id: 'p1', start: '2026-12-01', end: '2026-12-05' },
  employees: [{ id: 'e1', joinDate: '2025-01-01', exitDate: null }],
  days: [
    {
      employeeId: 'e1',
      workDate: '2026-12-01',
      dayKind: 'workday',
      status: 'present',
      workedMinutes: 480,
      lateMinutes: 0,
      overtimeMinutes: 0,
      exceptionCodes: [],
    },
    {
      employeeId: 'e1',
      workDate: '2026-12-02',
      dayKind: 'workday',
      status: 'half_day',
      workedMinutes: 480,
      lateMinutes: 0,
      overtimeMinutes: 0,
      exceptionCodes: [],
    },
    {
      employeeId: 'e1',
      workDate: '2026-12-03',
      dayKind: 'workday',
      status: 'absent',
      workedMinutes: 480,
      lateMinutes: 0,
      overtimeMinutes: 0,
      exceptionCodes: [],
    },
    {
      employeeId: 'e1',
      workDate: '2026-12-04',
      dayKind: 'weekend',
      status: 'weekend',
      workedMinutes: 120,
      lateMinutes: 0,
      overtimeMinutes: 0,
      exceptionCodes: [],
    },
    {
      employeeId: 'e1',
      workDate: '2026-12-05',
      dayKind: 'workday',
      status: 'present',
      workedMinutes: 480,
      lateMinutes: 15,
      overtimeMinutes: 30,
      exceptionCodes: [],
    },
  ],
  leaveDays: [],
  pendingLeave: [],
  pendingCorrections: [],
  recoveries: [],
  manualInputs: [],
  adjustments: [],
  unmappedPunches: 0,
  unpublishedBsYears: [],
  overdueAdvances: [],
};

describe('payroll register digest', () => {
  it('P7 the digest is stable and order independent', () => {
    const { lines } = buildRegisterLines(p1Input);
    const a = registerDigest(lines);
    const b = registerDigest([...lines].reverse());
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('P8 the digest changes when a value changes', () => {
    const { lines } = buildRegisterLines(p1Input);
    const changed = lines.map((l) => (l.kind === 'present_days' ? { ...l, quantity: '3.00' } : l));
    expect(registerDigest(changed)).not.toBe(registerDigest(lines));
  });
});
