// Contracts of payroll runs and exceptions (P7 unit F30; test T1).
// Run with: pnpm --filter @bos/contracts exec vitest run src/payroll/runs.test.ts
import { describe, expect, it } from 'vitest';

import { CreatePayrollRunBodySchema } from './runs.js';

const ID = '11111111-1111-4111-8111-111111111111';

describe('payroll run contracts (F30)', () => {
  it('T1 payroll run bodies parse strictly', () => {
    const body = { fiscalPeriodId: ID, kind: 'regular', isTrial: false };
    expect(CreatePayrollRunBodySchema.safeParse(body).success).toBe(true);
    expect(CreatePayrollRunBodySchema.safeParse({ ...body, kind: 'monthly' }).success).toBe(false);
    expect(CreatePayrollRunBodySchema.safeParse({ ...body, extra: true }).success).toBe(false);
  });
});
