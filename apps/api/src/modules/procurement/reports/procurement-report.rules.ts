// Pure rules of the procurement reports and the Buying desk (P7 unit S12): the nine catalogue entries, the cell
// formats and the CSV a spreadsheet opens. No database.
import { BadRequestException } from '@nestjs/common';
import type { ProcurementReportName, ReportColumn, SupplyReportColumn } from '@bos/contracts';
import Decimal from 'decimal.js';

export const PROCUREMENT_EXPORT_MAX_ROWS = 10_000;
export const PURCHASING_GROUP = { key: 'purchasing', heading: 'Purchasing', order: 40 } as const;
/** RFQs whose deadline falls within this many days count as closing soon. */
export const RFQ_CLOSING_DAYS = 3;

export type ReportRow = Record<string, string | null>;
export interface ReportPage {
  limit: number;
  offset: number;
}
export interface ReportFilter {
  from?: string | undefined;
  to?: string | undefined;
  vendorId?: string | undefined;
  projectId?: string | undefined;
  status?: readonly string[] | undefined;
}
export interface ReportRead {
  rows: ReportRow[];
  total: number;
  totals: Record<string, string> | null;
}

export interface ProcurementReportMeta {
  name: ProcurementReportName;
  /** Report key in Commercial's catalogue (snake_case). */
  key: string;
  title: string;
  definition: string;
  columns: readonly SupplyReportColumn[];
}

export const PROCUREMENT_REPORTS: readonly ProcurementReportMeta[] = [
  {
    name: 'purchase-requests',
    key: 'purchase_requests',
    title: 'Purchase requests',
    definition: 'Every purchase request with its status, requester and estimated total.',
    columns: [
      { key: 'number', label: 'Request', kind: 'link' },
      { key: 'createdOn', label: 'Created on', kind: 'date' },
      { key: 'requester', label: 'Requester', kind: 'text' },
      { key: 'project', label: 'Project', kind: 'text' },
      { key: 'requiredBy', label: 'Required by', kind: 'date' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'estimatedNpr', label: 'Estimated total (NPR)', kind: 'money' },
    ],
  },
  {
    name: 'rfqs',
    key: 'rfqs',
    title: 'Requests for quotation',
    definition:
      'Every request for quotation with its deadline, invited vendors and quotes received.',
    columns: [
      { key: 'number', label: 'RFQ', kind: 'link' },
      { key: 'request', label: 'Request', kind: 'text' },
      { key: 'deadline', label: 'Deadline', kind: 'date' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'invited', label: 'Vendors invited', kind: 'quantity' },
      { key: 'quotes', label: 'Quotes received', kind: 'quantity' },
    ],
  },
  {
    name: 'comparisons',
    key: 'rfq_comparisons',
    title: 'Quotation comparisons',
    definition: 'The recommended quotation of each request for quotation against the other quotes.',
    columns: [
      { key: 'number', label: 'RFQ', kind: 'link' },
      { key: 'recommendedVendor', label: 'Recommended vendor', kind: 'text' },
      { key: 'recommendedNpr', label: 'Recommended quote (NPR)', kind: 'money' },
      { key: 'lowestNpr', label: 'Lowest quote (NPR)', kind: 'money' },
      { key: 'highestNpr', label: 'Highest quote (NPR)', kind: 'money' },
      { key: 'quotes', label: 'Quotes', kind: 'quantity' },
      { key: 'aboveLowest', label: 'Above lowest', kind: 'percent' },
    ],
  },
  {
    name: 'purchase-orders',
    key: 'purchase_orders',
    title: 'Purchase orders',
    definition: 'Every purchase order with its vendor, total, received and remaining value.',
    columns: [
      { key: 'number', label: 'Purchase order', kind: 'link' },
      { key: 'issuedOn', label: 'Issued on', kind: 'date' },
      { key: 'vendor', label: 'Vendor', kind: 'text' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'currency', label: 'Currency', kind: 'text' },
      { key: 'orderedNpr', label: 'Total (NPR)', kind: 'money' },
      { key: 'receivedNpr', label: 'Received (NPR)', kind: 'money' },
      { key: 'remainingNpr', label: 'Remaining (NPR)', kind: 'money' },
    ],
  },
  {
    name: 'receipts',
    key: 'goods_receipts',
    title: 'Goods receipts',
    definition: 'Every goods receipt with its purchase order, date and lines.',
    columns: [
      { key: 'number', label: 'Receipt', kind: 'link' },
      { key: 'receivedOn', label: 'Received on', kind: 'date' },
      { key: 'po', label: 'Purchase order', kind: 'link' },
      { key: 'vendor', label: 'Vendor', kind: 'text' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'lines', label: 'Lines', kind: 'quantity' },
      { key: 'quantity', label: 'Quantity', kind: 'quantity' },
    ],
  },
  {
    name: 'bills',
    key: 'vendor_bills',
    title: 'Vendor bills',
    definition: 'Every vendor bill with its match result and status.',
    columns: [
      { key: 'number', label: 'Bill', kind: 'link' },
      { key: 'invoiceNo', label: 'Vendor invoice', kind: 'text' },
      { key: 'invoiceDate', label: 'Invoice date', kind: 'date' },
      { key: 'vendor', label: 'Vendor', kind: 'text' },
      { key: 'po', label: 'Purchase order', kind: 'text' },
      { key: 'match', label: 'Match result', kind: 'text' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'payableNpr', label: 'Payable (NPR)', kind: 'money' },
    ],
  },
  {
    name: 'open-commitments',
    key: 'open_commitments',
    title: 'Open commitments',
    definition: 'Value ordered and not yet received, by purchase order.',
    columns: [
      { key: 'number', label: 'Purchase order', kind: 'link' },
      { key: 'vendor', label: 'Vendor', kind: 'text' },
      { key: 'issuedOn', label: 'Issued on', kind: 'date' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'orderedNpr', label: 'Ordered (NPR)', kind: 'money' },
      { key: 'receivedNpr', label: 'Received (NPR)', kind: 'money' },
      { key: 'remainingNpr', label: 'Remaining (NPR)', kind: 'money' },
    ],
  },
  {
    name: 'vendor-performance',
    key: 'vendor_performance',
    title: 'Vendor performance',
    definition: 'On-time delivery and price difference from the estimate, by vendor.',
    columns: [
      { key: 'vendor', label: 'Vendor', kind: 'text' },
      { key: 'orders', label: 'Orders', kind: 'quantity' },
      { key: 'measured', label: 'Fully received', kind: 'quantity' },
      { key: 'onTime', label: 'On time', kind: 'quantity' },
      { key: 'onTimePercent', label: 'On-time', kind: 'percent' },
      { key: 'estimateNpr', label: 'Estimate (NPR)', kind: 'money' },
      { key: 'orderedNpr', label: 'Ordered (NPR)', kind: 'money' },
      { key: 'priceDifference', label: 'Price difference', kind: 'percent' },
    ],
  },
  {
    name: 'project-purchases',
    key: 'project_purchases',
    title: 'Purchases by project',
    definition: 'Purchase requests and orders linked to a project.',
    columns: [
      { key: 'project', label: 'Project', kind: 'text' },
      { key: 'kind', label: 'Record', kind: 'text' },
      { key: 'number', label: 'Number', kind: 'link' },
      { key: 'date', label: 'Date', kind: 'date' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'amountNpr', label: 'Amount (NPR)', kind: 'money' },
    ],
  },
];

export function reportMeta(name: ProcurementReportName): ProcurementReportMeta {
  const meta = PROCUREMENT_REPORTS.find((entry) => entry.name === name);
  if (!meta) throw new Error(`Unknown procurement report: ${name}`);
  return meta;
}

/** `partially_received` -> `Partially received`. */
export function statusText(status: string): string {
  return status === '' ? '' : status.charAt(0).toUpperCase() + status.slice(1).replaceAll('_', ' ');
}

/** 2 places, half up. */
export function money2(value: Decimal.Value): string {
  return new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

/** (part / whole) x 100 to 1 place, half up; null when whole is 0. */
export function percent1(part: Decimal.Value, whole: Decimal.Value): string | null {
  const w = new Decimal(whole);
  if (w.isZero()) return null;
  return new Decimal(part).div(w).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1);
}

/** Supply column kinds as Commercial's: quantity -> number, link -> text. */
export function toReportColumns(columns: readonly SupplyReportColumn[]): ReportColumn[] {
  return columns.map((column) => ({
    key: column.key,
    label: column.label,
    kind: column.kind === 'quantity' ? 'number' : column.kind === 'link' ? 'text' : column.kind,
  }));
}

const BOM = String.fromCodePoint(0xfeff);

/** One CSV cell, always quoted; text a spreadsheet would run as a formula gets a leading apostrophe. */
function csvCell(value: string | null | undefined): string {
  let text = value ?? '';
  if (/^[\t\r]/.test(text) || (!/^-?\d+(?:\.\d+)?$/.test(text) && /^\s*[=+@-]/.test(text)))
    text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

/** The CSV of a table: header of labels, one line per row (link columns give their text). */
export function reportCsv(
  columns: readonly SupplyReportColumn[],
  rows: readonly ReportRow[],
): string {
  const lines = [
    columns.map((column) => column.label),
    ...rows.map((row) => columns.map((column) => row[column.key] ?? '')),
  ];
  return `${BOM}${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** Throws 400 bad_request when an export would hold more than `max` rows. */
export function assertExportSize(total: number, max = PROCUREMENT_EXPORT_MAX_ROWS): void {
  if (total <= max) return;
  throw new BadRequestException({
    code: 'bad_request',
    message: 'This export has more than 10,000 rows. Narrow the dates or filters and try again.',
  });
}
