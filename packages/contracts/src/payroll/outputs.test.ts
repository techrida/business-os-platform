import { describe, expect, it } from 'vitest';

import {
  CreatePayrollPayoutBatchBodySchema,
  PayrollReportKeySchema,
  PayrollReportQuerySchema,
} from './outputs.js';

describe('payroll outputs contracts', () => {
  it('C1 the outputs contracts accept and refuse', () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const fiscalPeriodId = '22222222-2222-4222-8222-222222222222';
    expect(PayrollReportQuerySchema.safeParse({}).success).toBe(false);
    expect(PayrollReportQuerySchema.safeParse({ runId, fiscalPeriodId }).success).toBe(false);
    expect(PayrollReportQuerySchema.parse({ runId, export: '1' })).toEqual({
      runId,
      export: '1',
    });
    expect(
      CreatePayrollPayoutBatchBodySchema.safeParse({
        expectedVersion: 0,
        fromBankAccountId: runId,
        paidOn: '2026-12-16',
      }).success,
    ).toBe(false);
    expect(PayrollReportKeySchema.safeParse('payslips').success).toBe(false);
  });
});
