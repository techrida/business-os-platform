// Lock order of every stock command (P7 unit S22; names/supply/api.md 4.5). These ranks come before the subledger
// ranks of modules/ledger/lock-order.ts; number_series stays last. A caller locks its sales order or purchase order
// and its own document row first; StockLedgerService then takes the stock locks in the order below.
import type { TxScope } from '../../../platform/db/tx';

export const STOCK_LOCK_ORDER = [
  'sales_order',
  'purchase_order',
  'stock_document',
  'stock_balance',
  'stock_serial',
  'stock_item_cost',
] as const;
export type StockLockRank = (typeof STOCK_LOCK_ORDER)[number];

export interface BalanceLockKey {
  itemId: string;
  locationId: string;
  batchId: string | null;
}

/** Advisory lock text of one balance row: `stock_balance:<tenantId>:<organizationId>:<itemId>:<locationId>:<batchId or ->`. */
export function stockBalanceLockKey(scope: TxScope, key: BalanceLockKey): string {
  return `stock_balance:${scope.tenantId}:${scope.organizationId}:${key.itemId}:${key.locationId}:${key.batchId ?? '-'}`;
}

/** Advisory lock text of one cost pool: `stock_item_cost:<tenantId>:<organizationId>:<itemId>`. */
export function stockItemCostLockKey(scope: TxScope, itemId: string): string {
  return `stock_item_cost:${scope.tenantId}:${scope.organizationId}:${itemId}`;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Unique keys sorted ascending by itemId, then locationId, then batchId (null first); ids compared lower-case. */
export function sortBalanceKeys(keys: readonly BalanceLockKey[]): BalanceLockKey[] {
  const unique = new Map<string, BalanceLockKey>();
  for (const key of keys) {
    const lower: BalanceLockKey = {
      itemId: key.itemId.toLowerCase(),
      locationId: key.locationId.toLowerCase(),
      batchId: key.batchId === null ? null : key.batchId.toLowerCase(),
    };
    unique.set(`${lower.itemId}|${lower.locationId}|${lower.batchId ?? ''}`, lower);
  }
  return [...unique.values()].sort(
    (a, b) =>
      compare(a.itemId, b.itemId) ||
      compare(a.locationId, b.locationId) ||
      compare(a.batchId ?? '', b.batchId ?? ''),
  );
}
