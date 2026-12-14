import { describe, expect, it } from 'vitest';

import {
  AdvanceWriteOffBodySchema,
  ListTravelAdvancesQuerySchema,
  TravelAdvanceApprovalSnapshotSchema,
  TravelAdvanceInputSchema,
} from './expenses-advances.js';

const EMPLOYEE = '0b6f7a0e-4c1d-4e6b-9f39-2f4a8d2c1e01';
const COST_CENTER = '0b6f7a0e-4c1d-4e6b-9f39-2f4a8d2c1e02';
const VALID_INPUT = {
  employeeId: EMPLOYEE,
  purpose: 'Field visit',
  destination: 'Pokhara',
  tripStart: '2026-12-20',
  tripEnd: '2026-12-22',
  currency: 'USD',
  amount: '100.00',
  costCenterId: COST_CENTER,
  projectId: null,
} as const;

describe('travel advance contracts', () => {
  it('C1 refuses bad input and extra snapshot fields', () => {
    expect(TravelAdvanceInputSchema.safeParse({ ...VALID_INPUT, currency: 'EUR' }).success).toBe(
      false,
    );
    expect(TravelAdvanceInputSchema.safeParse({ ...VALID_INPUT, amount: '1.234' }).success).toBe(
      false,
    );
    const { costCenterId: _costCenterId, ...withoutCostCenter } = VALID_INPUT;
    expect(TravelAdvanceInputSchema.safeParse(withoutCostCenter).success).toBe(false);
    expect(ListTravelAdvancesQuerySchema.safeParse({ overdue: 'yes' }).success).toBe(false);
    expect(AdvanceWriteOffBodySchema.safeParse({ expectedVersion: 1, amountNpr: '1.00' }).success).toBe(
      false,
    );
    expect(
      TravelAdvanceApprovalSnapshotSchema.safeParse({
        employeeName: 'Employee',
        purpose: 'Field visit',
        destination: 'Pokhara',
        tripStart: '2026-12-20',
        tripEnd: '2026-12-22',
        currency: 'USD',
        amount: '100.00',
        amountNpr: '13245.00',
        reason: 'extra key',
      }).success,
    ).toBe(false);
    expect(TravelAdvanceInputSchema.safeParse(VALID_INPUT).success).toBe(true);
  });
});
