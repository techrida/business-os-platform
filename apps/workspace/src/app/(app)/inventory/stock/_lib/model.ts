// Labels, paths and small formatting helpers of the stock pages (Inventory > Stock and Movements).
import type { StockMovementRow, StockMovementSourceType, StockMovementType } from '@bos/contracts';

export const STOCK_PATH = '/inventory/stock';
export const MOVEMENTS_PATH = '/inventory/movements';

export const MOVEMENT_TYPE_LABEL: Readonly<Record<StockMovementType, string>> = {
  receipt: 'Receipt',
  receipt_reversal: 'Receipt reversed',
  delivery: 'Delivery',
  customer_return: 'Customer return',
  vendor_return: 'Return to vendor',
  issue: 'Issue',
  issue_reversal: 'Issue undone',
  transfer_out: 'Transfer out',
  transfer_in: 'Transfer in',
  adjustment_in: 'Adjustment in',
  adjustment_out: 'Adjustment out',
  revaluation: 'Value change',
};

export const SOURCE_TYPE_LABEL: Readonly<Record<StockMovementSourceType, string>> = {
  receipt: 'Receipt',
  delivery_order: 'Delivery order',
  stock_issue: 'Issue',
  stock_transfer: 'Transfer',
  stock_return: 'Return',
  stock_adjustment: 'Adjustment',
  vendor_bill: 'Bill',
};

export const LOCATION_KIND_LABEL = {
  storage: 'Storage',
  quarantine: 'Quarantine',
  transit: 'In transit',
} as const;

export const NO_STOCK_ACCESS = 'Your roles do not include stock.';

const DOCUMENT_PATH: Readonly<Record<StockMovementSourceType, string>> = {
  receipt: '/procurement/receipts',
  vendor_bill: '/payables/bills',
  delivery_order: '/inventory/deliveries',
  stock_issue: '/inventory/issues',
  stock_transfer: '/inventory/transfers',
  stock_return: '/inventory/returns',
  stock_adjustment: '/inventory/adjustments',
};

/** '4.0000' gives '4'; '2.5000' gives '2.5'; '-3.0000' gives '-3'; '0.0000' gives '0'. */
export function quantityText(value: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  const trimmed = value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
  return /^-0+$/.test(trimmed) ? '0' : trimmed;
}

/** The link of a movement's document. */
export function documentHref(sourceType: StockMovementSourceType, sourceId: string): string {
  return `${DOCUMENT_PATH[sourceType]}/${encodeURIComponent(sourceId)}`;
}

/** `<number>` when known, else the source type label. */
export function documentText(row: Pick<StockMovementRow, 'sourceType' | 'sourceNumber'>): string {
  return row.sourceNumber ?? SOURCE_TYPE_LABEL[row.sourceType];
}
