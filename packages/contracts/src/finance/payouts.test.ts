// Shapes of the payout contracts (P7 unit F11): the strict record body, its limits, the paid moves of a payment
// request and the payout.confirmed domain event.
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { FINANCE_DOMAIN_EVENTS } from '../events/finance.js';
import { canTransitionPaymentRequest } from '../payables.js';
import { RecordPayoutBodySchema } from './payouts.js';

const minimal = () => ({
  paymentRequestId: randomUUID(),
  method: 'bank_transfer',
  paidOn: '2026-12-01',
  lines: [
    { sourceKind: 'payment_request_line', paymentRequestLineId: randomUUID(), amount: '400.00' },
  ],
});

describe('payout contracts', () => {
  it('C1 RecordPayoutBodySchema accepts a minimal body and refuses unknown keys', () => {
    expect(RecordPayoutBodySchema.safeParse(minimal()).success).toBe(true);
    expect(RecordPayoutBodySchema.safeParse({ ...minimal(), amount: '1' }).success).toBe(false);
  });

  it('C2 lines need at least one entry and at most five proofs', () => {
    expect(RecordPayoutBodySchema.safeParse({ ...minimal(), lines: [] }).success).toBe(false);
    const proofs = Array.from({ length: 6 }, () => randomUUID());
    expect(
      RecordPayoutBodySchema.safeParse({ ...minimal(), proofDocumentIds: proofs }).success,
    ).toBe(false);
    expect(
      RecordPayoutBodySchema.safeParse({ ...minimal(), proofDocumentIds: proofs.slice(0, 5) })
        .success,
    ).toBe(true);
    const zero = minimal();
    zero.lines[0] = { ...zero.lines[0]!, amount: '0.00' };
    expect(RecordPayoutBodySchema.safeParse(zero).success).toBe(false);
  });

  it('C3 payment request transitions include the paid moves', () => {
    expect(canTransitionPaymentRequest('approved', 'partially_paid')).toBe(true);
    expect(canTransitionPaymentRequest('partially_paid', 'paid')).toBe(true);
    expect(canTransitionPaymentRequest('paid', 'approved')).toBe(true);
    expect(canTransitionPaymentRequest('rejected', 'paid')).toBe(false);
  });

  it('C4 payout.confirmed is registered with its payload', () => {
    const entry = FINANCE_DOMAIN_EVENTS.find((e) => e.type === 'payout.confirmed');
    expect(entry).toMatchObject({
      version: 1,
      owner: 'finance',
      entityType: 'payouts',
      webhook: false,
    });
    const sample = {
      payoutId: randomUUID(),
      payeeKind: 'vendor',
      number: 'PV-2083/84-00001',
      paidOn: '2026-12-01',
    };
    expect(entry?.payload.safeParse(sample).success).toBe(true);
    expect(entry?.payload.safeParse({ ...sample, payeeKind: 'employee' }).success).toBe(false);
  });
});
