// T&M billing contracts (P7 C22): the rate bodies, the template's refusal of a `time` line, and the quotation's
// billing mode (`recurring` needs its recurrence box; an absent mode stays absent on a partial update).
// Run with: pnpm --filter @bos/contracts exec vitest run src/billing-time.test.ts
import { describe, expect, it } from 'vitest';

import {
  AddBillingRateBodySchema,
  DraftInvoiceFromTimeBodySchema,
  EndBillingRateBodySchema,
  InvoiceTimeAnnexRowSchema,
} from './billing-time.js';
import { QuotationVersionContentSchema, UpdateQuotationDraftBodySchema } from './quotations.js';
import { SCHEDULE_TRIGGERS, ScheduleLineInputSchema } from './sales.js';

const USER = '0b8f6a52-1f1c-4d55-9b0f-3f6f1c2a7d10';

const addBody = {
  userId: USER,
  roleLabel: 'Engineer',
  currency: 'NPR',
  hourlyRate: '2500',
  effectiveFrom: '2026-11-01',
};

describe('billing-time contracts', () => {
  it('K1 AddBillingRateBodySchema refuses a zero rate and a seventh decimal', () => {
    expect(AddBillingRateBodySchema.safeParse({ ...addBody, hourlyRate: '0' }).success).toBe(false);
    expect(
      AddBillingRateBodySchema.safeParse({ ...addBody, hourlyRate: '1.1234567' }).success,
    ).toBe(false);
    expect(AddBillingRateBodySchema.safeParse({ ...addBody, hourlyRate: '2500.125' }).success).toBe(
      true,
    );
    expect(AddBillingRateBodySchema.safeParse({ ...addBody, userId: null }).success).toBe(true);
  });

  it('K2 EndBillingRateBodySchema needs a reason', () => {
    const end = { effectiveTo: '2026-11-30', endReason: 'New contract', expectedVersion: 1 };
    expect(EndBillingRateBodySchema.safeParse(end).success).toBe(true);
    expect(EndBillingRateBodySchema.safeParse({ ...end, endReason: '  ' }).success).toBe(false);
    const { expectedVersion: _dropped, ...noVersion } = end;
    expect(EndBillingRateBodySchema.safeParse(noVersion).success).toBe(false);
  });

  it('K3 SCHEDULE_TRIGGERS has time but a schedule template refuses it', () => {
    expect(SCHEDULE_TRIGGERS).toContain('time');
    expect(
      ScheduleLineInputSchema.safeParse({ label: 'X', percent: '100', trigger: 'time' }).success,
    ).toBe(false);
    expect(
      ScheduleLineInputSchema.safeParse({ label: 'X', percent: '100', trigger: 'manual' }).success,
    ).toBe(true);
  });

  it('K4 a recurring quotation needs its recurrence and an absent mode stays absent', () => {
    const content = {
      currency: 'NPR',
      issueDate: '2026-11-08',
      validUntil: '2026-11-23',
      lines: [
        {
          description: 'Panel',
          uom: 'pcs',
          quantity: '2',
          unitPrice: '100.00',
          taxCodeId: '5f0c3c1e-8a2b-4c6d-9e1f-2a3b4c5d6e7f',
        },
      ],
    };
    const recurring = QuotationVersionContentSchema.safeParse({
      ...content,
      billingMode: 'recurring',
    });
    expect(recurring.success).toBe(false);
    expect(recurring.error?.issues.map((i) => i.path.join('.'))).toContain('recurrence');
    expect(
      QuotationVersionContentSchema.safeParse({
        ...content,
        billingMode: 'recurring',
        recurrence: {
          frequency: 'monthly',
          calendar: 'ad',
          billTiming: 'advance',
          periodAmount: '100.00',
          termPeriods: 12,
          firstPeriodStart: '2026-12-01',
        },
      }).success,
    ).toBe(true);
    expect(
      QuotationVersionContentSchema.safeParse({ ...content, billingMode: 'time_material' }).success,
    ).toBe(true);
    expect(UpdateQuotationDraftBodySchema.parse({ expectedVersion: 1 })).not.toHaveProperty(
      'billingMode',
    );
  });

  it('K5 a time and materials quotation keeps no payment milestones', () => {
    const content = {
      currency: 'NPR',
      issueDate: '2026-11-08',
      validUntil: '2026-11-23',
      lines: [
        {
          description: 'Panel',
          uom: 'pcs',
          quantity: '2',
          unitPrice: '100.00',
          taxCodeId: '5f0c3c1e-8a2b-4c6d-9e1f-2a3b4c5d6e7f',
        },
      ],
    };
    const milestones = [{ label: 'Advance', percent: '100' }];
    const tm = QuotationVersionContentSchema.safeParse({
      ...content,
      billingMode: 'time_material',
      paymentSchedule: milestones,
    });
    expect(tm.success).toBe(false);
    expect(tm.error?.issues.map((i) => i.path.join('.'))).toContain('paymentSchedule');
    expect(
      QuotationVersionContentSchema.safeParse({
        ...content,
        billingMode: 'time_material',
        paymentSchedule: [],
      }).success,
    ).toBe(true);
    expect(
      QuotationVersionContentSchema.safeParse({ ...content, paymentSchedule: milestones }).success,
    ).toBe(true);
  });

  it('C23 K1 the draft body caps exclusions at 500 and defaults them', () => {
    const base = { salesOrderId: USER, periodEnd: '2026-11-30' };
    const ids = (n: number) =>
      Array.from({ length: n }, (_, i) => `0b8f6a52-1f1c-4d55-9b0f-${String(i).padStart(12, '0')}`);
    expect(
      DraftInvoiceFromTimeBodySchema.safeParse({ ...base, excludedEntryIds: ids(501) }).success,
    ).toBe(false);
    expect(
      DraftInvoiceFromTimeBodySchema.safeParse({ ...base, excludedEntryIds: ids(500) }).success,
    ).toBe(true);
    expect(DraftInvoiceFromTimeBodySchema.parse(base).excludedEntryIds).toEqual([]);
  });

  it('C23 K2 an annex row has no cost field', () => {
    expect(InvoiceTimeAnnexRowSchema.keyof().options).toEqual([
      'workDate',
      'personName',
      'hours',
      'description',
    ]);
  });
});
