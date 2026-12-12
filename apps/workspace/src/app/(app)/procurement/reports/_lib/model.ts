import type { ProcurementReportName } from '@bos/contracts';

/**
 * What the nine procurement report screens show: the report's catalogue title and sentence, whether it offers the
 * vendor and project filters, and the statuses its status filter accepts. Plain data only, so the Server Components
 * can hand it to the client filter bar without sending a value from `@bos/contracts` into the browser bundle.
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

/** The nine reports, in hub order (`names/supply/keys.md` 12.2). */
export const REPORT_PAGES: readonly ReportPageMeta[] = [
  {
    name: 'purchase-requests',
    title: 'Purchase requests',
    definition: 'Every purchase request with its status, requester and estimated total.',
    vendor: false,
    project: true,
    statuses: [
      'draft',
      'submitted',
      'returned',
      'dept_approved',
      'sourcing',
      'commitment_pending',
      'approved',
      'po_issued',
      'closed',
      'rejected',
      'cancelled',
    ],
  },
  {
    name: 'rfqs',
    title: 'Requests for quotation',
    definition:
      'Every request for quotation with its deadline, invited vendors and quotes received.',
    vendor: true,
    project: true,
    statuses: ['open', 'closed', 'recommended', 'cancelled'],
  },
  {
    name: 'comparisons',
    title: 'Quotation comparisons',
    definition: 'The recommended quotation of each request for quotation against the other quotes.',
    vendor: true,
    project: true,
    statuses: ['open', 'closed', 'recommended', 'cancelled'],
  },
  {
    name: 'purchase-orders',
    title: 'Purchase orders',
    definition: 'Every purchase order with its vendor, total, received and remaining value.',
    vendor: true,
    project: true,
    statuses: [
      'draft',
      'issued',
      'partially_received',
      'fully_received',
      'amendment_pending',
      'closed',
      'short_closed',
      'cancelled',
    ],
  },
  {
    name: 'receipts',
    title: 'Goods receipts',
    definition: 'Every goods receipt with its purchase order, date and lines.',
    vendor: true,
    project: true,
    statuses: ['draft', 'confirmed', 'reversed', 'discarded'],
  },
  {
    name: 'bills',
    title: 'Vendor bills',
    definition: 'Every vendor bill with its match result and status.',
    vendor: true,
    project: true,
    statuses: [
      'draft',
      'matching',
      'variance',
      'exception_pending',
      'pending_approval',
      'approved',
      'partially_paid',
      'paid',
      'voided',
      'rejected',
    ],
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
