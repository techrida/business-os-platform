// Pure payables rules (P7 unit F12): the aging report, the due rows and the vendor statement, all built from what
// the ledger reads return. Nothing here is stored and no money is added with floats: every figure comes from
// `open_items` and its allocations and is written with `moneyToString`, as the receivables rules do.
import {
  CURRENCIES,
  type Currency,
  type PayablesAgingBuckets,
  type PayablesAgingDto,
  type PayablesDueRowDto,
  type VendorStatementDto,
  type VendorStatementLineKind,
} from '@bos/contracts';
import {
  Dec,
  agingBucket,
  moneyToString,
  roundMoney,
  type AgingBucket as RuleBand,
} from '@bos/money-rules';

/** The five aging bands of this report. */
export type PayableAgingBucket = keyof PayablesAgingBuckets;

export const PAYABLE_AGING_BUCKETS = [
  'current',
  'd1_30',
  'd31_60',
  'd61_90',
  'd91_plus',
] as const satisfies readonly PayableAgingBucket[];

/**
 * The report's band of a due date: the same day bands the receivables aging uses (`agingBucket` from
 * `@bos/money-rules`), with 1-15 and 16-30 both read as "1 to 30 days" (names/finance/api.md 5.10).
 */
const BUCKET_OF_RULE: Readonly<Record<RuleBand, PayableAgingBucket>> = {
  current: 'current',
  '1-15': 'd1_30',
  '16-30': 'd1_30',
  '31-60': 'd31_60',
  '61-90': 'd61_90',
  '90+': 'd91_plus',
};

export function payableAgingBucket(dueDate: string, asOf: string): PayableAgingBucket {
  return BUCKET_OF_RULE[agingBucket(dueDate, asOf)];
}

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
  return {
    current: new Dec(0),
    d1_30: new Dec(0),
    d31_60: new Dec(0),
    d61_90: new Dec(0),
    d91_plus: new Dec(0),
  };
}

function fixedBuckets(buckets: Record<PayableAgingBucket, Dec>): PayablesAgingBuckets {
  return {
    current: moneyToString(buckets.current),
    d1_30: moneyToString(buckets.d1_30),
    d31_60: moneyToString(buckets.d31_60),
    d61_90: moneyToString(buckets.d61_90),
    d91_plus: moneyToString(buckets.d91_plus),
  };
}

function sumOfBuckets(buckets: Record<PayableAgingBucket, Dec>): Dec {
  return PAYABLE_AGING_BUCKETS.reduce((acc, bucket) => acc.plus(buckets[bucket]), new Dec(0));
}

/**
 * The NPR value of an item's open part: the item's NPR snapshot when all of it is open, else that snapshot pro rata
 * to the open part. The ledger has no revaluation rule, so the snapshot's own rate decides (choice 4).
 */
export function openNpr(amount: string, amountNpr: string, open: string): string {
  const total = new Dec(amount);
  const openAmount = new Dec(open);
  if (openAmount.eq(total)) return moneyToString(new Dec(amountNpr));
  return moneyToString(roundMoney(new Dec(amountNpr).times(openAmount).dividedBy(total)));
}

interface AgingRow {
  vendorId: string;
  vendorName: string;
  currency: Currency;
  buckets: Record<PayableAgingBucket, Dec>;
  advances: Dec;
  totalOpenNpr: Dec;
}

const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const currencyOrder = (currency: Currency) => CURRENCIES.indexOf(currency);

/**
 * The payables aging as of `asOf`: one row per vendor and currency, each open bill in its band, the vendor's
 * unapplied advances beside it, and one NPR total per band. Currencies are never added together.
 */
export function payablesAgingReport(
  credits: readonly AsOfItem[],
  debits: readonly AsOfItem[],
  asOf: string,
): PayablesAgingDto {
  const rows = new Map<string, AgingRow>();
  const totalsNpr = emptyPayableBuckets();
  const rowOf = (item: AsOfItem): AgingRow => {
    const key = `${item.vendorId}|${item.currency}`;
    let row = rows.get(key);
    if (row === undefined) {
      row = {
        vendorId: item.vendorId,
        vendorName: item.vendorName,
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
    const row = rowOf(item);
    const bucket = payableAgingBucket(item.dueDate, asOf);
    const open = new Dec(item.open);
    row.buckets[bucket] = row.buckets[bucket].plus(open);
    const npr = new Dec(openNpr(item.amount, item.amountNpr, item.open));
    row.totalOpenNpr = row.totalOpenNpr.plus(npr);
    totalsNpr[bucket] = totalsNpr[bucket].plus(npr);
  }
  for (const item of debits) {
    const row = rowOf(item);
    row.advances = row.advances.plus(new Dec(item.open));
  }
  return {
    asOf,
    rows: [...rows.values()]
      .sort(
        (x, y) =>
          cmp(x.vendorName, y.vendorName) ||
          cmp(x.vendorId, y.vendorId) ||
          currencyOrder(x.currency) - currencyOrder(y.currency),
      )
      .map((row) => ({
        vendor: { id: row.vendorId, name: row.vendorName },
        currency: row.currency,
        buckets: fixedBuckets(row.buckets),
        totalOpen: moneyToString(sumOfBuckets(row.buckets)),
        advances: moneyToString(row.advances),
        totalOpenNpr: moneyToString(row.totalOpenNpr),
      })),
    totalsNpr: fixedBuckets(totalsNpr),
  };
}

/** One due-list row of a bill's open amount: what the requesting lines already claim is subtracted, never below zero. */
export function dueRow(row: DueReadRow, claimed: string): PayablesDueRowDto {
  const outstanding = new Dec(row.open);
  const requested = new Dec(claimed);
  const payable = outstanding.minus(requested);
  return {
    openItemId: row.openItemId,
    billId: row.billId,
    billNumber: row.billNumber,
    vendor: { id: row.vendorId, name: row.vendorName },
    dueDate: row.dueDate,
    currency: row.currency,
    outstanding: moneyToString(outstanding),
    requested: moneyToString(requested),
    payable: moneyToString(payable.gt(0) ? payable : new Dec(0)),
    projectId: row.projectId,
    onHold: row.onHold,
  };
}

/**
 * The statement kind of one payable item, or null when this unit does not state it (F15 adds credit notes; the
 * allocation kind is never produced, because an allocation does not change what is owed).
 */
export function statementLineKind(input: {
  sourceType: string;
  direction: 'debit' | 'credit';
  paymentType: string | null;
}): VendorStatementLineKind | null {
  if (input.sourceType === 'vendor_bill' && input.direction === 'credit') return 'bill';
  if (input.sourceType === 'vendor_debit_note' && input.direction === 'debit') return 'debit_note';
  if (input.sourceType === 'vendor_payment') {
    // A payout reversal's offset item is a credit item: it reads as a payment too, and the two cancel out.
    if (input.direction === 'credit') return 'payment';
    return input.paymentType === 'advance' ? 'advance' : 'payment';
  }
  return null;
}

const signedAmount = (row: StatementReadRow): Dec =>
  row.direction === 'credit' ? new Dec(row.amount) : new Dec(row.amount).negated();

/**
 * One statement per currency: the opening balance (everything before `from`), the lines inside the period with a
 * running balance, the closing balance, and the vendor's open advances in that currency.
 */
export function vendorStatements(
  vendor: { id: string; name: string },
  rows: readonly StatementReadRow[],
  advances: readonly AsOfItem[],
  from: string,
  to: string,
): VendorStatementDto[] {
  const byCurrency = new Map<Currency, StatementReadRow[]>();
  for (const row of rows) {
    const list = byCurrency.get(row.currency) ?? [];
    list.push(row);
    byCurrency.set(row.currency, list);
  }
  return [...byCurrency.entries()]
    .sort(([x], [y]) => currencyOrder(x) - currencyOrder(y))
    .map(([currency, list]) => {
      const stated = list.flatMap((row) => {
        const kind = statementLineKind(row);
        return kind === null ? [] : [{ row, kind }];
      });
      const opening = stated
        .filter(({ row }) => row.documentDate < from)
        .reduce((acc, { row }) => acc.plus(signedAmount(row)), new Dec(0));
      let balance = opening;
      const lines = stated
        .filter(({ row }) => row.documentDate >= from && row.documentDate <= to)
        .map(({ row, kind }) => {
          const amount = new Dec(row.amount);
          balance = row.direction === 'credit' ? balance.plus(amount) : balance.minus(amount);
          return {
            date: row.documentDate,
            kind,
            number: kind === 'bill' || kind === 'debit_note' ? row.billNumber : row.payoutNumber,
            debit: row.direction === 'debit' ? moneyToString(amount) : '0.00',
            credit: row.direction === 'credit' ? moneyToString(amount) : '0.00',
            balance: moneyToString(balance),
          };
        });
      const advanceBalance = advances
        .filter((item) => item.currency === currency)
        .reduce((acc, item) => acc.plus(new Dec(item.open)), new Dec(0));
      return {
        vendor,
        from,
        to,
        currency,
        opening: moneyToString(opening),
        closing: moneyToString(balance),
        advanceBalance: moneyToString(advanceBalance),
        lines,
      };
    });
}
