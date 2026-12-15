import type { AdvanceLedgerEntryKind, TravelAdvanceStatus } from '@bos/contracts';

import type { ExpenseBadgeTone } from './expenses';

export const TRAVEL_ADVANCE_STATUS_LABELS: Readonly<Record<TravelAdvanceStatus, string>> = {
  draft: 'Draft',
  submitted: 'Waiting for approval',
  returned: 'Returned',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  approved: 'Approved',
  disbursed: 'Paid out',
  settled: 'Settled',
};

export const TRAVEL_ADVANCE_STATUS_TONES: Readonly<Record<TravelAdvanceStatus, ExpenseBadgeTone>> =
  {
    draft: 'neutral',
    submitted: 'info',
    returned: 'warning',
    rejected: 'error',
    cancelled: 'neutral',
    approved: 'info',
    disbursed: 'warning',
    settled: 'success',
  };

export const ADVANCE_ENTRY_KIND_LABELS: Readonly<Record<AdvanceLedgerEntryKind, string>> = {
  disbursed: 'Paid out',
  claim_applied: 'Claim applied',
  refund_received: 'Refund received',
  payroll_recovered: 'Recovered through payroll',
  written_off: 'Written off',
};

export const ADVANCE_HANDOFF_WAIT_LABELS: Readonly<
  Record<'advance_disbursement' | 'advance_refund_due' | 'advance_payroll_recovery', string>
> = {
  advance_disbursement: 'Waiting for Finance to pay out',
  advance_refund_due: 'Refund requested',
  advance_payroll_recovery: 'Sent to payroll recovery',
};

export const ADVANCE_AGING_BUCKETS = ['current', '1-15', '16-30', '31-60', '61-90', '90+'] as const;

export const ADVANCE_AGING_LABELS: Readonly<
  Record<(typeof ADVANCE_AGING_BUCKETS)[number], string>
> = {
  current: 'Not due',
  '1-15': '1 to 15 days',
  '16-30': '16 to 30 days',
  '31-60': '31 to 60 days',
  '61-90': '61 to 90 days',
  '90+': 'Over 90 days',
};

export const ADVANCES_NOT_SET_UP =
  'Advances are not set up yet. Ask Finance to set the settlement period.';
