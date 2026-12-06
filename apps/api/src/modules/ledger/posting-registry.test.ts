// Unit tests of the pure posting event checks (P7 unit F01): registry, components, reversal shape and FX.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/ledger/posting-registry.test.ts
import { randomUUID } from 'node:crypto';

import type { PostingEventV2 } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { LedgerError } from './ledger.service';
import { assertPostingFx, assertRegisteredPosting } from './posting-registry';

/** A valid v2 event of Finance's employee payout type; override any field. */
function v2(over: Partial<PostingEventV2> = {}): PostingEventV2 {
  return {
    eventType: 'finance.employee_payout.confirmed',
    sourceType: 'employee_payout',
    sourceId: randomUUID(),
    accountingDate: '2026-11-09',
    documentDate: '2026-11-09',
    currency: 'NPR',
    fxRate: '1',
    components: [{ key: 'reimbursement', amount: '1500.00', amountNpr: '1500.00' }],
    ...over,
  };
}

/** The LedgerError `fn` throws; fails the test when it throws nothing or something else. */
function ledgerErrorOf(fn: () => void): LedgerError {
  try {
    fn();
  } catch (error) {
    if (error instanceof LedgerError) return error;
    throw error;
  }
  throw new Error('expected a LedgerError, nothing was thrown');
}

const component = { key: 'reimbursement', amount: '1500.00', amountNpr: '1500.00' };

describe('assertRegisteredPosting and assertPostingFx', () => {
  it('accepts a registered event with declared components', () => {
    expect(() => assertRegisteredPosting(v2())).not.toThrow();
  });

  it('refuses an unregistered type, an undeclared source type and an as-built name', () => {
    for (const event of [
      v2({ eventType: 'nothing.here' }),
      v2({ sourceType: 'payment' }),
      v2({ eventType: 'invoice_issued', sourceType: 'tax_invoice' }),
    ]) {
      expect(ledgerErrorOf(() => assertRegisteredPosting(event)).code).toBe(
        'posting_event_unknown',
      );
    }
  });

  it('refuses no components without reverses, and components with reverses', () => {
    expect(ledgerErrorOf(() => assertRegisteredPosting(v2({ components: [] }))).code).toBe(
      'posting_components_invalid',
    );
    const reversal = v2({
      eventType: 'finance.employee_payout.reversed',
      components: [component],
      reverses: {
        sourceType: 'employee_payout',
        sourceId: randomUUID(),
        eventType: 'finance.employee_payout.confirmed',
      },
    });
    expect(ledgerErrorOf(() => assertRegisteredPosting(reversal)).code).toBe(
      'posting_components_invalid',
    );
    expect(() => assertRegisteredPosting({ ...reversal, components: [] })).not.toThrow();
  });

  it('refuses an undeclared key and a missing required key', () => {
    expect(
      ledgerErrorOf(() =>
        assertRegisteredPosting(v2({ components: [{ ...component, key: 'bonus' }] })),
      ).code,
    ).toBe('posting_components_invalid');
    const claim = v2({
      eventType: 'people.expense_claim.approved',
      sourceType: 'expense_claim',
      components: [{ ...component, key: 'advance_applied' }],
    });
    expect(ledgerErrorOf(() => assertRegisteredPosting(claim)).code).toBe(
      'posting_components_invalid',
    );
    expect(() => assertRegisteredPosting(v2({ components: [component, component] }))).not.toThrow();
  });

  it('checks the NPR rate and the foreign-currency source', () => {
    expect(() => assertPostingFx(v2({ fxRate: '1.000000' }))).not.toThrow();
    expect(ledgerErrorOf(() => assertPostingFx(v2({ fxRate: '2' }))).code).toBe(
      'posting_fx_invalid',
    );
    expect(
      ledgerErrorOf(() => assertPostingFx(v2({ currency: 'USD', fxRate: '133.5' }))).code,
    ).toBe('posting_fx_invalid');
    expect(() =>
      assertPostingFx(
        v2({ currency: 'USD', fxRate: '133.5', fxSource: 'NRB', fxDate: '2026-11-09' }),
      ),
    ).not.toThrow();
    // R-70 B: a foreign-currency rate must be above zero, even with its source and date.
    expect(
      ledgerErrorOf(() =>
        assertPostingFx(
          v2({ currency: 'USD', fxRate: '0', fxSource: 'NRB', fxDate: '2026-11-09' }),
        ),
      ).code,
    ).toBe('posting_fx_invalid');
  });

  it('reports the event type in details', () => {
    const error = ledgerErrorOf(() => assertRegisteredPosting(v2({ eventType: 'nothing.here' })));
    expect(error.getResponse()).toMatchObject({ details: { eventType: 'nothing.here' } });
  });
});
