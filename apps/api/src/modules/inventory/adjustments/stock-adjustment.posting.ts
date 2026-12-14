// Builds the supply.stock.adjusted posting event (unit S32).
import {
  type PostingEventV2,
  type StockAdjustmentReasonCode,
  type StockOpeningCase,
} from '@bos/contracts';

export interface PostingLineInput {
  reasonCode: StockAdjustmentReasonCode;
  quantityDelta: string;
  openingCase: StockOpeningCase | null;
  /** Absolute NPR value of the line as finally posted, 2 places. */
  valueNpr: string;
  categoryId: string;
  expenseAccountId: string | null;
}

export function buildAdjustmentPostingEvent(_input: {
  adjustmentId: string;
  number: string;
  occurredOn: string;
  lines: readonly PostingLineInput[];
}): PostingEventV2 | null {
  throw new Error('not implemented');
}
