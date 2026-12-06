// Document numbers for stock screens (P7 unit S22; read by S23 and S24). One reader per source type. A document unit
// that adds a stock source type adds its reader here in its own PR: one function and one line in the map.
import type { StockMovementSourceType } from '@bos/contracts';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export type SourceNumberReader = (
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
) => Promise<Map<string, string>>;

export function receiptNumbers(
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  return Promise.reject(new Error('not implemented'));
}

export function vendorBillNumbers(
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  return Promise.reject(new Error('not implemented'));
}

export const SOURCE_NUMBER_READERS: Partial<Record<StockMovementSourceType, SourceNumberReader>> = {
  receipt: receiptNumbers,
  vendor_bill: vendorBillNumbers,
};

/** Numbers for many (sourceType, sourceId) pairs: one reader call per type; a type without a reader gives no entry. Key `<sourceType>:<sourceId>`. */
export function sourceNumbers(
  tx: DbTransaction,
  scope: TxScope,
  refs: readonly { sourceType: StockMovementSourceType; sourceId: string }[],
): Promise<Map<string, string>> {
  return Promise.reject(new Error('not implemented'));
}
