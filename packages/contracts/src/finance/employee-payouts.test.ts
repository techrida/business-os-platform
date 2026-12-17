import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { RecordEmployeePayoutBodySchema } from './employee-payouts.js';

const valid = () => ({
  handoffIds: [randomUUID()],
  method: 'bank_transfer',
  fromBankAccountId: randomUUID(),
  paidOn: '2026-12-01',
});

describe('employee payout contracts', () => {
  it('C1 refuses repeated items, no item, more than 50 and a long reference', () => {
    const handoffId = randomUUID();
    expect(RecordEmployeePayoutBodySchema.safeParse(valid()).success).toBe(true);

    const repeated = RecordEmployeePayoutBodySchema.safeParse({
      ...valid(),
      handoffIds: [handoffId, handoffId],
    });
    expect(repeated.success).toBe(false);
    if (!repeated.success) expect(repeated.error.issues[0]?.path).toEqual(['handoffIds']);

    const empty = RecordEmployeePayoutBodySchema.safeParse({ ...valid(), handoffIds: [] });
    expect(empty.success).toBe(false);
    if (!empty.success) expect(empty.error.issues[0]?.path).toEqual(['handoffIds']);

    const tooMany = RecordEmployeePayoutBodySchema.safeParse({
      ...valid(),
      handoffIds: Array.from({ length: 51 }, () => randomUUID()),
    });
    expect(tooMany.success).toBe(false);
    if (!tooMany.success) expect(tooMany.error.issues[0]?.path).toEqual(['handoffIds']);

    const longReference = RecordEmployeePayoutBodySchema.safeParse({
      ...valid(),
      bankReference: 'R'.repeat(81),
    });
    expect(longReference.success).toBe(false);
    if (!longReference.success)
      expect(longReference.error.issues[0]?.path).toEqual(['bankReference']);
  });
});
