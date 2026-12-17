import { Dec } from '@bos/money-rules';

import type { TxScope } from '../../../platform/db/tx';
import type { StockAvailabilityPort } from '../ports/stock-availability.port';

export const REORDER_QUEUE = 'inventory.reorder';
export const REORDER_SWEEP_JOB = 'inventory.reorder.sweep';
export const REORDER_JOB_PREFIX = 'inventory-reorder';
export const REORDER_EVERY_MS = 60 * 60_000;
export const REORDER_LINK = '/inventory/reorder';
export const REORDER_AUDIT_RULES = 'stock_reorder_rules';
export const REORDER_AUDIT_ALERTS = 'stock_reorder_alerts';

export type AlertDecision = 'open' | 'resolve_restocked' | 'resolve_rule_off' | 'none';

export function decideAlert(input: {
  active: boolean;
  available: string;
  minQuantity: string;
  hasOpenAlert: boolean;
}): AlertDecision {
  if (!input.active) return input.hasOpenAlert ? 'resolve_rule_off' : 'none';

  const low = new Dec(input.available).lte(input.minQuantity);
  if (low && !input.hasOpenAlert) return 'open';
  if (!low && input.hasOpenAlert) return 'resolve_restocked';
  return 'none';
}

/** "5.0000" -> "5", "2.5000" -> "2.5" (for notices). */
export function quantityText(value: string): string {
  const formatted = new Dec(value).toDecimalPlaces(4).toString();
  return formatted === '-0' ? '0' : formatted;
}

export function reorderNoticeKey(alertId: string): string {
  return `reorder_alert:${alertId}:opened`;
}

/** Groups rows by warehouse and loads available quantities once per warehouse. Key `<warehouseId>:<itemId>`. */
export async function availabilityByPlace(
  availability: StockAvailabilityPort,
  scope: TxScope,
  rows: readonly { warehouseId: string; itemId: string }[],
): Promise<Map<string, string>> {
  const byWarehouse = new Map<string, Set<string>>();
  for (const row of rows) {
    const items = byWarehouse.get(row.warehouseId) ?? new Set<string>();
    items.add(row.itemId);
    byWarehouse.set(row.warehouseId, items);
  }
  const out = new Map<string, string>();
  for (const [warehouseId, itemIds] of byWarehouse) {
    const found = await availability.forItems(scope, [...itemIds], warehouseId);
    for (const item of found) out.set(`${warehouseId}:${item.itemId}`, item.available);
  }
  return out;
}
