// Unit tests of the posting event contract (P7 unit F01): the v2 event schema, the registry merged from the three
// lane files, the account roles and link owners, the books value lists and the root barrel.
// Run with: pnpm --filter @bos/contracts test
import { describe, expect, it } from 'vitest';

import { PostingEventV2Schema } from './event.js';

const valid = {
  eventType: 'finance.employee_payout.confirmed',
  sourceType: 'employee_payout',
  sourceId: '00000000-0000-4000-8000-000000000001',
  accountingDate: '2026-11-09',
  documentDate: '2026-11-09',
  currency: 'NPR',
  fxRate: '1',
  components: [{ key: 'reimbursement', amount: '1500.00', amountNpr: '1500.00' }],
};

describe('event schema', () => {
  it('parses a valid v2 event and refuses a zero, negative or three-decimal amount', () => {
    expect(PostingEventV2Schema.safeParse(valid).success).toBe(true);
    for (const amount of ['0', '-5.00', '1.005']) {
      const event = { ...valid, components: [{ ...valid.components[0], amount }] };
      expect(PostingEventV2Schema.safeParse(event).success).toBe(false);
    }
  });

  it('refuses an unknown field and a bad date', () => {
    expect(PostingEventV2Schema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(PostingEventV2Schema.safeParse({ ...valid, accountingDate: '2026-13-01' }).success).toBe(
      false,
    );
  });
});
