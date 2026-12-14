import type { PostingComponent, PostingEventV2 } from '@bos/contracts';
import { ConflictException } from '@nestjs/common';

import type {
  StockReceiptInput,
  StockReceiptReversalInput,
} from '../ports/stock-receiving.port';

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
  _valueNpr: string,
  _quantity: string,
  _batchQuantities: readonly string[],
): string[] {
  throw new Error('not implemented');
}

/** One `inventory` component per (category, project), positive amounts only (names/supply/api.md section 5). */
export function receiptComponents(_lines: readonly ReceiptComponentLine[]): PostingComponent[] {
  throw new Error('not implemented');
}

export function receiptPostingEvent(
  _input: StockReceiptInput,
  _components: PostingComponent[],
): PostingEventV2 {
  throw new Error('not implemented');
}

export function reversalPostingEvent(_input: StockReceiptReversalInput): PostingEventV2 {
  throw new Error('not implemented');
}

export function stockAlreadyMoved(): ConflictException {
  throw new Error('not implemented');
}

/** `stock_insufficient` and `serial_not_available` from the ledger become `stock_already_moved`; anything else is returned. */
export function movedOr(_error: unknown): unknown {
  throw new Error('not implemented');
}
