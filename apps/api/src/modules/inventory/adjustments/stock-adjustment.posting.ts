// Builds the supply.stock.adjusted posting event (unit S32).
import {
  SUPPLY_STOCK_ADJUSTED,
  type PostingComponent,
  type PostingEventV2,
  type PostingLink,
  type StockAdjustmentReasonCode,
  type StockOpeningCase,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';

import { postingKeysOf, type AdjustmentPostingKey } from './stock-adjustment.rules';

export interface PostingLineInput {
  reasonCode: StockAdjustmentReasonCode;
  quantityDelta: string;
  openingCase: StockOpeningCase | null;
  /** Absolute NPR value of the line as finally posted, 2 places. */
  valueNpr: string;
  categoryId: string;
  expenseAccountId: string | null;
}

export function buildAdjustmentPostingEvent(input: {
  adjustmentId: string;
  number: string;
  occurredOn: string;
  lines: readonly PostingLineInput[];
}): PostingEventV2 | null {
  const groups = new Map<
    string,
    { key: AdjustmentPostingKey; link: PostingLink; sum: Dec }
  >();

  for (const line of input.lines) {
    const amount = new Dec(line.valueNpr).abs();
    const keys = postingKeysOf(line.reasonCode, {
      quantityDelta: line.quantityDelta,
      openingCase: line.openingCase,
    });
    for (const key of keys) {
      let link: PostingLink;
      if (key === 'opening_expense_credit' || key === 'opening_unbilled_used') {
        if (!line.expenseAccountId) {
          throw new Error(`stock adjustment posting: ${key} requires expenseAccountId`);
        }
        link = { ownerType: 'expense_account', ownerId: line.expenseAccountId };
      } else {
        link = { ownerType: 'catalog_category', ownerId: line.categoryId };
      }
      const groupKey = `${key}|${link.ownerType}|${link.ownerId}`;
      const prev = groups.get(groupKey);
      groups.set(groupKey, {
        key,
        link,
        sum: (prev?.sum ?? new Dec(0)).plus(amount),
      });
    }
  }

  const components: PostingComponent[] = [...groups.entries()]
    .filter(([, g]) => g.sum.greaterThan(0))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, g]) => ({
      key: g.key,
      amount: g.sum.toFixed(2),
      amountNpr: g.sum.toFixed(2),
      link: g.link,
    }));

  if (components.length === 0) return null;

  return {
    eventType: SUPPLY_STOCK_ADJUSTED,
    sourceType: 'stock_adjustment',
    sourceId: input.adjustmentId,
    accountingDate: input.occurredOn,
    documentDate: input.occurredOn,
    documentNumber: input.number,
    currency: 'NPR',
    fxRate: '1',
    components,
  };
}
