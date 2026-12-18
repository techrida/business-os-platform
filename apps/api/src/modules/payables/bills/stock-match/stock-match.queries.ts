import { POSTED_BILL_STATUSES } from '@bos/contracts';
import { receiptLines, receipts, scoped, vendorBillLines, vendorBills } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { and, asc, eq, inArray, lt, lte, ne, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../../platform/db/tx';
import type { ReceiptLot } from './stock-match.rules';

export interface ReceiptLotWithMeta extends ReceiptLot {
  poLineId: string;
  receiptNumber: string;
}

export async function loadReceiptLots(
  tx: DbTransaction,
  scope: TxScope,
  opts: {
    poLineIds?: string[];
    cutoff?: { date: string; op: 'lt' | 'lte' };
  },
): Promise<Map<string, ReceiptLotWithMeta[]>> {
  const out = new Map<string, ReceiptLotWithMeta[]>();
  if (opts.poLineIds !== undefined && opts.poLineIds.length === 0) return out;
  const cutoffCond =
    opts.cutoff === undefined
      ? []
      : [
          opts.cutoff.op === 'lt'
            ? lt(receipts.receivedAt, opts.cutoff.date)
            : lte(receipts.receivedAt, opts.cutoff.date),
        ];
  const forward = await tx
    .select({
      receiptLineId: receiptLines.id,
      poLineId: receiptLines.poLineId,
      receiptId: receipts.id,
      receiptNumber: receipts.number,
      receivedOn: receipts.receivedAt,
      quantity: receiptLines.quantity,
      stockValueNpr: receiptLines.stockValueNpr,
    })
    .from(receiptLines)
    .innerJoin(
      receipts,
      and(
        eq(receipts.tenantId, receiptLines.tenantId),
        eq(receipts.organizationId, receiptLines.organizationId),
        eq(receipts.id, receiptLines.receiptId),
      ),
    )
    .where(
      and(
        scoped(scope).where(receiptLines),
        ...(opts.poLineIds === undefined ? [] : [inArray(receiptLines.poLineId, opts.poLineIds)]),
        sql`${receiptLines.quantity} > 0`,
        eq(receiptLines.stockPosted, true),
        inArray(receipts.status, ['confirmed', 'reversed']),
        ...cutoffCond,
      ),
    )
    .orderBy(asc(receipts.receivedAt), asc(receipts.createdAt), asc(receiptLines.lineNo));
  if (forward.length === 0) return out;

  const forwardIds = forward.map((row) => row.receiptLineId);
  const reversals = await tx
    .select({
      reversesReceiptLineId: receiptLines.reversesReceiptLineId,
      quantity: receiptLines.quantity,
      stockValueNpr: receiptLines.stockValueNpr,
    })
    .from(receiptLines)
    .innerJoin(
      receipts,
      and(
        eq(receipts.tenantId, receiptLines.tenantId),
        eq(receipts.organizationId, receiptLines.organizationId),
        eq(receipts.id, receiptLines.receiptId),
      ),
    )
    .where(
      and(
        scoped(scope).where(receiptLines),
        inArray(receiptLines.reversesReceiptLineId, forwardIds),
        eq(receipts.status, 'confirmed'),
        ...cutoffCond,
      ),
    );
  const reversalByLine = new Map<string, { quantity: Dec; value: Dec }>();
  for (const row of reversals) {
    if (row.reversesReceiptLineId === null) continue;
    const prev = reversalByLine.get(row.reversesReceiptLineId) ?? {
      quantity: new Dec(0),
      value: new Dec(0),
    };
    prev.quantity = prev.quantity.plus(row.quantity);
    prev.value = prev.value.plus(row.stockValueNpr ?? '0');
    reversalByLine.set(row.reversesReceiptLineId, prev);
  }
  for (const row of forward) {
    const reversal = reversalByLine.get(row.receiptLineId);
    const netQuantity = new Dec(row.quantity).plus(reversal?.quantity ?? 0);
    if (!netQuantity.greaterThan(0)) continue;
    const netValueNpr = new Dec(row.stockValueNpr ?? '0').plus(reversal?.value ?? 0);
    const list = out.get(row.poLineId) ?? [];
    list.push({
      receiptLineId: row.receiptLineId,
      receiptId: row.receiptId,
      receiptNumber: row.receiptNumber,
      receivedOn: row.receivedOn,
      netQuantity: netQuantity.toFixed(4),
      netValueNpr: netValueNpr.toFixed(2),
      poLineId: row.poLineId,
    });
    out.set(row.poLineId, list);
  }
  return out;
}

export async function sumPostedBillLines(
  tx: DbTransaction,
  scope: TxScope,
  opts: {
    poLineId: string;
    lotIds: string[];
    field: 'quantity' | 'grniClearedNpr';
    stockMatchedOnly?: boolean;
    excludeBillId?: string;
    dateBefore?: string;
    dateFrom?: string;
    dateTo?: string;
  },
): Promise<Dec> {
  const lineCond =
    opts.lotIds.length === 0
      ? eq(vendorBillLines.poLineId, opts.poLineId)
      : sql`(${vendorBillLines.poLineId} = ${opts.poLineId} OR (${vendorBillLines.poLineId} IS NULL AND ${vendorBillLines.receiptLineId} IN (${sql.join(
          opts.lotIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})))`;
  const column =
    opts.field === 'quantity' ? vendorBillLines.quantity : vendorBillLines.grniClearedNpr;
  const rows = await tx
    .select({ value: column })
    .from(vendorBillLines)
    .innerJoin(
      vendorBills,
      and(
        eq(vendorBills.tenantId, vendorBillLines.tenantId),
        eq(vendorBills.organizationId, vendorBillLines.organizationId),
        eq(vendorBills.id, vendorBillLines.vendorBillId),
      ),
    )
    .where(
      and(
        scoped(scope).where(vendorBillLines),
        inArray(vendorBills.status, [...POSTED_BILL_STATUSES]),
        eq(vendorBills.kind, 'bill'),
        ...(opts.stockMatchedOnly ? [eq(vendorBillLines.stockMatched, true)] : []),
        lineCond,
        ...(opts.excludeBillId === undefined ? [] : [ne(vendorBills.id, opts.excludeBillId)]),
        ...(opts.dateBefore === undefined ? [] : [lt(vendorBills.invoiceDate, opts.dateBefore)]),
        ...(opts.dateFrom === undefined
          ? []
          : [sql`${vendorBills.invoiceDate} >= ${opts.dateFrom}`]),
        ...(opts.dateTo === undefined ? [] : [lte(vendorBills.invoiceDate, opts.dateTo)]),
      ),
    );
  return rows.reduce((sum, row) => (row.value === null ? sum : sum.plus(row.value)), new Dec(0));
}
