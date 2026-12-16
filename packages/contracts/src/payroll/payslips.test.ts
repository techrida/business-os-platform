// Payslip publication contracts (P7 unit F31, T1): publish/unpublish bodies, "My payslips", the widened statuses and
// the payslip.published domain event. Run: pnpm --filter @bos/contracts exec vitest run src/payroll/payslips.test.ts
import { describe, expect, it } from 'vitest';

import { FINANCE_DOMAIN_EVENTS } from '../events/finance.js';
import {
  MyPayslipDtoSchema,
  PublishPayslipsBodySchema,
  UnpublishPayslipsBodySchema,
} from './payslips.js';
import { PAYSLIP_STATUSES } from './runs.js';

const ID = '11111111-1111-4111-8111-111111111111';
const PERIOD = '22222222-2222-4222-8222-222222222222';

describe('payslip publication contracts (F31)', () => {
  it('T1 payslip bodies, my payslip and the published event', () => {
    expect(PublishPayslipsBodySchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(PublishPayslipsBodySchema.safeParse({ expectedVersion: 1, notify: true }).success).toBe(
      true,
    );
    expect(
      PublishPayslipsBodySchema.safeParse({ expectedVersion: 1, notify: true, extra: 1 }).success,
    ).toBe(false);

    expect(UnpublishPayslipsBodySchema.safeParse({ expectedVersion: 1, reason: '' }).success).toBe(
      false,
    );
    expect(
      UnpublishPayslipsBodySchema.safeParse({ expectedVersion: 1, reason: 'x'.repeat(501) })
        .success,
    ).toBe(false);
    expect(
      UnpublishPayslipsBodySchema.safeParse({ expectedVersion: 1, reason: 'Wrong', payslipIds: [] })
        .success,
    ).toBe(false);
    expect(
      UnpublishPayslipsBodySchema.safeParse({
        expectedVersion: 1,
        reason: 'Wrong',
        payslipIds: [ID],
      }).success,
    ).toBe(true);

    const sample = {
      id: ID,
      periodName: 'Shrawan 2082',
      periodEnd: '2026-08-16',
      gross: '50000.00',
      deductions: '5000.00',
      net: '45000.00',
      publishedAt: '2026-12-16T06:00:00.000Z',
      documentReady: true,
      paid: false,
    };
    expect(MyPayslipDtoSchema.parse(sample)).toEqual(sample);
    expect(MyPayslipDtoSchema.safeParse({ ...sample, extra: true }).success).toBe(false);

    expect(PAYSLIP_STATUSES).toEqual(['draft', 'final', 'published', 'unpublished']);

    const entry = FINANCE_DOMAIN_EVENTS.find((event) => event.type === 'payslip.published');
    expect(entry).toBeDefined();
    const payload = entry!.payload;
    expect(payload.parse({ payslipId: ID, periodName: 'Shrawan 2082' })).toEqual({
      payslipId: ID,
      periodName: 'Shrawan 2082',
    });
    expect(
      payload.safeParse({ payslipId: ID, periodName: 'Shrawan 2082', net: '45000.00' }).success,
    ).toBe(false);
  });
});
