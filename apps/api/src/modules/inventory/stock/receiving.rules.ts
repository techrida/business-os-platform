import {
  SUPPLY_GOODS_RECEIPT_CONFIRMED,
  SUPPLY_GOODS_RECEIPT_REVERSED,
  type PostingComponent,
  type PostingEventV2,
} from '@bos/contracts';
import { Dec, roundMoney } from '@bos/money-rules';
import { ConflictException } from '@nestjs/common';

import type { StockReceiptInput, StockReceiptReversalInput } from '../ports/stock-receiving.port';

export interface ReceiptComponentLine {
  categoryId: string;
  projectId: string | null;
  amount: string;
  valueNpr: string;
}

/** Movement types after which a receipt's stock counts as moved (LD-12). */
export const MOVED_TYPES = [
  'delivery',
  'vendor_return',
  'issue',
  'transfer_out',
  'adjustment_out',
  'revaluation',
] as const;

/** Values of the batches of one line: proportional to quantity, half-up to 2 places; the last takes the rest. */
export function splitByBatches(
  valueNpr: string,
  quantity: string,
  batchQuantities: readonly string[],
): string[] {
  if (batchQuantities.length === 0) return [];
  const value = new Dec(valueNpr);
  if (batchQuantities.length === 1) return [value.toFixed(2)];
  const whole = new Dec(quantity);
  let allocated = new Dec(0);
  const split = batchQuantities.map((batchQuantity, index) => {
    if (index === batchQuantities.length - 1) return value.minus(allocated).toFixed(2);
    const part = roundMoney(value.times(batchQuantity).div(whole));
    allocated = allocated.plus(part);
    return part.toFixed(2);
  });
  return split;
}

/** One `inventory` component per (category, project), positive amounts only (names/supply/api.md section 5). */
export function receiptComponents(lines: readonly ReceiptComponentLine[]): PostingComponent[] {
  const grouped = new Map<
    string,
    { categoryId: string; projectId: string | null; amount: Dec; amountNpr: Dec }
  >();
  for (const line of lines) {
    const valueNpr = new Dec(line.valueNpr);
    if (valueNpr.isZero()) continue;
    const key = JSON.stringify([line.categoryId, line.projectId]);
    const group = grouped.get(key) ?? {
      categoryId: line.categoryId,
      projectId: line.projectId,
      amount: new Dec(0),
      amountNpr: new Dec(0),
    };
    group.amount = group.amount.plus(line.amount);
    group.amountNpr = group.amountNpr.plus(valueNpr);
    grouped.set(key, group);
  }
  return [...grouped.values()]
    .sort((a, b) => {
      if (a.categoryId !== b.categoryId) return a.categoryId < b.categoryId ? -1 : 1;
      const aProject = a.projectId ?? '';
      const bProject = b.projectId ?? '';
      return aProject === bProject ? 0 : aProject < bProject ? -1 : 1;
    })
    .map((group) => {
      const amount = group.amount.toFixed(2);
      return {
        key: 'inventory',
        amount: amount === '0.00' ? '0.01' : amount,
        amountNpr: group.amountNpr.toFixed(2),
        link: { ownerType: 'catalog_category', ownerId: group.categoryId },
        ...(group.projectId === null ? {} : { dims: { projectId: group.projectId } }),
      };
    });
}

export function receiptPostingEvent(
  input: StockReceiptInput,
  components: PostingComponent[],
): PostingEventV2 {
  return {
    eventType: SUPPLY_GOODS_RECEIPT_CONFIRMED,
    sourceType: 'receipt',
    sourceId: input.receiptId,
    accountingDate: input.occurredOn,
    documentDate: input.occurredOn,
    documentNumber: input.receiptNumber,
    currency: input.currency,
    fxRate: input.currency === 'NPR' ? '1' : input.fxRate,
    ...(input.currency === 'NPR' ? {} : { fxSource: input.fxSource, fxDate: input.fxDate }),
    party: { kind: 'vendor', id: input.vendorId },
    components,
  };
}

export function reversalPostingEvent(input: StockReceiptReversalInput): PostingEventV2 {
  return {
    eventType: SUPPLY_GOODS_RECEIPT_REVERSED,
    sourceType: 'receipt',
    sourceId: input.receiptId,
    accountingDate: input.occurredOn,
    documentDate: input.occurredOn,
    documentNumber: input.receiptNumber,
    currency: 'NPR',
    fxRate: '1',
    party: { kind: 'vendor', id: input.vendorId },
    components: [],
    reverses: {
      sourceType: 'receipt',
      sourceId: input.reversesReceiptId,
      eventType: SUPPLY_GOODS_RECEIPT_CONFIRMED,
    },
  };
}

export function stockAlreadyMoved(): ConflictException {
  return new ConflictException({
    code: 'stock_already_moved',
    message:
      'Some of this stock has moved since it was received. Use a return to the vendor instead.',
  });
}

/** `stock_insufficient` and `serial_not_available` from the ledger become `stock_already_moved`; anything else is returned. */
export function movedOr(error: unknown): unknown {
  if (error instanceof ConflictException) {
    const response = error.getResponse();
    if (
      typeof response === 'object' &&
      response !== null &&
      'code' in response &&
      (response.code === 'stock_insufficient' || response.code === 'serial_not_available')
    ) {
      return stockAlreadyMoved();
    }
  }
  return error;
}
