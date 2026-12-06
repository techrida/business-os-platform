// Words and card looks for the aging buckets, and one text test for zero. The buckets themselves
// and every amount come from the server: nothing here adds, subtracts or converts money.
import {
  AGING_GROUP_BY,
  type AgingBucket,
  type AgingGroupBy,
  CURRENCIES,
  DEFAULT_ROWS,
  ROWS_OPTIONS,
} from '@bos/contracts';

import type { IconName } from '@/components/ui/icon';

/** A full record, so a bucket added to the contract is a compile error here until it is worded. */
export const BUCKET_LABEL: Record<AgingBucket, string> = {
  current: 'Current',
  d1_15: '1-15 days',
  d16_30: '16-30 days',
  d31_60: '31-60 days',
  d61_90: '61-90 days',
  d91_plus: 'Over 90 days',
};

export interface BucketCard {
  icon: IconName;
  tone: 'success' | 'warning' | 'error';
}

/** How each bucket's card reads: older money is drawn more urgently. A full record, as above. */
export const BUCKET_CARD: Record<AgingBucket, BucketCard> = {
  current: { icon: 'check-circle', tone: 'success' },
  d1_15: { icon: 'calendar-days', tone: 'warning' },
  d16_30: { icon: 'calendar-days', tone: 'warning' },
  d31_60: { icon: 'calendar-days', tone: 'warning' },
  d61_90: { icon: 'alert-triangle', tone: 'error' },
  d91_plus: { icon: 'alert-triangle', tone: 'error' },
};

/**
 * True when a decimal string is zero. Read from the text, not through `Number`, so a value is never
 * turned into a float: it only decides whether a cell is drawn quietly.
 */
export function isZeroAmount(amount: string): boolean {
  return /^-?0+(\.0+)?$/.test(amount);
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The aging page's URL params (`readList`): invalid values are dropped, never an error. */
export const AGING_LIST_SPEC = {
  single: {
    groupBy: AGING_GROUP_BY,
    customer: GUID,
    currency: CURRENCIES,
    asOf: /^\d{4}-\d{2}-\d{2}$/,
  },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

export const GROUP_BY_LABEL: Record<AgingGroupBy, string> = {
  customer: 'Customer',
  project: 'Project',
  currency: 'Currency',
};

export const NO_PROJECT = 'No project';
export const HOLD_LABEL = 'Disputed / on hold';
