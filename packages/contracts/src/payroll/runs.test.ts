// Contracts of payroll runs and exceptions (P7 unit F30; test T1).
// Run with: pnpm --filter @bos/contracts exec vitest run src/payroll/runs.test.ts
import { describe, expect, it } from 'vitest';

import {
  CreatePayrollRunBodySchema,
  PAYROLL_EXCEPTION_CODES,
  PAYROLL_EXCEPTION_TEXT,
  PayrollRunDetailDtoSchema,
} from './runs.js';

const ID = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-12-01T10:00:00.000Z';

describe('payroll run contracts (F30)', () => {
  it('T1 payroll run bodies and DTOs parse', () => {
    const body = { fiscalPeriodId: ID, kind: 'regular', isTrial: false };
    expect(CreatePayrollRunBodySchema.safeParse(body).success).toBe(true);
    expect(CreatePayrollRunBodySchema.safeParse({ ...body, kind: 'monthly' }).success).toBe(false);
    expect(CreatePayrollRunBodySchema.safeParse({ ...body, extra: true }).success).toBe(false);

    const detail = {
      id: ID,
      fiscalPeriodId: ID,
      runVersion: 1,
      kind: 'regular',
      isTrial: false,
      inputRegisterId: ID,
      inputRegisterVersion: 1,
      status: 'calculated',
      totals: {
        gross: '50000.00',
        deductions: '5000.00',
        employerContributions: '10000.00',
        net: '45000.00',
        employees: 1,
      },
      configHash: 'abc123',
      approvalRequestId: null,
      preparedBy: ID,
      calculatedAt: NOW,
      lockedAt: null,
      supersededReason: null,
      version: 2,
      createdAt: NOW,
      updatedAt: NOW,
      periodName: 'Month 8',
      preparedByName: 'Finance One',
      calculating: false,
      blockers: 0,
      warnings: 1,
      payslipCount: 1,
      publishedCount: 0,
      paidCount: 0,
      usesExample: false,
    };
    expect(PayrollRunDetailDtoSchema.safeParse(detail).success).toBe(true);
    for (const code of PAYROLL_EXCEPTION_CODES) {
      expect(PAYROLL_EXCEPTION_TEXT[code].length).toBeGreaterThan(0);
    }
    expect(Object.keys(PAYROLL_EXCEPTION_TEXT).sort()).toEqual([...PAYROLL_EXCEPTION_CODES].sort());
  });
});
