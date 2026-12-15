import { describe, expect, it } from 'vitest';

import { CreateManualJournalBodySchema, type CreateManualJournalBody } from './manual-journals.js';

const accountId = '11111111-1111-4111-8111-111111111111';
const otherAccountId = '22222222-2222-4222-8222-222222222222';
const customerId = '33333333-3333-4333-8333-333333333333';
const otherCustomerId = '44444444-4444-4444-8444-444444444444';
const vendorId = '55555555-5555-4555-8555-555555555555';

function line(
  side: 'debit' | 'credit',
  overrides: Partial<CreateManualJournalBody['lines'][number]> = {},
): CreateManualJournalBody['lines'][number] {
  return {
    glAccountId: side === 'debit' ? accountId : otherAccountId,
    side,
    currency: 'USD',
    amount: '1.00',
    fxRate: '130.000000',
    ...overrides,
  };
}

function validBody(): CreateManualJournalBody {
  return {
    kind: 'adjustment',
    accountingDate: '2026-12-14',
    memo: 'Monthly adjustment',
    lines: [line('debit', { fxRate: '130' }), line('credit')],
  };
}

const invalidCases: {
  name: string;
  body: CreateManualJournalBody;
  path: (string | number)[];
}[] = [
  {
    name: 'opening journal',
    body: { ...validBody(), kind: 'opening' },
    path: ['kind'],
  },
  {
    name: 'one line with both party kinds',
    body: {
      ...validBody(),
      lines: [
        line('debit', { customerPartyId: customerId, vendorPartyId: vendorId }),
        line('credit'),
      ],
    },
    path: ['lines', 0, 'vendorPartyId'],
  },
  {
    name: 'NPR rate other than 1',
    body: {
      ...validBody(),
      lines: [
        line('debit', { currency: 'NPR', fxRate: '1.000001' }),
        line('credit', { currency: 'NPR', fxRate: '1.000001' }),
      ],
    },
    path: ['lines', 0, 'fxRate'],
  },
  {
    name: 'mixed currencies',
    body: {
      ...validBody(),
      lines: [line('debit'), line('credit', { currency: 'INR' })],
    },
    path: ['lines'],
  },
  {
    name: 'mixed rates',
    body: {
      ...validBody(),
      lines: [line('debit', { fxRate: '130.000001' }), line('credit')],
    },
    path: ['lines'],
  },
  {
    name: 'more than one named party in the journal',
    body: {
      ...validBody(),
      lines: [
        line('debit', { customerPartyId: customerId }),
        line('credit', { customerPartyId: otherCustomerId }),
      ],
    },
    path: ['lines'],
  },
  {
    name: 'reversal date on or before the journal date',
    body: { ...validBody(), autoReverseOn: '2026-12-14' },
    path: ['autoReverseOn'],
  },
];

describe('manual journal contracts', () => {
  it.each(invalidCases)('refuses $name at its specified path', ({ body, path }) => {
    const result = CreateManualJournalBodySchema.safeParse(body);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(path);
  });

  it('accepts a valid journal with equivalent rate strings', () => {
    expect(CreateManualJournalBodySchema.safeParse(validBody()).success).toBe(true);
  });
});
