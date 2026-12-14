import { allocationFx, Dec } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import {
  allocationNpr,
  consumptionForPosting,
  extractAuthoritativeJournalTake,
  fxPostingKind,
  isOffsetAllocation,
  parseAllocationConsumption,
  resolveLegacyAllocationTake,
  reversalIdentity,
  reverseAllocationNpr,
  type LegacyAllocationFact,
  type LegacyOpenItem,
  type PostedJournalFact,
} from './allocation-npr';

const ITEM_DEBIT: LegacyOpenItem = {
  id: '00000000-0000-4000-8000-000000000011',
  side: 'receivable',
  currency: 'USD',
  amount: '0.02',
  amountNpr: '2.67',
  fxRate: '133.470000',
  customerPartyId: '00000000-0000-4000-8000-000000000091',
  vendorPartyId: null,
};

const ITEM_CREDIT: LegacyOpenItem = {
  id: '00000000-0000-4000-8000-000000000021',
  side: 'receivable',
  currency: 'USD',
  amount: '0.02',
  amountNpr: '2.67',
  fxRate: '133.470000',
  customerPartyId: '00000000-0000-4000-8000-000000000091',
  vendorPartyId: null,
};

function forwardFact(
  id: string,
  chainMonth: string,
  seq: string,
  amount = '0.01',
  over: Partial<LegacyAllocationFact> = {},
): LegacyAllocationFact {
  const debitItemId = over.debitItemId ?? ITEM_DEBIT.id;
  const creditItemId = over.creditItemId ?? ITEM_CREDIT.id;
  return {
    id,
    debitItemId,
    creditItemId,
    amount,
    reversesAllocationId: null,
    isOffset: false,
    event: {
      id: `evt-${id}`,
      payload: {
        debitItemId,
        creditItemId,
        amount,
        currency: ITEM_DEBIT.currency,
      },
    },
    auditAnchor: { count: 1, valid: true, chainMonth, seq },
    postedResult: { status: 'none' },
    ...over,
  };
}

function postedJournal(
  id: string,
  generation: number,
  revision: number,
  allocId: string,
  allocEventId: string,
  amount: string,
  debitNpr: string,
  creditNpr: string,
  over: Partial<PostedJournalFact> = {},
): PostedJournalFact {
  const diff = new Dec(creditNpr).minus(debitNpr);
  const lines: PostedJournalFact['lines'][number][] = [
    {
      glAccountId: 'acc-adv',
      debitNpr: creditNpr,
      creditNpr: '0.00',
      currency: ITEM_CREDIT.currency,
      amount,
      fxRate: ITEM_CREDIT.fxRate,
      componentKey: 'ar_advance_applied',
      customerPartyId: ITEM_CREDIT.customerPartyId,
      vendorPartyId: null,
      openItemId: ITEM_CREDIT.id,
    },
    {
      glAccountId: 'acc-ar',
      debitNpr: '0.00',
      creditNpr: debitNpr,
      currency: ITEM_DEBIT.currency,
      amount,
      fxRate: ITEM_DEBIT.fxRate,
      componentKey: 'ar_settled',
      customerPartyId: ITEM_DEBIT.customerPartyId,
      vendorPartyId: null,
      openItemId: ITEM_DEBIT.id,
    },
  ];
  if (!diff.isZero()) {
    lines.push({
      glAccountId: 'acc-round',
      debitNpr: diff.gt(0) ? '0.00' : diff.abs().toFixed(2),
      creditNpr: diff.gt(0) ? diff.toFixed(2) : '0.00',
      currency: 'NPR',
      amount: '0.00',
      fxRate: '1',
      componentKey: 'rounding',
      customerPartyId: null,
      vendorPartyId: null,
      openItemId: null,
    });
  }
  const totalNpr = new Dec(debitNpr).gt(creditNpr) ? debitNpr : creditNpr;
  return {
    id,
    generation,
    revision,
    postingEventId: allocEventId,
    journalType: 'system',
    reversesJournalId: null,
    sourceType: 'allocation',
    sourceId: allocId,
    totalNpr,
    lines,
    ...over,
  };
}

describe('allocation NPR snapshots', () => {
  it("N1 freezes each item's NPR take even when the two source rates differ", () => {
    const pair = allocationNpr({ v: 1, debitNpr: '13350.00', creditNpr: '13400.00' });
    expect(pair.debitSideNpr.toFixed(2)).toBe('13350.00');
    expect(pair.creditSideNpr.toFixed(2)).toBe('13400.00');
  });

  it('N2 preserves the exact gain/loss difference represented by the frozen pair', () => {
    const pair = allocationNpr({ v: 1, debitNpr: '13350.00', creditNpr: '13400.00' });
    expect(pair.creditSideNpr.minus(pair.debitSideNpr).toFixed(2)).toBe('50.00');
  });

  it('N3 permits a positive document allocation to consume zero NPR', () => {
    const pair = allocationNpr({ v: 1, debitNpr: '0.00', creditNpr: '0.00' });
    expect(pair.debitSideNpr.toFixed(2)).toBe('0.00');
    expect(pair.creditSideNpr.toFixed(2)).toBe('0.00');
  });

  it('accepts zero paired with either sign and rejects opposite non-zero signs', () => {
    expect(parseAllocationConsumption({ v: 1, debitNpr: '0.00', creditNpr: '-1.33' })).toEqual({
      v: 1,
      debitNpr: '0.00',
      creditNpr: '-1.33',
    });
    expect(() =>
      parseAllocationConsumption({ v: 1, debitNpr: '1.33', creditNpr: '-1.33' }),
    ).toThrow('allocation consumption sides must have the same sign');
  });

  it('N4 refuses to infer a historic take from event timestamps or allocation ids', () => {
    expect(() => allocationNpr(undefined)).toThrow('allocation consumption is malformed');
    expect(() => allocationNpr({ v: 1, unresolved: 'legacy_order_unproven' })).toThrow(
      'allocation consumption is unresolved: legacy_order_unproven',
    );
  });

  it('N5 returns exactly the original pair with its signs reversed', () => {
    const parent = { v: 1 as const, debitNpr: '1.33', creditNpr: '1.34' };
    const reversal = reverseAllocationNpr(parent);
    expect(reversal).toEqual({ v: 1, debitNpr: '-1.33', creditNpr: '-1.34' });
    expect(reverseAllocationNpr(reversal)).toEqual(parent);
    expect(reversalIdentity(parent, { consumption: reversal })).toBe('exact');
    expect(reversalIdentity(parent, {})).toBe('absent');
    expect(
      reversalIdentity(parent, { consumption: { v: 1, debitNpr: '-1.34', creditNpr: '-1.33' } }),
    ).toBe('conflict');
  });

  it('N4b does not invent a take when the consumption key is absent or unresolved', () => {
    expect(consumptionForPosting({})).toEqual({ ok: false, cause: 'legacy_order_unproven' });
    expect(consumptionForPosting(null)).toEqual({ ok: false, cause: 'legacy_order_unproven' });
    expect(
      consumptionForPosting({ consumption: { v: 1, unresolved: 'conflicting_postings' } }),
    ).toEqual({
      ok: false,
      cause: 'conflicting_postings',
    });
    expect(
      consumptionForPosting({ consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.34' } }),
    ).toEqual({
      ok: true,
      consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.34' },
    });
  });

  it('equal source rates leave the NPR difference as rounding, not realized FX', () => {
    expect(fxPostingKind('133.47', '133.470', new Dec('1.33'), new Dec('1.34'))).toBe('residual');
    expect(fxPostingKind('133.50', '134.00', new Dec('13350.00'), new Dec('13400.00'))).toBe(
      'gain',
    );
    expect(fxPostingKind('134.00', '133.50', new Dec('13400.00'), new Dec('13350.00'))).toBe(
      'loss',
    );
    expect(fxPostingKind('133.47', '133.47', new Dec('1.34'), new Dec('1.34'))).toBe('none');
  });

  it('N8 preserves the late same-rate USD 0.02 split as NPR 1.33 then 1.34', () => {
    const first = allocationFx(new Dec('0.01'), '133.47', '133.47', {
      item: { amount: new Dec('0.02'), npr: new Dec('2.67') },
      payment: { amount: new Dec('0.02'), npr: new Dec('2.67') },
    });
    expect([first.arCredit.toFixed(2), first.advanceDebit.toFixed(2)]).toEqual(['1.33', '1.33']);
    const second = allocationFx(new Dec('0.01'), '133.47', '133.47', {
      item: { amount: new Dec('0.01'), npr: new Dec('1.34') },
      payment: { amount: new Dec('0.01'), npr: new Dec('1.34') },
    });
    expect([second.arCredit.toFixed(2), second.advanceDebit.toFixed(2)]).toEqual(['1.34', '1.34']);
    expect(reverseAllocationNpr({ v: 1, debitNpr: '1.34', creditNpr: '1.34' })).toEqual({
      v: 1,
      debitNpr: '-1.34',
      creditNpr: '-1.34',
    });
  });

  it('N6 rejects incomplete, conflicting-sign, over-precision and unknown-version snapshots', () => {
    for (const invalid of [
      { v: 1, debitNpr: '1.33' },
      { v: 1, debitNpr: '1.33', creditNpr: '-1.34' },
      { v: 1, debitNpr: '1.333', creditNpr: '1.34' },
      { v: 2, debitNpr: '1.33', creditNpr: '1.34' },
      { v: 1, unresolved: 'legacy_order_unproven', debitNpr: '0.00' },
    ]) {
      expect(() => parseAllocationConsumption(invalid)).toThrow();
    }
  });

  it('N7 recognizes only same-source payment and vendor-payment offsets', () => {
    expect(isOffsetAllocation({ sourceType: 'payment' }, { sourceType: 'payment' })).toBe(true);
    expect(
      isOffsetAllocation({ sourceType: 'vendor_payment' }, { sourceType: 'vendor_payment' }),
    ).toBe(true);
    for (const [debit, credit] of [
      ['tax_invoice', 'payment'],
      ['credit_note', 'tax_invoice'],
      ['vendor_debit_note', 'vendor_bill'],
      ['vendor_payment', 'vendor_bill'],
    ]) {
      expect(isOffsetAllocation({ sourceType: debit! }, { sourceType: credit! })).toBe(false);
    }
  });
});

describe('independent legacy consumption resolution', () => {
  it('legacy baseline preserves individual takes when aggregate totals match', () => {
    const a1 = forwardFact('alloc-z', '2026-11-01', '10');
    const a2 = forwardFact('alloc-a', '2026-11-01', '11');

    expect(
      resolveLegacyAllocationTake({
        targetId: a1.id,
        debitItem: ITEM_DEBIT,
        creditItem: ITEM_CREDIT,
        relatedAllocations: [a2, a1],
      }),
    ).toEqual({ ok: true, consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.33' } });

    expect(
      resolveLegacyAllocationTake({
        targetId: a2.id,
        debitItem: ITEM_DEBIT,
        creditItem: ITEM_CREDIT,
        relatedAllocations: [a2, a1],
      }),
    ).toEqual({ ok: true, consumption: { v: 1, debitNpr: '1.34', creditNpr: '1.34' } });
  });

  it('conflicting generations and missing side provenance remain unresolved', () => {
    const allocId = 'alloc-1';
    const eventId = 'evt-1';
    const gen1 = postedJournal('j-1', 1, 1, allocId, eventId, '0.01', '1.33', '1.33');
    const gen2Agree = postedJournal('j-2', 2, 1, allocId, eventId, '0.01', '1.33', '1.33');
    const gen2Conflict = postedJournal('j-2', 2, 1, allocId, eventId, '0.01', '1.34', '1.34');

    expect(
      extractAuthoritativeJournalTake({
        allocId,
        allocEventId: eventId,
        allocAmount: '0.01',
        debitItem: ITEM_DEBIT,
        creditItem: ITEM_CREDIT,
        journals: [gen1, gen2Agree],
      }),
    ).toEqual({ status: 'ok', consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.33' } });

    expect(
      extractAuthoritativeJournalTake({
        allocId,
        allocEventId: eventId,
        allocAmount: '0.01',
        debitItem: ITEM_DEBIT,
        creditItem: ITEM_CREDIT,
        journals: [gen1, gen2Conflict],
      }),
    ).toEqual({ status: 'error', cause: 'conflicting_postings' });

    const missingSide = postedJournal('j-3', 1, 1, allocId, eventId, '0.01', '1.33', '1.33', {
      lines: [gen1.lines[0]!],
    });
    expect(
      extractAuthoritativeJournalTake({
        allocId,
        allocEventId: eventId,
        allocAmount: '0.01',
        debitItem: ITEM_DEBIT,
        creditItem: ITEM_CREDIT,
        journals: [missingSide],
      }),
    ).toEqual({ status: 'error', cause: 'malformed_history' });

    const mirror: PostedJournalFact = {
      id: 'j-mirror',
      generation: 1,
      revision: 2,
      postingEventId: eventId,
      journalType: 'reversal',
      reversesJournalId: gen1.id,
      sourceType: 'allocation',
      sourceId: allocId,
      totalNpr: gen1.totalNpr,
      lines: gen1.lines.map((line) => ({
        ...line,
        debitNpr: line.creditNpr,
        creditNpr: line.debitNpr,
      })),
    };
    const rev3 = postedJournal('j-4', 1, 3, allocId, eventId, '0.01', '1.33', '1.33');
    expect(
      extractAuthoritativeJournalTake({
        allocId,
        allocEventId: eventId,
        allocAmount: '0.01',
        debitItem: ITEM_DEBIT,
        creditItem: ITEM_CREDIT,
        journals: [gen1, mirror, rev3],
      }),
    ).toEqual({ status: 'ok', consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.33' } });
  });

  it('late unsnapshotted writes do not alter earlier frozen takes or baseline membership', () => {
    const versioned = forwardFact('alloc-versioned', '2026-11-01', '10', '0.01', {
      event: {
        id: 'evt-versioned',
        payload: {
          debitItemId: ITEM_DEBIT.id,
          creditItemId: ITEM_CREDIT.id,
          amount: '0.01',
          currency: 'USD',
          consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.33' },
        },
      },
    });
    const otherCreditItem = '00000000-0000-4000-8000-000000000022';
    const lateOldWriter = forwardFact('alloc-late', '2026-11-01', '11', '0.01', {
      creditItemId: otherCreditItem,
      event: {
        id: 'evt-late',
        payload: {
          debitItemId: ITEM_DEBIT.id,
          creditItemId: otherCreditItem,
          amount: '0.01',
          currency: 'USD',
        },
      },
    });

    expect(
      resolveLegacyAllocationTake({
        targetId: lateOldWriter.id,
        debitItem: ITEM_DEBIT,
        creditItem: { ...ITEM_CREDIT, id: otherCreditItem },
        relatedAllocations: [versioned, lateOldWriter],
      }),
    ).toEqual({ ok: false, cause: 'mixed_version_history' });

    const earlierLegacy = forwardFact('alloc-early', '2026-11-01', '9', '0.01');
    expect(
      resolveLegacyAllocationTake({
        targetId: earlierLegacy.id,
        debitItem: ITEM_DEBIT,
        creditItem: ITEM_CREDIT,
        relatedAllocations: [earlierLegacy, versioned],
      }),
    ).toEqual({ ok: true, consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.33' } });
  });

  it('complete audit insertion order resolves unposted legacy residuals across month boundaries', () => {
    const november = forwardFact('alloc-nov', '2026-11-01', '500', '0.01');
    const december = forwardFact('alloc-dec', '2026-12-01', '1', '0.01');

    expect(
      resolveLegacyAllocationTake({
        targetId: december.id,
        debitItem: ITEM_DEBIT,
        creditItem: ITEM_CREDIT,
        relatedAllocations: [december, november],
      }),
    ).toEqual({ ok: true, consumption: { v: 1, debitNpr: '1.34', creditNpr: '1.34' } });

    const missingAnchor = forwardFact('alloc-missing', '2026-12-01', '2', '0.01', {
      auditAnchor: { count: 0, valid: false, chainMonth: null, seq: null },
    });
    expect(
      resolveLegacyAllocationTake({
        targetId: november.id,
        debitItem: ITEM_DEBIT,
        creditItem: ITEM_CREDIT,
        relatedAllocations: [november, missingAnchor],
      }),
    ).toEqual({ ok: false, cause: 'legacy_order_unproven' });
  });
});
