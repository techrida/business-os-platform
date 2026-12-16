import { type CloseCheckResult, type PeriodCloseItemKey } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  CLOSE_ITEM_LABELS,
  canHardClose,
  isWaivable,
  itemBlocksHardClose,
  sameResult,
  yearCloseComponents,
} from './gl-close.rules';

const ok: CloseCheckResult = { ok: true, blockers: 0, detail: 'Fine' };
const failing: CloseCheckResult = { ok: false, blockers: 2, detail: '2 accounts' };

describe('labels, waivers and readiness', () => {
  it.each([
    [
      'the eleven labels',
      () => {
        expect(Object.values(CLOSE_ITEM_LABELS)).toEqual([
          'Documents not yet in the books',
          'Posting exceptions',
          'Manual journals waiting for approval',
          'Bank accounts not reconciled',
          'Receivables agree with the ledger',
          'Payables agree with the ledger',
          'VAT return prepared',
          'Payroll run locked',
          'Depreciation posted',
          'Currency revaluation posted',
          'Stock agrees with the ledger',
        ]);
        expect(Object.keys(CLOSE_ITEM_LABELS)).toHaveLength(11);
      },
    ],
    [
      'waivers',
      () => {
        expect(isWaivable('posting_exceptions' as PeriodCloseItemKey)).toBe(false);
        expect(isWaivable('unposted_events' as PeriodCloseItemKey)).toBe(false);
        expect(isWaivable('inventory' as PeriodCloseItemKey)).toBe(true);
      },
    ],
    [
      'hard close readiness',
      () => {
        const doneOk = { state: 'done' as const, checkResult: ok, checkInstalled: true };
        const waivedFailing = {
          state: 'waived' as const,
          checkResult: failing,
          checkInstalled: true,
        };
        const open = { state: 'open' as const, checkResult: ok, checkInstalled: true };
        const doneFailing = { state: 'done' as const, checkResult: failing, checkInstalled: true };
        expect(canHardClose('soft_closed', [doneOk, waivedFailing])).toBe(true);
        expect(canHardClose('soft_closed', [open])).toBe(false);
        expect(canHardClose('soft_closed', [doneFailing])).toBe(false);
        expect(canHardClose('open', [doneOk, waivedFailing])).toBe(false);
        expect(canHardClose('hard_closed', [doneOk, waivedFailing])).toBe(false);
      },
    ],
    [
      'a missing check blocks even when waived or done (R-17)',
      () => {
        const missingResult: CloseCheckResult = {
          ok: false,
          blockers: 0,
          detail: 'No check installed',
        };
        const waivedMissing = {
          state: 'waived' as const,
          checkResult: missingResult,
          checkInstalled: false,
        };
        const doneMissing = {
          state: 'done' as const,
          checkResult: missingResult,
          checkInstalled: false,
        };
        expect(itemBlocksHardClose(waivedMissing)).toBe('missing');
        expect(itemBlocksHardClose(doneMissing)).toBe('missing');
        expect(
          canHardClose('soft_closed', [
            { state: 'done', checkResult: ok, checkInstalled: true },
            waivedMissing,
          ]),
        ).toBe(false);
      },
    ],
    [
      'an installed not-applicable check passes',
      () => {
        const notApplicable: CloseCheckResult = {
          ok: true,
          blockers: 0,
          detail: 'No bank accounts',
          notApplicable: true,
        };
        expect(
          itemBlocksHardClose({
            state: 'done',
            checkResult: notApplicable,
            checkInstalled: true,
          }),
        ).toBeNull();
      },
    ],
    [
      'sameResult compares the visible fields',
      () => {
        expect(sameResult(ok, ok)).toBe(true);
        expect(sameResult({ ...ok, link: '/x' }, ok)).toBe(false);
        expect(sameResult({ ...ok, link: '/x' }, { ...ok, link: '/x' })).toBe(true);
        expect(sameResult({ ...ok, notApplicable: true }, ok)).toBe(false);
        expect(sameResult({}, ok)).toBe(false);
      },
    ],
  ])('%s', (_name, run) => {
    run();
  });
});

describe('year close components follow the balance side', () => {
  it('maps negative to income_close, positive to expense_close and skips zero', () => {
    const rows = [
      { glAccountId: 'a', netNpr: '-1500.00' },
      { glAccountId: 'b', netNpr: '200.50' },
      { glAccountId: 'c', netNpr: '0.00' },
    ];
    expect(yearCloseComponents(rows)).toEqual([
      {
        key: 'income_close',
        amount: '1500.00',
        amountNpr: '1500.00',
        link: { ownerType: 'gl_account', ownerId: 'a' },
      },
      {
        key: 'expense_close',
        amount: '200.50',
        amountNpr: '200.50',
        link: { ownerType: 'gl_account', ownerId: 'b' },
      },
    ]);
  });
});
