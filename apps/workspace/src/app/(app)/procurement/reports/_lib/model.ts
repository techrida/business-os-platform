import 'server-only';

import {
  BILL_STATUSES,
  PO_STATUSES,
  PR_STATUSES,
  RECEIPT_STATUSES,
  RFQ_STATUSES,
  type ProcurementReportName,
} from '@bos/contracts';

/**
 * What the nine procurement report screens show: the report's catalogue title and sentence, whether it offers the
 * vendor and project filters, and the statuses its status filter accepts. Server-only so Server Components hand plain
 * serialized options to the client filter bar.
 */
export interface ReportPageMeta {
  name: ProcurementReportName;
  title: string;
  definition: string;
  /** The vendor filter applies to this report. */
  vendor: boolean;
  /** The project filter applies to this report. */
  project: boolean;
  statuses: readonly string[];
}

const REPORT_BILL_STATUSES = BILL_STATUSES.filter((status) => status !== 'discarded');

/** The nine reports, in hub order (`names/supply/keys.md` 12.2). */
export const REPORT_PAGES: readonly ReportPageMeta[] = [
  {
    name: 'purchase-requests',
    title: 'Purchase requests',
    definition: 'Every purchase request with its status, requester and estimated total.',
    vendor: false,
    project: true,
    statuses: PR_STATUSES,
  },
  {
    name: 'rfqs',
    title: 'Requests for quotation',
    definition:
      'Every request for quotation with its deadline, invited vendors and quotes received.',
    vendor: true,
    project: true,
    statuses: RFQ_STATUSES,
  },
  {
    name: 'comparisons',
    title: 'Quotation comparisons',
    definition: 'The recommended quotation of each request for quotation against the other quotes.',
    vendor: true,
    project: true,
    statuses: RFQ_STATUSES,
  },
  {
    name: 'purchase-orders',
    title: 'Purchase orders',
    definition: 'Every purchase order with its vendor, total, received and remaining value.',
    vendor: true,
    project: true,
    statuses: PO_STATUSES,
  },
  {
    name: 'receipts',
    title: 'Goods receipts',
    definition: 'Every goods receipt with its purchase order, date and lines.',
    vendor: true,
    project: true,
    statuses: RECEIPT_STATUSES,
  },
  {
    name: 'bills',
    title: 'Vendor bills',
    definition: 'Every vendor bill with its match result and status.',
    vendor: true,
    project: true,
    statuses: REPORT_BILL_STATUSES,
  },
  {
    name: 'open-commitments',
    title: 'Open commitments',
    definition: 'Value ordered and not yet received, by purchase order.',
    vendor: true,
    project: true,
    statuses: ['issued', 'partially_received', 'amendment_pending'],
  },
  {
    name: 'vendor-performance',
    title: 'Vendor performance',
    definition: 'On-time delivery and price difference from the estimate, by vendor.',
    vendor: true,
    project: false,
    statuses: [],
  },
  {
    name: 'project-purchases',
    title: 'Purchases by project',
    definition: 'Purchase requests and orders linked to a project.',
    vendor: false,
    project: true,
    statuses: [],
  },
];

/** The report a route name names, or undefined for a name no report has. */
export function reportPageOf(name: string): ReportPageMeta | undefined {
  return REPORT_PAGES.find((page) => page.name === name);
}

/** A stored status as the report cells and the status filter show it: `partially_received` -> `Partially received`. */
export function statusLabel(status: string): string {
  return status === ''
    ? ''
    : status.slice(0, 1).toUpperCase() + status.slice(1).replaceAll('_', ' ');
}
