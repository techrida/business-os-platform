// Words and pure helpers of the payables aging, the due list and the vendor statement. Every amount shown on these
// screens is the server's own string: nothing here adds, subtracts, converts or rounds money.
import {
  type PayablesAgingBuckets,
  type PayablesDueRowDto,
  type VendorStatementLineKind,
} from '@bos/contracts';

import { isZeroAmount } from '../../receivables/_lib/aging';
import { MAX_REQUEST_ITEMS } from '../payment-requests/model';

/** The five aging bands of the report, in its order. */
export const PAYABLE_AGING_BUCKETS = [
  'current',
  'd1_30',
  'd31_60',
  'd61_90',
  'd91_plus',
] as const satisfies readonly (keyof PayablesAgingBuckets)[];

/** A full record, so a band added to the contract is a compile error here until it is worded. */
export const PAYABLE_BUCKET_LABEL: Record<keyof PayablesAgingBuckets, string> = {
  current: 'Not yet due',
  d1_30: '1 to 30 days',
  d31_60: '31 to 60 days',
  d61_90: '61 to 90 days',
  d91_plus: 'Over 90 days',
};

export const STATEMENT_KIND_LABEL: Record<VendorStatementLineKind, string> = {
  bill: 'Bill',
  credit_note: 'Credit note',
  debit_note: 'Debit note',
  payment: 'Payment',
  advance: 'Advance',
  allocation: 'Allocation',
};

/** Why the selected rows cannot become one request, or null when they can. */
export function selectionProblem(rows: readonly PayablesDueRowDto[]): string | null {
  if (rows.length === 0) return 'Choose at least one bill.';
  if (rows.length > MAX_REQUEST_ITEMS) return `Choose at most ${MAX_REQUEST_ITEMS} bills.`;
  const vendorIds = new Set(rows.map((row) => row.vendor.id));
  const currencies = new Set(rows.map((row) => row.currency));
  if (vendorIds.size > 1 || currencies.size > 1)
    return 'Choose bills of one vendor in one currency.';
  if (rows.some((row) => row.onHold))
    return 'This vendor has no verified bank account, so its bills cannot be requested yet.';
  if (rows.some((row) => isZeroAmount(row.payable)))
    return 'A chosen bill is already fully requested.';
  return null;
}

/** The default statement period: the 90 days up to `today`. */
export function defaultStatementPeriod(today: string): { from: string; to: string } {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 90 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { from, to: today };
}
