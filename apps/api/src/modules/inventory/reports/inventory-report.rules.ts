import Decimal from 'decimal.js';
import type { InventoryReportName, SupplyReportColumn } from '@bos/contracts';

import {
  assertExportSize,
  money2,
  percent1,
  PROCUREMENT_EXPORT_MAX_ROWS,
  reportCsv,
  statusText,
  toReportColumns,
  type ReportPage,
  type ReportRead,
  type ReportRow,
} from '../../procurement/reports/procurement-report.rules';
import { quantityText } from '../reorder/reorder.rules';

export const INVENTORY_EXPORT_MAX_ROWS = PROCUREMENT_EXPORT_MAX_ROWS;
export const INVENTORY_GROUP = { key: 'inventory', heading: 'Inventory', order: 50 } as const;
export const WARRANTY_DEFAULT_DAYS = 90;
/** Serial statuses that count as stock on hand. */
export const ON_HAND_SERIAL_STATUSES = ['in_stock', 'reserved', 'quarantine'] as const;

export {
  assertExportSize,
  money2,
  percent1,
  quantityText,
  reportCsv,
  statusText,
  toReportColumns,
  type ReportPage,
  type ReportRead,
  type ReportRow,
};
export interface ReportFilter {
  asOf?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  warehouseId?: readonly string[] | undefined;
  categoryId?: readonly string[] | undefined;
  itemId?: string | undefined;
  withinDays?: number | undefined;
}

export interface InventoryColumn extends SupplyReportColumn {
  cost?: true;
}
export interface InventoryReportMeta {
  name: InventoryReportName;
  key: string;
  title: string;
  definition: string;
  columns: readonly InventoryColumn[];
}

export const INVENTORY_REPORTS: readonly InventoryReportMeta[] = [
  {
    name: 'valuation',
    key: 'stock_valuation',
    title: 'Stock valuation',
    definition: 'Quantity and value of stock by item and warehouse, as of a date.',
    columns: [
      { key: 'item', label: 'Item', kind: 'link' },
      { key: 'itemName', label: 'Name', kind: 'text' },
      { key: 'category', label: 'Category', kind: 'text' },
      { key: 'warehouse', label: 'Warehouse', kind: 'text' },
      { key: 'quantity', label: 'Quantity', kind: 'quantity' },
      { key: 'unit', label: 'Unit', kind: 'text' },
      { key: 'valueNpr', label: 'Value (NPR)', kind: 'money', cost: true },
    ],
  },
  {
    name: 'movements',
    key: 'stock_movements',
    title: 'Stock movements',
    definition: 'Every stock movement in a period.',
    columns: [
      { key: 'occurredOn', label: 'Date', kind: 'date' },
      { key: 'type', label: 'Type', kind: 'text' },
      { key: 'document', label: 'Document', kind: 'text' },
      { key: 'item', label: 'Item', kind: 'link' },
      { key: 'itemName', label: 'Name', kind: 'text' },
      { key: 'warehouse', label: 'Warehouse', kind: 'text' },
      { key: 'location', label: 'Location', kind: 'text' },
      { key: 'batch', label: 'Batch', kind: 'text' },
      { key: 'quantity', label: 'Quantity', kind: 'quantity' },
      { key: 'valueNpr', label: 'Value (NPR)', kind: 'money', cost: true },
    ],
  },
  {
    name: 'serials',
    key: 'stock_serials',
    title: 'Serial numbers',
    definition: 'Every serial-tracked unit with its status and place.',
    columns: [
      { key: 'serialNo', label: 'Serial number', kind: 'link' },
      { key: 'item', label: 'Item', kind: 'text' },
      { key: 'itemName', label: 'Name', kind: 'text' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'warehouse', label: 'Warehouse', kind: 'text' },
      { key: 'location', label: 'Location', kind: 'text' },
      { key: 'customer', label: 'Customer', kind: 'text' },
      { key: 'vendorWarrantyUntil', label: 'Vendor warranty until', kind: 'date' },
      { key: 'customerWarrantyUntil', label: 'Customer warranty until', kind: 'date' },
      { key: 'costNpr', label: 'Cost (NPR)', kind: 'money', cost: true },
    ],
  },
  {
    name: 'batches',
    key: 'stock_batches',
    title: 'Batches',
    definition: 'Every batch with its quantity and expiry date.',
    columns: [
      { key: 'batchNo', label: 'Batch', kind: 'text' },
      { key: 'item', label: 'Item', kind: 'link' },
      { key: 'itemName', label: 'Name', kind: 'text' },
      { key: 'expiryOn', label: 'Expires on', kind: 'date' },
      { key: 'quantity', label: 'On hand', kind: 'quantity' },
    ],
  },
  {
    name: 'deliveries',
    key: 'stock_deliveries',
    title: 'Deliveries',
    definition: 'Delivery orders dispatched and delivered in a period.',
    columns: [
      { key: 'number', label: 'Delivery order', kind: 'link' },
      { key: 'dispatchedOn', label: 'Dispatched on', kind: 'date' },
      { key: 'customer', label: 'Customer', kind: 'text' },
      { key: 'warehouse', label: 'Warehouse', kind: 'text' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'deliveredOn', label: 'Delivered on', kind: 'date' },
      { key: 'lines', label: 'Lines', kind: 'quantity' },
      { key: 'costNpr', label: 'Cost (NPR)', kind: 'money', cost: true },
    ],
  },
  {
    name: 'returns',
    key: 'stock_returns',
    title: 'Returns',
    definition: 'Customer returns and returns to vendors in a period.',
    columns: [
      { key: 'number', label: 'Return', kind: 'link' },
      { key: 'kind', label: 'Kind', kind: 'text' },
      { key: 'party', label: 'Customer or vendor', kind: 'text' },
      { key: 'source', label: 'Source document', kind: 'text' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'date', label: 'Date', kind: 'date' },
      { key: 'quantity', label: 'Quantity', kind: 'quantity' },
      { key: 'valueNpr', label: 'Value (NPR)', kind: 'money', cost: true },
      { key: 'billedNpr', label: 'Billed (NPR)', kind: 'money', cost: true },
      { key: 'unbilledNpr', label: 'Not billed (NPR)', kind: 'money', cost: true },
    ],
  },
  {
    name: 'warranty',
    key: 'stock_warranty',
    title: 'Warranty ending',
    definition: 'Delivered units whose customer or vendor warranty ends soon.',
    columns: [
      { key: 'serialNo', label: 'Serial number', kind: 'link' },
      { key: 'item', label: 'Item', kind: 'text' },
      { key: 'itemName', label: 'Name', kind: 'text' },
      { key: 'customer', label: 'Customer', kind: 'text' },
      { key: 'warranty', label: 'Warranty', kind: 'text' },
      { key: 'endsOn', label: 'Ends on', kind: 'date' },
      { key: 'daysLeft', label: 'Days left', kind: 'quantity' },
    ],
  },
  {
    name: 'counts',
    key: 'stock_counts',
    title: 'Stock counts',
    definition: 'Each count with its variance in quantity, value and percent.',
    columns: [
      { key: 'number', label: 'Count', kind: 'link' },
      { key: 'warehouse', label: 'Warehouse', kind: 'text' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'submittedOn', label: 'Submitted on', kind: 'date' },
      { key: 'lines', label: 'Lines', kind: 'quantity' },
      { key: 'varianceQuantity', label: 'Variance (quantity)', kind: 'quantity' },
      { key: 'varianceNpr', label: 'Variance (NPR)', kind: 'money', cost: true },
      { key: 'variancePercent', label: 'Variance', kind: 'percent' },
    ],
  },
  {
    name: 'reorder',
    key: 'stock_reorder',
    title: 'Reorder',
    definition: 'Items at or below their minimum, with quantity on order.',
    columns: [
      { key: 'item', label: 'Item', kind: 'link' },
      { key: 'itemName', label: 'Name', kind: 'text' },
      { key: 'warehouse', label: 'Warehouse', kind: 'text' },
      { key: 'available', label: 'Available', kind: 'quantity' },
      { key: 'minQuantity', label: 'Minimum', kind: 'quantity' },
      { key: 'reorderQuantity', label: 'Reorder quantity', kind: 'quantity' },
      { key: 'onOrder', label: 'On order', kind: 'quantity' },
      { key: 'vendor', label: 'Preferred vendor', kind: 'text' },
      { key: 'alertSince', label: 'Alert open since', kind: 'date' },
    ],
  },
];

export function reportMeta(name: InventoryReportName): InventoryReportMeta {
  const meta = INVENTORY_REPORTS.find((entry) => entry.name === name);
  if (!meta) throw new Error(`Unknown inventory report: ${name}`);
  return meta;
}

export function visibleColumns(meta: InventoryReportMeta, showCost: boolean): SupplyReportColumn[] {
  return meta.columns
    .filter((column) => showCost || !column.cost)
    .map(({ key, label, kind }) => ({ key, label, kind }));
}

export function onlyVisible(
  rows: readonly ReportRow[],
  columns: readonly SupplyReportColumn[],
): ReportRow[] {
  const keys = columns.flatMap((column) =>
    column.kind === 'link' ? [column.key, `${column.key}Href`] : [column.key],
  );
  return rows.map((row) => Object.fromEntries(keys.map((key) => [key, row[key] ?? null])));
}

export function allocateValue(valueNpr: string, quantities: readonly string[]): string[] {
  if (quantities.length === 0) return [];

  const value = new Decimal(valueNpr);
  const total = quantities.reduce((sum, quantity) => sum.plus(quantity), new Decimal(0));
  let allocated = new Decimal(0);

  return quantities.map((quantity, index) => {
    if (index === quantities.length - 1) return money2(value.minus(allocated));
    if (total.isZero()) return '0.00';

    const share = new Decimal(money2(value.mul(quantity).div(total)));
    allocated = allocated.plus(share);
    return share.toFixed(2);
  });
}
