// Shapes of the payment batch contracts (P7 unit F14).
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { ConfirmPayoutBatchBodySchema, CreatePayoutBatchBodySchema } from './payout-batches.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';

describe('payment batch contracts', () => {
  it('C1 create takes 1 to 500 payout ids and nothing else', () => {
    expect(
      CreatePayoutBatchBodySchema.safeParse({ fromBankAccountId: UUID_1, payoutIds: [] }).success,
    ).toBe(false);
    expect(
      CreatePayoutBatchBodySchema.safeParse({
        fromBankAccountId: UUID_1,
        payoutIds: Array.from({ length: 501 }, () => randomUUID()),
      }).success,
    ).toBe(false);
    expect(
      CreatePayoutBatchBodySchema.safeParse({
        fromBankAccountId: UUID_1,
        payoutIds: [UUID_2],
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      CreatePayoutBatchBodySchema.safeParse({ fromBankAccountId: UUID_1, payoutIds: [UUID_2] })
        .success,
    ).toBe(true);
    expect(
      CreatePayoutBatchBodySchema.safeParse({
        fromBankAccountId: UUID_1,
        payoutIds: Array.from({ length: 500 }, () => randomUUID()),
      }).success,
    ).toBe(true);
  });

  it('C2 a failed result needs a reason', () => {
    const parsed = ConfirmPayoutBatchBodySchema.safeParse({
      expectedVersion: 1,
      results: [{ payoutId: UUID_1, outcome: 'failed' }],
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.path).toEqual(['results', 0, 'failureReason']);
    }
  });
});
