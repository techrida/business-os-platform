// Unit tests of the billing rate resolution order (P7 C22, decision card B-05 option b): the person's project rate,
// the project's anyone rate, then the frozen rate card, each only in the order's currency; else why it cannot bill.
// Run: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/time-billing/rate-resolution.test.ts
import { describe, expect, it } from 'vitest';

import { lineAmount, resolveBillingRate, type ProjectRateInput } from './rate-resolution';

const PERSON = '11111111-1111-4111-8111-111111111111';

const rate = (over: Partial<ProjectRateInput>): ProjectRateInput => ({
  userId: PERSON,
  currency: 'NPR',
  hourlyRate: '3000',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  roleLabel: null,
  ...over,
});

const resolve = (
  projectRates: ProjectRateInput[],
  card: { rate: string | null; currency: 'NPR' | 'USD' | null } = { rate: null, currency: null },
  workDate = '2026-06-01',
) =>
  resolveBillingRate({
    orderCurrency: 'NPR',
    workDate,
    userId: PERSON,
    projectRates,
    frozenBillableRate: card.rate,
    frozenRateCurrency: card.currency,
  });

describe('resolveBillingRate', () => {
  it("R1 a person's project rate beats the rate card", () => {
    expect(resolve([rate({})], { rate: '2500', currency: 'NPR' })).toEqual({
      rate: '3000',
      source: 'project_rate',
      roleLabel: null,
    });
  });

  it('R2 an anyone rate applies when the person has none', () => {
    expect(resolve([rate({ userId: null, hourlyRate: '2800' })])).toEqual({
      rate: '2800',
      source: 'project_rate',
      roleLabel: null,
    });
  });

  it("R3 a person's rate beats the anyone rate", () => {
    expect(
      resolve([
        rate({ userId: null, hourlyRate: '2800' }),
        rate({ hourlyRate: '3000', roleLabel: 'Engineer' }),
      ]),
    ).toEqual({ rate: '3000', source: 'project_rate', roleLabel: 'Engineer' });
  });

  it('R4 a rate outside its dates is ignored', () => {
    expect(
      resolve(
        [rate({ effectiveTo: '2026-03-31' })],
        { rate: '2500', currency: 'NPR' },
        '2026-04-01',
      ),
    ).toEqual({ rate: '2500', source: 'rate_card', roleLabel: null });
  });

  it('R5 the end date is inclusive', () => {
    expect(resolve([rate({ effectiveTo: '2026-03-31' })], undefined, '2026-03-31')).toEqual({
      rate: '3000',
      source: 'project_rate',
      roleLabel: null,
    });
  });

  it("R6 the rate card is used in the order's currency", () => {
    expect(resolve([], { rate: '2500', currency: 'NPR' })).toEqual({
      rate: '2500',
      source: 'rate_card',
      roleLabel: null,
    });
  });

  it('R7 a rate card in another currency cannot bill', () => {
    expect(resolve([], { rate: '30', currency: 'USD' })).toEqual({ cannotBill: 'other_currency' });
  });

  it('R8 a project rate in another currency only cannot bill', () => {
    expect(resolve([rate({ currency: 'USD', hourlyRate: '30' })])).toEqual({
      cannotBill: 'other_currency',
    });
  });

  it('R9 nothing at all is no_rate', () => {
    expect(resolve([])).toEqual({ cannotBill: 'no_rate' });
    expect(resolve([], { rate: '0.000000', currency: 'NPR' })).toEqual({ cannotBill: 'no_rate' });
  });
});

describe('lineAmount', () => {
  it('R10 lineAmount rounds half up to the paisa', () => {
    expect(lineAmount('1.25', '1000.004')).toBe('1250.01');
    expect(lineAmount('4.00', '2500.000000')).toBe('10000.00');
  });
});
