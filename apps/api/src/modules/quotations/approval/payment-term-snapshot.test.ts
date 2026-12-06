// Unit tests of the payment term a quotation document shows (C18): the snapshot frozen at submit wins over the live
// term, which is the fallback for versions submitted before 0871.
// Run: pnpm --filter @bos/api exec vitest run src/modules/quotations/approval/payment-term-snapshot.test.ts
import { describe, expect, it } from 'vitest';

import { termNameFor } from './payment-term-snapshot';

describe('termNameFor', () => {
  it('prefers the snapshot name over the live term', () => {
    expect(
      termNameFor(
        { id: '00000000-0000-4000-8000-000000000015', code: 'NET15', name: 'Net 15', netDays: 15 },
        { name: 'Net 15 days' },
      ),
    ).toEqual({ name: 'Net 15' });
  });

  it('falls back to the live term when there is no snapshot', () => {
    expect(termNameFor(null, { name: 'Net 30' })).toEqual({ name: 'Net 30' });
    expect(termNameFor({ bad: 1 }, null)).toBeNull();
  });
});
