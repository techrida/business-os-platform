import {
  AGING_BUCKETS,
  CURRENCIES,
  type AgingBucket,
  type Currency,
  type PayablesAgingDto,
  type PayablesDueRowDto,
  type VendorStatementDto,
  type VendorStatementLineKind,
} from '@bos/contracts';
import { Dec, moneyToString, roundMoney } from '@bos/money-rules';
import { contractAgingBucket } from '../receivables/receivables.rules';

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

export function emptyPayableBuckets(): Record<AgingBucket, Dec> {
  return Object.fromEntries(AGING_BUCKETS.map((bucket) => [bucket, new Dec(0)])) as Record<
    AgingBucket,
    Dec
  >;
}
const strings = (b: Record<AgingBucket, Dec>) =>
  Object.fromEntries(
    AGING_BUCKETS.map((k) => [k, moneyToString(b[k])]),
  ) as PayablesAgingDto['totalsNpr'];
export function openNpr(amount: string, amountNpr: string, open: string): string {
  return moneyToString(
    new Dec(open).eq(amount)
      ? new Dec(amountNpr)
      : roundMoney(new Dec(amountNpr).times(open).dividedBy(amount)),
  );
}
export function payablesAgingReport(
  credits: readonly AsOfItem[],
  debits: readonly AsOfItem[],
  asOf: string,
): PayablesAgingDto {
  const rows = new Map<
    string,
    {
      vendor: { id: string; name: string };
      currency: Currency;
      buckets: Record<AgingBucket, Dec>;
      advances: Dec;
      totalOpenNpr: Dec;
    }
  >();
  const totals = emptyPayableBuckets();
  const rowFor = (item: AsOfItem) => {
    const key = `${item.vendorId}|${item.currency}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        vendor: { id: item.vendorId, name: item.vendorName },
        currency: item.currency,
        buckets: emptyPayableBuckets(),
        advances: new Dec(0),
        totalOpenNpr: new Dec(0),
      };
      rows.set(key, row);
    }
    return row;
  };
  for (const item of credits) {
    const row = rowFor(item),
      bucket = contractAgingBucket(item.dueDate, asOf),
      npr = new Dec(openNpr(item.amount, item.amountNpr, item.open));
    row.buckets[bucket] = row.buckets[bucket].plus(item.open);
    row.totalOpenNpr = row.totalOpenNpr.plus(npr);
    totals[bucket] = totals[bucket].plus(npr);
  }
  for (const item of debits) {
    const row = rowFor(item);
    row.advances = row.advances.plus(item.open);
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    asOf,
    rows: [...rows.values()]
      .sort(
        (a, b) =>
          cmp(a.vendor.name, b.vendor.name) ||
          cmp(a.vendor.id, b.vendor.id) ||
          CURRENCIES.indexOf(a.currency) - CURRENCIES.indexOf(b.currency),
      )
      .map((r) => ({
        vendor: r.vendor,
        currency: r.currency,
        buckets: strings(r.buckets),
        totalOpen: moneyToString(
          AGING_BUCKETS.reduce((sum, b) => sum.plus(r.buckets[b]), new Dec(0)),
        ),
        advances: moneyToString(r.advances),
        totalOpenNpr: moneyToString(r.totalOpenNpr),
      })),
    totalsNpr: strings(totals),
  };
}
export function dueRow(row: DueReadRow, claimed: string): PayablesDueRowDto {
  return {
    openItemId: row.openItemId,
    billId: row.billId,
    billNumber: row.billNumber,
    vendor: { id: row.vendorId, name: row.vendorName },
    dueDate: row.dueDate,
    currency: row.currency,
    outstanding: moneyToString(new Dec(row.open)),
    requested: moneyToString(new Dec(claimed)),
    payable: moneyToString(Dec.max(0, new Dec(row.open).minus(claimed))),
    projectId: row.projectId,
    onHold: row.onHold,
  };
}
export function statementLineKind(input: {
  sourceType: string;
  direction: 'debit' | 'credit';
  paymentType: string | null;
}): VendorStatementLineKind | null {
  if (input.sourceType === 'vendor_bill' && input.direction === 'credit') return 'bill';
  if (input.sourceType === 'vendor_debit_note' && input.direction === 'debit') return 'debit_note';
  if (input.sourceType === 'vendor_payment')
    return input.direction === 'debit' && input.paymentType === 'advance' ? 'advance' : 'payment';
  return null;
}
export function vendorStatements(
  vendor: { id: string; name: string },
  rows: readonly StatementReadRow[],
  advances: readonly AsOfItem[],
  from: string,
  to: string,
): VendorStatementDto[] {
  return CURRENCIES.flatMap((currency) => {
    const entries = rows.filter(
      (r) => r.currency === currency && r.documentDate <= to && statementLineKind(r) !== null,
    );
    if (entries.length === 0) return [];
    const signed = (r: StatementReadRow) =>
      new Dec(r.amount).times(r.direction === 'credit' ? 1 : -1);
    const opening = entries
      .filter((r) => r.documentDate < from)
      .reduce((sum, r) => sum.plus(signed(r)), new Dec(0));
    let balance = opening;
    const lines = entries
      .filter((r) => r.documentDate >= from)
      .map((r) => {
        const kind = statementLineKind(r)!;
        balance = balance.plus(signed(r));
        return {
          date: r.documentDate,
          kind,
          number: kind === 'bill' || kind === 'debit_note' ? r.billNumber : r.payoutNumber,
          debit: r.direction === 'debit' ? moneyToString(new Dec(r.amount)) : '0.00',
          credit: r.direction === 'credit' ? moneyToString(new Dec(r.amount)) : '0.00',
          balance: moneyToString(balance),
        };
      });
    return [
      {
        vendor,
        from,
        to,
        currency,
        opening: moneyToString(opening),
        closing: moneyToString(balance),
        advanceBalance: moneyToString(
          advances
            .filter((r) => r.currency === currency)
            .reduce((sum, r) => sum.plus(r.open), new Dec(0)),
        ),
        lines,
      },
    ];
  });
}
