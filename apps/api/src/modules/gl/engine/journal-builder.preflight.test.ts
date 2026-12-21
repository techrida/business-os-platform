// A loader block has to win before the builder treats an empty component list as nothing to post or copies a reversal.
import type { PostingEventV2 } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { JournalBuilder } from './journal-builder';

describe('source failure precedes reversal and empty events', () => {
  it('returns the loader block without reading the database', async () => {
    const event = {
      eventType: 'allocation_reversed',
      sourceType: 'allocation',
      sourceId: '0b0b0b0b-0000-4000-8000-000000000009',
      accountingDate: '2026-08-17',
      documentDate: '2026-08-17',
      currency: 'USD',
      fxRate: '133.47',
      components: [],
      reverses: {
        sourceType: 'allocation',
        sourceId: '0b0b0b0b-0000-4000-8000-000000000008',
        eventType: 'allocation',
      },
      sourceFailure: {
        ok: false,
        code: 'SOURCE_MISSING',
        detail: {
          eventType: 'allocation_reversed',
          cause: 'legacy_order_unproven',
          phase: 'preflight',
        },
      },
    } as PostingEventV2;
    const tx = new Proxy(
      {},
      {
        get() {
          throw new Error('database was read');
        },
      },
    );
    const result = await new JournalBuilder().build(
      tx as never,
      {
        tenantId: '00000000-0000-4000-8000-000000000001',
        organizationId: '00000000-0000-4000-8000-000000000002',
      },
      { state: 'trial', generation: 1, booksStartDate: null, toleranceNpr: '0.05' },
      null,
      event,
      '2026-08-17',
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'SOURCE_MISSING',
      detail: { cause: 'legacy_order_unproven', phase: 'preflight' },
    });
  });
});
