import { PostingEventV2Schema } from '@bos/contracts';
import type { ManualJournalLineRow, ManualJournalRow } from '@bos/db';
import { describe, expect, it } from 'vitest';

import {
  manualJournalFactsOf,
  manualJournalPostingEvent,
  reversalMemo,
  sidesTotal,
  swapSide,
} from './gl-manual-journals.rules.js';

describe('manual journal totals, swap, memo and facts', () => {
  it('totals rounded NPR line values, swaps sides, trims a bounded reversal memo and emits exact facts', () => {
    expect(
      sidesTotal([
        { side: 'debit', amountNpr: '0.10' },
        { side: 'debit', amountNpr: '0.10' },
        { side: 'credit', amountNpr: '0.20' },
        { side: 'debit', amountNpr: '0.10' },
        { side: 'credit', amountNpr: '0.10' },
      ]),
    ).toEqual({ debitNpr: '0.30', creditNpr: '0.30' });
    expect(swapSide('debit')).toBe('credit');
    expect(swapSide('credit')).toBe('debit');

    const memo = reversalMemo('MJ-2026/27-00001', `  ${'x'.repeat(600)}  `);
    expect(memo).toHaveLength(500);
    expect(memo).toMatch(/^Reversal of MJ-2026\/27-00001: x/);
    expect(memo.endsWith('…')).toBe(true);
    expect(
      manualJournalFactsOf({
        amountNpr: '1500000.00',
        kind: 'adjustment',
        requesterIsFounder: true,
        ignored: 'extra',
      }),
    ).toEqual({ amountNpr: '1500000.00', kind: 'adjustment', requesterIsFounder: true });
  });
});

const ROW = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  organizationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  number: 'MJ-2026/27-00001',
  seq: 1,
  fiscalYear: '2026/27',
  kind: 'adjustment',
  accountingDate: '2026-12-14',
  memo: 'Adjustment',
  status: 'posted',
  reversesManualJournalId: null,
  autoReverseOn: null,
  approvalRequestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  preparedBy: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  totalNpr: '100.00',
  submittedAt: new Date('2026-12-14T04:00:00.000Z'),
  postedAt: new Date('2026-12-14T04:01:00.000Z'),
  version: 2,
  createdAt: new Date('2026-12-14T03:00:00.000Z'),
  updatedAt: new Date('2026-12-14T04:01:00.000Z'),
} as ManualJournalRow;

function line(overrides: Partial<ManualJournalLineRow> = {}): ManualJournalLineRow {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    tenantId: ROW.tenantId,
    organizationId: ROW.organizationId,
    manualJournalId: ROW.id,
    lineNo: 1,
    glAccountId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    side: 'debit',
    currency: 'NPR',
    amount: '100.00',
    fxRate: '1.000000',
    amountNpr: '100.00',
    customerPartyId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    customerPartyKind: 'customer',
    vendorPartyId: null,
    vendorPartyKind: null,
    projectId: null,
    costCenterId: null,
    departmentId: null,
    memo: null,
    createdAt: new Date('2026-12-14T03:00:00.000Z'),
    updatedAt: new Date('2026-12-14T03:00:00.000Z'),
    ...overrides,
  };
}

describe('manual journal posting event', () => {
  it('posts one currency with sorted account components and carries the journal party', () => {
    const nprEvent = manualJournalPostingEvent(ROW, [
      line({ lineNo: 2, side: 'credit', glAccountId: '99999999-9999-4999-8999-999999999999' }),
      line({ lineNo: 1, side: 'debit' }),
    ]);
    expect(nprEvent.eventType).toBe('finance.manual_journal.posted');
    expect(nprEvent.sourceType).toBe('manual_journal');
    expect(nprEvent.party).toEqual({
      kind: 'customer',
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    });
    expect(nprEvent.fxRate).toBe('1');
    expect(nprEvent.fxSource).toBeNull();
    expect(nprEvent.fxDate).toBeNull();
    expect(nprEvent.components.map((component) => component.key)).toEqual([
      'debit_line',
      'credit_line',
    ]);
    expect(nprEvent.components[0]?.link).toEqual({
      ownerType: 'gl_account',
      ownerId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    });
    expect(PostingEventV2Schema.parse(nprEvent)).toEqual(nprEvent);

    const usdEvent = manualJournalPostingEvent(ROW, [
      line({ currency: 'USD', fxRate: '133.456789', amount: '1.00', amountNpr: '133.46' }),
      line({
        lineNo: 2,
        side: 'credit',
        currency: 'USD',
        fxRate: '133.456789',
        amount: '1.00',
        amountNpr: '133.46',
        customerPartyId: null,
        customerPartyKind: null,
      }),
    ]);
    expect(usdEvent.fxSource).toBe('manual_journal');
    expect(usdEvent.fxDate).toBe(ROW.accountingDate);
    expect(PostingEventV2Schema.parse(usdEvent)).toEqual(usdEvent);
  });
});
