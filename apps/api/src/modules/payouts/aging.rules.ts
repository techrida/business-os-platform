import type { AgingBucket, Currency, PayablesAgingDto, PayablesDueRowDto, VendorStatementDto, VendorStatementLineKind } from '@bos/contracts';
import type { Dec } from '@bos/money-rules';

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

export function emptyPayableBuckets(): Record<AgingBucket, Dec> { throw new Error("not implemented"); }
export function openNpr(amount: string, amountNpr: string, open: string): string { throw new Error("not implemented"); }
export function payablesAgingReport(
  credits: readonly AsOfItem[],
  debits: readonly AsOfItem[],
  asOf: string,
): PayablesAgingDto { throw new Error("not implemented"); }
export function dueRow(row: DueReadRow, claimed: string): PayablesDueRowDto { throw new Error("not implemented"); }
export function statementLineKind(input: {
  sourceType: string { throw new Error("not implemented"); }
  direction: 'debit' | 'credit';
  paymentType: string | null;
}): VendorStatementLineKind | null;
export function vendorStatements(
  vendor: { id: string { throw new Error("not implemented"); } name: string },
  rows: readonly StatementReadRow[],
  advances: readonly AsOfItem[],
  from: string,
  to: string,
): VendorStatementDto[];

