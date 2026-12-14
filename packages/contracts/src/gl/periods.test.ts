import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { domainEvent } from '../events/registry.js';
import { CloseCheckResultSchema, PeriodClosedErrorSchema } from './periods.js';

describe('GL periods contracts (P7 F05)', () => {
  it('PeriodClosedErrorSchema reads the error a LedgerError produces', () => {
    const valid = {
      code: 'PERIOD_CLOSED',
      message: 'Shrawan 2082 is closed',
      details: { periodName: 'Shrawan 2082', accountingDate: '2025-07-20' },
    };
    expect(PeriodClosedErrorSchema.parse(valid)).toEqual(valid);
    expect(
      PeriodClosedErrorSchema.safeParse({
        code: 'PERIOD_CLOSED',
        message: 'Shrawan 2082 is closed',
      }).success,
    ).toBe(false);
  });

  it('fiscal_period.closed is registered for finance', () => {
    const def = domainEvent('fiscal_period.closed');
    expect(def.owner).toBe('finance');
    expect(def.webhook).toBe(false);
    const payload = {
      periodId: randomUUID(),
      name: 'Shrawan 2082',
      endDate: '2025-08-16',
    };
    expect(def.payload.parse(payload)).toEqual(payload);
  });

  it('a close check may answer not applicable, and nothing else is added', () => {
    const notApp = {
      ok: true,
      blockers: 0,
      detail: 'Payroll is not used',
      notApplicable: true as const,
    };
    expect(CloseCheckResultSchema.parse(notApp)).toEqual(notApp);
    const regular = { ok: true, blockers: 0, detail: 'Done' };
    expect(CloseCheckResultSchema.parse(regular)).toEqual(regular);
    expect(CloseCheckResultSchema.safeParse({ ...regular, extra: 1 }).success).toBe(false);
  });
});
