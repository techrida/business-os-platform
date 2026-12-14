import { PO_STATUSES } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  ADVANCE_COUNTING_STATUSES,
  ADVANCE_PO_STATUSES,
  advanceLeft,
  advanceLimit,
  advanceRequestAmountNpr,
  checkAdvancePayoutLines,
  checkAdvanceRequest,
  isAdvancePayout,
} from './advance.rules';

const order = (overrides: Partial<Parameters<typeof checkAdvanceRequest>[0]['order']> = {}) => ({
  id: '30000000-0000-4000-8000-000000000001',
  status: 'issued',
  currency: 'NPR',
  approvedTotal: '100000.00',
  advancePercent: '20.0000',
  ...overrides,
});

function responseOf(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    if (
      error instanceof Error &&
      'getResponse' in error &&
      typeof error.getResponse === 'function'
    ) {
      return error.getResponse();
    }
    throw error;
  }
  throw new Error('Expected the advance rule to refuse the input');
}

describe('vendor advance rules', () => {
  it('R1 the limit is the order total times its advance share', () => {
    expect(advanceLimit({ approvedTotal: '100000.00', advancePercent: '20.0000' })).toBe(
      '20000.00',
    );
    expect(advanceLimit({ approvedTotal: '333.33', advancePercent: '33.3333' })).toBe('111.11');
    expect(advanceLimit({ approvedTotal: '100000.00', advancePercent: '0.0000' })).toBe('0.00');
  });

  it('R2 an advance above what is left is refused', () => {
    const input = {
      order: order(),
      currency: 'NPR',
      amount: '5000.01',
      used: '15000.00',
    };
    expect(responseOf(() => checkAdvanceRequest(input))).toMatchObject({
      code: 'ADVANCE_EXCEEDS_ORDER_PERCENT',
      details: {
        purchaseOrderId: input.order.id,
        advanceLimit: '20000.00',
        advanceUsed: '15000.00',
      },
    });
    expect(() => checkAdvanceRequest({ ...input, amount: '5000.00' })).not.toThrow();
    expect(advanceLeft({ limit: '20000.00', used: '15000.00' })).toBe('5000.00');
    expect(advanceLeft({ limit: '20000.00', used: '25000.00' })).toBe('0.00');
  });

  it('R3 a draft, closed or cancelled order cannot take an advance', () => {
    for (const status of PO_STATUSES.filter(
      (candidate) => !(ADVANCE_PO_STATUSES as readonly string[]).includes(candidate),
    )) {
      expect(
        responseOf(() =>
          checkAdvanceRequest({
            order: order({ status }),
            currency: 'NPR',
            amount: '1.00',
            used: '0.00',
          }),
        ),
      ).toMatchObject({ code: 'ADVANCE_ORDER_REQUIRED' });
    }
    expect(ADVANCE_COUNTING_STATUSES).toEqual([
      'pending_approval',
      'approved',
      'partially_paid',
      'paid',
    ]);
  });

  it("R4 the advance must be in the order's currency", () => {
    expect(
      responseOf(() =>
        checkAdvanceRequest({
          order: order({ currency: 'USD' }),
          currency: 'NPR',
          amount: '1.00',
          used: '0.00',
        }),
      ),
    ).toMatchObject({ code: 'CURRENCY_MISMATCH' });
  });

  it('R5 an advance payout has exactly one advance line within what is left', () => {
    const advance = [{ sourceKind: 'advance', amount: '10.00' }];
    expect(checkAdvancePayoutLines([...advance, ...advance], '20.00')).toEqual({
      ok: false,
      code: 'PAYOUT_LINES_INVALID',
    });
    expect(
      checkAdvancePayoutLines([{ sourceKind: 'payment_request_line', amount: '10.00' }], '20.00'),
    ).toEqual({ ok: false, code: 'PAYOUT_LINES_INVALID' });
    expect(
      checkAdvancePayoutLines(
        [
          {
            sourceKind: 'advance',
            openItemId: '30000000-0000-4000-8000-000000000002',
            amount: '10.00',
          },
        ],
        '20.00',
      ),
    ).toEqual({ ok: false, code: 'PAYOUT_LINES_INVALID' });
    expect(checkAdvancePayoutLines([{ sourceKind: 'advance', amount: '10.01' }], '10.00')).toEqual({
      ok: false,
      code: 'PAYOUT_EXCEEDS_REQUEST',
    });
    expect(checkAdvancePayoutLines(advance, '10.00')).toEqual({ ok: true, amount: '10.00' });
  });

  it('R6 the NPR amount uses the order rate and only advance lines make an advance payout', () => {
    expect(advanceRequestAmountNpr('100.00', '1.6')).toBe('160.00');
    expect(isAdvancePayout([{ sourceKind: 'advance' }, { sourceKind: 'advance' }])).toBe(true);
    expect(isAdvancePayout([{ sourceKind: 'advance' }, { sourceKind: 'open_item' }])).toBe(false);
    expect(isAdvancePayout([])).toBe(false);
  });
});
