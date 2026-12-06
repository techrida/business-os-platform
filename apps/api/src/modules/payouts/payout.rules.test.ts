// The pure money rules of payouts (P7 unit F11, spec section 8 "Money rules"): line checks, what is left on a
// request line, the statuses a payment moves a request and a bill to, and the proof reuse rule (R-15).
import { randomUUID } from 'node:crypto';

import type { PayoutLineInput } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { reversalSourceId } from '../payments/payments.service';
import {
  bankReferenceKey,
  billStatusAfter,
  checkPayoutLines,
  leftOnRequestLine,
  payoutReversalSourceId,
  payoutTotal,
  proofLinkVerdict,
  requestOutstanding,
  requestStatusAfter,
  type RequestLineLeft,
} from './payout.rules';
import { PayoutError } from './payouts.service';

const requestLine = (over: Partial<RequestLineLeft> = {}): RequestLineLeft => ({
  id: randomUUID(),
  lineNo: 1,
  openItemId: randomUUID(),
  amount: '1000.00',
  taken: '0.00',
  ...over,
});

const line = (paymentRequestLineId: string, amount: string): PayoutLineInput => ({
  sourceKind: 'payment_request_line',
  paymentRequestLineId,
  amount,
});

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof PayoutError) return error.code;
    throw error;
  }
  return undefined;
}

describe('payout money rules', () => {
  const own = requestLine();
  const openItemLine: PayoutLineInput = {
    sourceKind: 'open_item',
    openItemId: own.openItemId,
    amount: '1.00',
  };
  it.each([
    ['an open_item line', [openItemLine]],
    ['a line of another request', [line(randomUUID(), '1.00')]],
    ['the same request line twice', [line(own.id, '1.00'), line(own.id, '2.00')]],
  ])('R1 checkPayoutLines refuses %s', (_name, lines) => {
    expect(codeOf(() => checkPayoutLines(lines, [own]))).toBe('PAYOUT_LINES_INVALID');
  });

  it('R1 checkPayoutLines takes the open item from the request line and rounds to 2 decimals', () => {
    const other = randomUUID();
    expect(checkPayoutLines([{ ...line(own.id, '400'), openItemId: other }], [own])).toEqual([
      { lineNo: 1, paymentRequestLineId: own.id, openItemId: own.openItemId, amount: '400.00' },
    ]);
    expect(payoutTotal([{ amount: '400.10' }, { amount: '0.25' }])).toBe('400.35');
  });

  it('R2 a line may take at most what is left on its request line', () => {
    const taken = requestLine({ amount: '1000.00', taken: '600.00' });
    expect(leftOnRequestLine(taken)).toBe('400.00');
    expect(checkPayoutLines([line(taken.id, '400.00')], [taken])[0]?.amount).toBe('400.00');
    let thrown: unknown;
    try {
      checkPayoutLines([line(taken.id, '400.01')], [taken]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(PayoutError);
    expect((thrown as PayoutError).code).toBe('PAYOUT_EXCEEDS_REQUEST');
    expect((thrown as PayoutError).details).toEqual({
      paymentRequestLineId: taken.id,
      left: '400.00',
    });
    expect(leftOnRequestLine({ amount: '100.00', taken: '150.00' })).toBe('0.00');
  });

  it('R3 requestStatusAfter', () => {
    const at = (confirmedPaid: string, closedShortAmount: string | null) =>
      requestStatusAfter({ totalAmount: '1000.00', confirmedPaid, closedShortAmount });
    expect(at('0', null)).toBe('approved');
    expect(at('400.00', null)).toBe('partially_paid');
    expect(at('1000.00', null)).toBe('paid');
    expect(at('400.00', '600.00')).toBe('paid');
  });

  it('R4 billStatusAfter', () => {
    expect(billStatusAfter({ payableTotal: '1000.00', open: '0.00' })).toBe('paid');
    expect(billStatusAfter({ payableTotal: '1000.00', open: '600.00' })).toBe('partially_paid');
    expect(billStatusAfter({ payableTotal: '1000.00', open: '1000.00' })).toBe('approved');
  });

  it('R5 bankReferenceKey folds case and spaces', () => {
    expect(bankReferenceKey(' ab  12 ')).toBe(bankReferenceKey('AB 12'));
  });

  it('R6 requestOutstanding and payoutReversalSourceId', () => {
    expect(
      requestOutstanding({
        totalAmount: '1000.00',
        confirmedPaid: '400.00',
        closedShortAmount: null,
      }),
    ).toBe('600.00');
    expect(
      requestOutstanding({
        totalAmount: '1000.00',
        confirmedPaid: '400.00',
        closedShortAmount: '600.00',
      }),
    ).toBe('0.00');
    const id = randomUUID();
    expect(payoutReversalSourceId(id)).toBe(payoutReversalSourceId(id.toUpperCase()));
    expect(payoutReversalSourceId(id)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(payoutReversalSourceId(id)).not.toBe(reversalSourceId(id));
  });

  it('R7 a proof is single-use unless its owner shares it across the payouts of one owner', () => {
    const RUN_A = randomUUID();
    const RUN_B = randomUUID();
    const REQ = randomUUID();
    const shared = { ownerType: 'salary_payout', ownerId: RUN_A, sharedAcrossPayouts: true };
    const runA = { ownerType: 'salary_payout', ownerId: RUN_A };
    const runB = { ownerType: 'salary_payout', ownerId: RUN_B };
    const verdict = (
      expected: { ownerType: string; ownerId: string; sharedAcrossPayouts?: boolean },
      document: { ownerType: string; ownerId: string },
      alreadyLinkedHere: boolean,
      otherLinkedOwners: { ownerType: string; ownerId: string }[],
    ) => proofLinkVerdict({ expected, document, alreadyLinkedHere, otherLinkedOwners });

    expect(verdict(shared, runA, false, [])).toBe('link');
    expect(verdict(shared, runA, false, [runA])).toBe('link');
    expect(verdict(shared, runA, true, [runA])).toBe('already_linked');
    expect(verdict(shared, runB, false, [])).toBe('refuse');
    expect(verdict(shared, runA, false, [runB])).toBe('refuse');

    const ordinary = { ownerType: 'payout', ownerId: REQ };
    expect(verdict(ordinary, ordinary, false, [])).toBe('link');
    expect(verdict(ordinary, ordinary, false, [ordinary])).toBe('refuse');
    expect(verdict(ordinary, ordinary, true, [])).toBe('refuse');
  });
});
