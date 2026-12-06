import { Badge } from '@/components/ui/badge';

// The status words of every stock document (names/supply/ui.md section 5), one map per kind. Server-safe: no hooks,
// so server pages of S28 to S35 render it too.

export type StockStatusKind =
  | 'serial'
  | 'delivery'
  | 'issue'
  | 'transfer'
  | 'adjustment'
  | 'count'
  | 'return'
  | 'notice'
  | 'acknowledgement';

export interface StockStatusBadgeProps {
  kind: StockStatusKind;
  status: string;
}

export const STOCK_STATUS_LABELS: Readonly<Record<StockStatusKind, Readonly<Record<string, string>>>> =
  {
    serial: {
      in_stock: 'In stock',
      reserved: 'Reserved',
      delivered: 'Delivered',
      issued: 'Issued',
      quarantine: 'Quarantine',
      scrapped: 'Scrapped',
      returned_to_vendor: 'Returned to vendor',
      removed: 'Removed',
    },
    delivery: {
      draft: 'Draft',
      reserved: 'Reserved',
      dispatched: 'Dispatched',
      delivered: 'Delivered',
      cancelled: 'Cancelled',
    },
    issue: { draft: 'Draft', posted: 'Posted', discarded: 'Discarded' },
    transfer: {
      draft: 'Draft',
      dispatched: 'In transit',
      received: 'Received',
      cancelled: 'Cancelled',
    },
    adjustment: {
      draft: 'Draft',
      pending_approval: 'Waiting for approval',
      approved: 'Approved',
      rejected: 'Rejected',
      discarded: 'Discarded',
    },
    count: {
      draft: 'Draft',
      counting: 'Counting',
      submitted: 'Submitted',
      adjusting: 'Adjustment waiting',
      closed: 'Closed',
      cancelled: 'Cancelled',
    },
    return: {
      draft: 'Draft',
      authorised: 'Authorised',
      received: 'Received',
      closed: 'Closed',
      cancelled: 'Cancelled',
      dispatched: 'Dispatched',
      settled: 'Settled',
    },
    notice: { submitted: 'Sent', received: 'Received', withdrawn: 'Withdrawn' },
    acknowledgement: {
      awaiting: 'Awaiting acknowledgement',
      acknowledged: 'Acknowledged',
      cannot_fulfil: 'Cannot fulfil',
    },
  };

const SUCCESS = new Set([
  'in_stock',
  'delivered',
  'received',
  'posted',
  'approved',
  'closed',
  'acknowledged',
  'settled',
]);
const WARNING = new Set([
  'reserved',
  'quarantine',
  'pending_approval',
  'dispatched',
  'counting',
  'submitted',
  'adjusting',
  'awaiting',
  'authorised',
]);
const ERROR = new Set(['scrapped', 'rejected', 'cannot_fulfil']);

export function stockStatusTone(status: string): 'success' | 'warning' | 'error' | 'neutral' {
  if (SUCCESS.has(status)) return 'success';
  if (WARNING.has(status)) return 'warning';
  if (ERROR.has(status)) return 'error';
  return 'neutral';
}

export function StockStatusBadge({ kind, status }: StockStatusBadgeProps) {
  return <Badge tone={stockStatusTone(status)}>{STOCK_STATUS_LABELS[kind][status] ?? status}</Badge>;
}
