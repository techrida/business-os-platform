import { randomUUID } from 'node:crypto';

import { SUPPLY_STOCK_ADJUSTED } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { buildAdjustmentPostingEvent } from './stock-adjustment.posting';

const ADJ_ID = randomUUID();
const CAT_X = randomUUID();
const EXP_E = randomUUID();

describe('buildAdjustmentPostingEvent', () => {
  it('groups lines by key and category and drops zero amounts', () => {
    const event = buildAdjustmentPostingEvent({
      adjustmentId: ADJ_ID,
      number: 'ADJ-2082/83-00001',
      occurredOn: '2026-12-14',
      lines: [
        {
          reasonCode: 'damage',
          quantityDelta: '-1',
          openingCase: null,
          valueNpr: '30.00',
          categoryId: CAT_X,
          expenseAccountId: null,
        },
        {
          reasonCode: 'loss',
          quantityDelta: '-1',
          openingCase: null,
          valueNpr: '20.00',
          categoryId: CAT_X,
          expenseAccountId: null,
        },
        {
          reasonCode: 'found',
          quantityDelta: '1',
          openingCase: null,
          valueNpr: '0.00',
          categoryId: CAT_X,
          expenseAccountId: null,
        },
      ],
    });
    expect(event).toEqual({
      eventType: SUPPLY_STOCK_ADJUSTED,
      sourceType: 'stock_adjustment',
      sourceId: ADJ_ID,
      accountingDate: '2026-12-14',
      documentDate: '2026-12-14',
      documentNumber: 'ADJ-2082/83-00001',
      currency: 'NPR',
      fxRate: '1',
      components: [
        {
          key: 'loss',
          amount: '50.00',
          amountNpr: '50.00',
          link: { ownerType: 'catalog_category', ownerId: CAT_X },
        },
      ],
    });
    expect(event).not.toHaveProperty('party');
    expect(event?.components[0]).not.toHaveProperty('dims');

    expect(
      buildAdjustmentPostingEvent({
        adjustmentId: ADJ_ID,
        number: 'ADJ-2082/83-00002',
        occurredOn: '2026-12-14',
        lines: [
          {
            reasonCode: 'found',
            quantityDelta: '1',
            openingCase: null,
            valueNpr: '0.00',
            categoryId: CAT_X,
            expenseAccountId: null,
          },
        ],
      }),
    ).toBeNull();
  });

  it('billed_expensed gives the pair, the second on the expense account', () => {
    const event = buildAdjustmentPostingEvent({
      adjustmentId: ADJ_ID,
      number: 'ADJ-2082/83-00003',
      occurredOn: '2026-12-14',
      lines: [
        {
          reasonCode: 'opening_balance',
          quantityDelta: '2',
          openingCase: 'billed_expensed',
          valueNpr: '400.00',
          categoryId: CAT_X,
          expenseAccountId: EXP_E,
        },
      ],
    });
    expect(event?.components).toEqual([
      {
        key: 'opening_expense_credit',
        amount: '400.00',
        amountNpr: '400.00',
        link: { ownerType: 'expense_account', ownerId: EXP_E },
      },
      {
        key: 'opening_from_expense',
        amount: '400.00',
        amountNpr: '400.00',
        link: { ownerType: 'catalog_category', ownerId: CAT_X },
      },
    ]);
  });
});
