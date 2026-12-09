// C09 (US-126): the approval facts against the quotation route, through the real router (placeSteps) and the real
// pricing (priceQuotation). The test spec is the 0861 route plus a margin floor of 15% and a discount-amount limit
// of NPR 5,000, written the way a Founder would add them (a margin test behind `marginKnown eq true`).
import { WorkflowSpecSchema, type QuotationPreviewBody } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { placeSteps } from '../../approvals/router';
import { priceQuotation, type FxSnapshot } from '../pricing/pricing';
import type { TaxCodeRow } from '../pricing/tax-codes.resolver';
import { approvalFactsOf, toPricingInput } from './preview-result';

const VAT_ID = '6f1c2a52-9a7e-4c41-8f6e-2b1a1d0c9e11';
const EXEMPT_ID = '7a1c2a52-9a7e-4c41-8f6e-2b1a1d0c9e12';
const always = { creditable: true, effectiveFrom: '2000-01-01', effectiveTo: null };
const PERIODS: TaxCodeRow[] = [
  { ...always, id: VAT_ID, code: 'VAT13', name: 'VAT 13%', kind: 'vat', rateBp: 1300 },
  { ...always, id: EXEMPT_ID, code: 'EXEMPT', name: 'Exempt', kind: 'exempt', rateBp: 0 },
];
const NPR_FX: FxSnapshot = { rate: '1', source: null, date: null };

const body = (extra: Partial<QuotationPreviewBody> = {}): QuotationPreviewBody => ({
  currency: 'NPR',
  lines: [
    { description: 'Design', uom: 'job', quantity: '3', unitPrice: '33333.33', taxCodeId: VAT_ID },
    {
      description: 'Hosting',
      uom: 'year',
      quantity: '1',
      unitPrice: '12000.00',
      unitCost: '9000.00',
      taxCodeId: EXEMPT_ID,
    },
  ],
  ...extra,
});

const price = (b: QuotationPreviewBody, fx: FxSnapshot = NPR_FX) =>
  priceQuotation(toPricingInput(b, '2026-11-09'), PERIODS, fx);

/** The v_new spec of migration 0861, word for word. */
const V_NEW = {
  documentType: 'quotation_version',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'Base route: accountant checks the quotation',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Base route: finance approves' },
  ],
  rules: [
    {
      id: 'management',
      when: {
        any: [
          { field: 'amountNpr', op: 'gt', value: '100000' },
          { field: 'discountApprovalRequired', op: 'eq', value: true },
          { field: 'nonStandardTerms', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason:
          'Management approval: above 1,00,000 NPR, a discount above 12% ({effectiveDiscountPct}%) or non-standard terms',
      },
      position: 'end',
      reason: 'Amount over NPR 1,00,000, discount above 12% or terms are non-standard',
    },
    {
      id: 'over-10-lakh',
      when: { field: 'amountNpr', op: 'gt', value: '1000000' },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the NPR amount exceeds 10,00,000',
      },
      position: 'end',
      reason: 'Amount over NPR 10,00,000',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

const vNewSpec = WorkflowSpecSchema.parse(V_NEW);
const testSpec = WorkflowSpecSchema.parse({
  ...V_NEW,
  rules: V_NEW.rules.map((rule) =>
    rule.id === 'management' && 'any' in rule.when
      ? {
          ...rule,
          when: {
            any: [
              ...rule.when.any,
              {
                all: [
                  { field: 'marginKnown', op: 'eq', value: true },
                  { field: 'marginPct', op: 'lt', value: '15' },
                ],
              },
              { field: 'discountAmountNpr', op: 'gt', value: '5000' },
            ],
          },
        }
      : rule,
  ),
});

const NO_TERMS = { nonStandardTerms: false, termsDeviation: null };

/** One exempt line, so the total stays at or under NPR 1,00,000 and only the rule under test can fire. */
const oneLine = (unitPrice: string, extra: Partial<QuotationPreviewBody['lines'][number]> = {}) =>
  body({
    lines: [
      { description: 'Work', uom: 'job', quantity: '1', unitPrice, taxCodeId: EXEMPT_ID, ...extra },
    ],
  });

const stepIds = (b: QuotationPreviewBody, spec = testSpec) =>
  placeSteps(spec, approvalFactsOf(price(b).facts, NO_TERMS)).map((s) => s.spec.id);

describe('approval facts against the quotation route', () => {
  it('R1 facts carry discount amount, margin and terms', () => {
    // Every line costed, so the margin is known.
    const b = body();
    const priced = price({ ...b, lines: b.lines.map((l) => ({ unitCost: '20000.00', ...l })) });
    const facts = approvalFactsOf(priced.facts, NO_TERMS);
    expect(facts.discountAmountNpr).toBe(priced.facts.nprDiscountAmount);
    expect(typeof facts.marginPct).toBe('string');
    expect(facts.marginKnown).toBe(true);
    expect(facts.nonStandardTerms).toBe(false);
  });

  it('R2 margin equal to the floor does not fire; below fires', () => {
    expect(price(oneLine('100000.00', { unitCost: '85000.00' })).facts.marginPct).toBe('15.0000');
    expect(stepIds(oneLine('100000.00', { unitCost: '85000.00' }))).not.toContain('management');
    // 14.99999% is stored and shown as 15.0000, so it does not fire a 15% floor (R-79).
    expect(price(oneLine('100000.00', { unitCost: '85000.01' })).facts.marginPct).toBe('15.0000');
    expect(stepIds(oneLine('100000.00', { unitCost: '85000.01' }))).not.toContain('management');
    expect(stepIds(oneLine('100000.00', { unitCost: '85000.10' }))).toContain('management');
  });

  it('R3 one paisa over the discount amount fires', () => {
    const discounted = (value: string) =>
      body({ ...oneLine('100000.00'), discount: { mode: 'amount', value } });
    expect(stepIds(discounted('5000.00'))).not.toContain('management');
    expect(stepIds(discounted('5000.01'))).toContain('management');
  });

  it('R4 the migrated route has no margin or amount rule', () => {
    // NPR 99,000 less 9,000 (9.09%, under 12%) is 90,000 (under 1,00,000), at a 1% margin.
    const b = body({
      ...oneLine('99000.00', { unitCost: '89100.00' }),
      discount: { mode: 'amount', value: '9000.00' },
    });
    expect(price(b).facts.marginPct).toBe('1.0000');
    expect(stepIds(b, vNewSpec)).toEqual(['accountant', 'finance']);
  });

  it('R5 unknown margin does not fire and does not throw', () => {
    const b = oneLine('100000.00');
    expect(approvalFactsOf(price(b).facts, NO_TERMS).marginKnown).toBe(false);
    expect(() => stepIds(b)).not.toThrow();
    expect(stepIds(b)).not.toContain('management');
  });

  it('R6 no reason shows the margin', () => {
    const facts = approvalFactsOf(
      price(oneLine('100000.00', { unitCost: '85000.10' })).facts,
      NO_TERMS,
    );
    expect(facts.marginPct).toBe('14.9999');
    for (const step of placeSteps(testSpec, facts)) expect(step.reason).not.toContain('14.999');
  });
});
