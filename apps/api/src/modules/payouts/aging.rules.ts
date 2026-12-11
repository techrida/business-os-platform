// Pure payables rules (P7 unit F12): the aging report, the due rows and the vendor statement, all built from what
// the ledger reads return. Nothing here is stored and no money is added with floats: every figure comes from
// `open_items` and its allocations and is written with `moneyToString`, as the receivables rules do.
import {
  type Currency,
  type PayablesAgingBuckets,
  type PayablesAgingDto,
  type PayablesDueRowDto,
  type VendorStatementDto,
  type VendorStatementLineKind,
} from '@bos/contracts';
import { agingBucket } from '@bos/money-rules';
import { Dec } from '@bos/money-rules';

/** The five aging bands of this report. The rules day bands are shared with the receivables aging (see `AGING_BUCKET_OF`). */
export type PayableAgingBucket = keyof PayablesAgingBuckets;

export const PAYABLE_AGING_BUCKETS = [
  'current',
  'd1_30',
  'd31_60',
  'd61_90',
  'd91_plus',
] as const satisfies readonly PayableAgingBucket[];

export interface AsOfFilter {
  direction: 'credit' | 'debit';
  vendorId?: string;
  currency?: Currency;
  projectId?: string;
}

export interface AsOfItem {
  openItemId: string;
  vendorId: string;
  vendorName: string;
  sourceType: 'vendor_bill' | 'vendor_payment' | 'vendor_debit_note';
  currency: Currency;
  amount: string;
  amountNpr: string;
  /** Open on the as-of day: amount less every allocation created before the end of that Kathmandu day. */
  open: string;
  documentDate: string;
  /** `due_date`, else `document_date` (as `receivables.service.ts:165`). */
  dueDate: string;
}

export interface DueReadRow {
  openItemId: string;
  billId: string;
  billNumber: string;
  vendorId: string;
  vendorName: string;
  dueDate: string;
  currency: Currency;
  open: string;
  projectId: string | null;
  onHold: boolean;
}

export interface StatementReadRow {
  openItemId: string;
  sourceType: string;
  direction: 'debit' | 'credit';
  currency: Currency;
  amount: string;
  documentDate: string;
  billNumber: string | null;
  payoutNumber: string | null;
  paymentType: string | null;
}

export function emptyPayableBuckets(): Record<PayableAgingBucket, Dec> {
  throw new Error('not implemented');
}

export function openNpr(amount: string, amountNpr: string, open: string): string {
  throw new Error('not implemented');
}

export function payablesAgingReport(
  credits: readonly AsOfItem[],
  debits: readonly AsOfItem[],
  asOf: string,
): PayablesAgingDto {
  throw new Error('not implemented');
}

export function dueRow(row: DueReadRow, claimed: string): PayablesDueRowDto {
  throw new Error('not implemented');
}

export function statementLineKind(input: {
  sourceType: string;
  direction: 'debit' | 'credit';
  paymentType: string | null;
}): VendorStatementLineKind | null {
  throw new Error('not implemented');
}

export function vendorStatements(
  vendor: { id: string; name: string },
  rows: readonly StatementReadRow[],
  advances: readonly AsOfItem[],
  from: string,
  to: string,
): VendorStatementDto[] {
  throw new Error('not implemented');
}
