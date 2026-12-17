import { describe, expect, it } from 'vitest';

import { PayrollRegisterDetailDtoSchema } from './payroll-inputs.js';

const id = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';
const employee = { id, employeeNo: 'E-001', displayName: 'Anita Break', userId };
const stamp = '2026-12-16T10:00:00.000Z';

const detail = {
  id,
  periodId: id,
  versionNo: 1,
  status: 'locked',
  builtAt: stamp,
  builtBy: userId,
  lockedAt: stamp,
  lockedBy: userId,
  sourceDigest: 'a'.repeat(64),
  reopenReason: null,
  consumedRefId: null,
  consumedAt: null,
  version: 2,
  createdAt: stamp,
  updatedAt: stamp,
  periodLabel: 'Mangsir 2083',
  periodStart: '2026-11-17',
  periodEnd: '2026-12-15',
  employees: 1,
  openBlockers: 0,
  consumed: false,
  builtByName: 'Rhea Cruiter',
  lockedByName: 'Holly Day',
  lines: [
    {
      id,
      registerId: id,
      employeeId: id,
      kind: 'present_days',
      quantity: '20.00',
      unit: 'days',
      amountNpr: null,
      sourceType: 'attendance_period',
      sourceId: id,
      sourceSnapshot: { periodId: id },
      note: null,
      createdAt: stamp,
      employee,
    },
  ],
  exceptions: [
    {
      id,
      registerId: id,
      employeeId: null,
      code: 'unmapped_punches',
      severity: 'warning',
      detail: '1 device punch belongs to no employee.',
      waivedBy: null,
      waivedAt: null,
      waiveReason: null,
      version: 1,
      createdAt: stamp,
      updatedAt: stamp,
      employee: null,
    },
  ],
};

describe('payroll-input contracts', () => {
  it('C2 the detail DTO parses a register with lines and exceptions and refuses an unknown key', () => {
    expect(PayrollRegisterDetailDtoSchema.parse(detail)).toEqual(detail);
    expect(() => PayrollRegisterDetailDtoSchema.parse({ ...detail, salary: '1000.00' })).toThrow();
  });
});
