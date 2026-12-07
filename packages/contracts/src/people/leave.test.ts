import { describe, expect, it } from 'vitest';

import {
  CreateLeaveAdjustmentBodySchema,
  CreateLeaveTypeBodySchema,
  LeavePolicyInputSchema,
} from './leave.js';

const type = { key: 'study', name: 'Study leave', paid: true, sensitive: false };

const monthlyRule = {
  effectiveFrom: '2026-01-01',
  accrualMethod: 'monthly',
  accrualDays: '1.50',
  maxBalanceDays: '15.00',
  eligibility: { genders: ['female'], employmentTypes: ['permanent'], minServiceDays: 90 },
  allowHalfDay: true,
  allowNegative: false,
  countNonWorkingDays: false,
  payrollImpact: 'none',
};

const adjustment = {
  employeeId: '00000000-0000-4000-8000-000000000001',
  leaveTypeId: '00000000-0000-4000-8000-000000000002',
  leaveYearId: '00000000-0000-4000-8000-000000000003',
  entryKind: 'opening',
  days: '5',
  effectiveDate: '2026-12-07',
  note: 'Carried over from the old system',
};

describe('leave contracts', () => {
  it('leave bodies refuse bad keys, negative days and extra keys', () => {
    expect(CreateLeaveTypeBodySchema.safeParse(type).success).toBe(true);
    expect(CreateLeaveTypeBodySchema.safeParse({ ...type, key: 'Annual' }).success).toBe(false);
    expect(CreateLeaveTypeBodySchema.safeParse({ ...type, key: '1x' }).success).toBe(false);

    expect(LeavePolicyInputSchema.safeParse(monthlyRule).success).toBe(true);
    expect(LeavePolicyInputSchema.safeParse({ ...monthlyRule, accrualDays: '-1' }).success).toBe(
      false,
    );
    expect(
      LeavePolicyInputSchema.safeParse({ ...monthlyRule, eligibility: { genders: ['robot'] } })
        .success,
    ).toBe(false);
    expect(LeavePolicyInputSchema.safeParse({ ...monthlyRule, extra: true }).success).toBe(false);

    expect(CreateLeaveAdjustmentBodySchema.safeParse(adjustment).success).toBe(true);
    expect(
      CreateLeaveAdjustmentBodySchema.safeParse({ ...adjustment, entryKind: 'accrual' }).success,
    ).toBe(false);
  });
});
