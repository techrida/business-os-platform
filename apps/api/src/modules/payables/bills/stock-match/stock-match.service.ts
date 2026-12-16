import { randomUUID } from 'node:crypto';

import { POSTED_BILL_STATUSES } from '@bos/contracts';
import { receiptLines, receipts, scoped, vendorBillLines, vendorBills } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Actor, DbTransaction, TxScope } from '../../../../platform/db/tx';
import { GlStockValuationService } from '../../../gl/stock-valuation/gl-stock-valuation.service';
import type { StockValuationSource } from '../../../gl/stock-valuation/stock-valuation.source';
import { StockAdjustmentsService } from '../../../inventory/adjustments/stock-adjustments.service';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../../../inventory/ports/stock-posting.port';
import { StockLedgerService } from '../../../inventory/stock/stock-ledger.service';
import { stockLineIdsOf } from './stock-match-valuation.source';

@Injectable()
export class StockMatchService implements StockValuationSource {
  constructor(
    private readonly stock: StockLedgerService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
    private readonly adjustments: StockAdjustmentsService,
    private readonly valuation: GlStockValuationService,
    private readonly audit: AuditService,
  ) {}

  /** One flag per input line: true when the line is a stock line for a bill dated invoiceDate. */
  async stockLineFlags(
    tx: DbTransaction,
    scope: TxScope,
    input: {
      invoiceDate: string;
      lines: readonly { poLineId: string | null; receiptLineId: string | null }[];
    },
  ): Promise<boolean[]> {
    const startDate = await this.valuation.postsFrom(tx, scope);
    if (startDate === null || input.invoiceDate < startDate) {
      return input.lines.map(() => false);
    }
    const receiptLineIds = input.lines.flatMap((l) =>
      l.receiptLineId === null ? [] : [l.receiptLineId],
    );
    const receiptPoLine = new Map<string, string>();
    if (receiptLineIds.length > 0) {
      const rows = await tx
        .select({ id: receiptLines.id, poLineId: receiptLines.poLineId })
        .from(receiptLines)
        .where(scoped(scope).where(receiptLines, inArray(receiptLines.id, receiptLineIds)));
      for (const row of rows) receiptPoLine.set(row.id, row.poLineId);
    }
    const poLineIds = input.lines.map((line) =>
      line.poLineId !== null
        ? line.poLineId
        : line.receiptLineId !== null
          ? (receiptPoLine.get(line.receiptLineId) ?? null)
          : null,
    );
    const unique = [...new Set(poLineIds.filter((id): id is string => id !== null))];
    if (unique.length === 0) return input.lines.map(() => false);
    const stockRows = await tx
      .selectDistinct({ poLineId: receiptLines.poLineId })
      .from(receiptLines)
      .where(
        scoped(scope).where(
          receiptLines,
          and(
            inArray(receiptLines.poLineId, unique),
            sql`${receiptLines.quantity} > 0`,
            eq(receiptLines.stockPosted, true),
          ),
        ),
      );
    const stockPoLines = new Set(stockRows.map((row) => row.poLineId));
    return poLineIds.map((poLineId) => poLineId !== null && stockPoLines.has(poLineId));
  }

  async onBillApproved(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    billId: string,
  ): Promise<void> {
    void tx;
    void scope;
    void actor;
    void billId;
    throw new Error('not implemented');
  }

  async onBillVoided(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    billId: string,
  ): Promise<void> {
    void tx;
    void scope;
    void actor;
    void billId;
    throw new Error('not implemented');
  }

  async activate(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    startDate: string,
  ): Promise<{ adjustmentId: string }> {
    void tx;
    void scope;
    void actor;
    void startDate;
    return { adjustmentId: randomUUID() };
  }

  stockBillLineIds(tx: DbTransaction, scope: TxScope, vendorBillId: string): Promise<string[]> {
    return stockLineIdsOf(tx, scope, vendorBillId);
  }

  private async poLineOf(
    tx: DbTransaction,
    scope: TxScope,
    line: { poLineId: string | null; receiptLineId: string | null },
  ): Promise<string | null> {
    if (line.poLineId !== null) return line.poLineId;
    if (line.receiptLineId === null) return null;
    const [row] = await tx
      .select({ poLineId: receiptLines.poLineId })
      .from(receiptLines)
      .where(scoped(scope).where(receiptLines, eq(receiptLines.id, line.receiptLineId)))
      .limit(1);
    return row?.poLineId ?? null;
  }

  private async lotsOf(
    tx: DbTransaction,
    scope: TxScope,
    poLineIds: string[],
    before?: string,
  ): Promise<Map<string, import('./stock-match.rules').ReceiptLot[]>> {
    const out = new Map<string, import('./stock-match.rules').ReceiptLot[]>();
    if (poLineIds.length === 0) return out;
    const beforeCond = before === undefined ? [] : [lt(receipts.receivedAt, before)];
    const forward = await tx
      .select({
        receiptLineId: receiptLines.id,
        poLineId: receiptLines.poLineId,
        receiptId: receipts.id,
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
          inArray(receiptLines.poLineId, poLineIds),
          sql`${receiptLines.quantity} > 0`,
          eq(receiptLines.stockPosted, true),
          inArray(receipts.status, ['confirmed', 'reversed']),
          ...beforeCond,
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
          ...beforeCond,
        ),
      );
    const reversalByLine = new Map<
      string,
      { quantity: Dec; value: Dec }
    >();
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
      const lot = {
        receiptLineId: row.receiptLineId,
        receiptId: row.receiptId,
        receivedOn: row.receivedOn,
        netQuantity: netQuantity.toFixed(4),
        netValueNpr: netValueNpr.toFixed(2),
      };
      const list = out.get(row.poLineId) ?? [];
      list.push(lot);
      out.set(row.poLineId, list);
    }
    return out;
  }

  private async billedQuantity(
    tx: DbTransaction,
    scope: TxScope,
    poLineId: string,
    lotIds: string[],
    filter: { excludeBillId?: string; dateBefore?: string },
  ): Promise<Dec> {
    const lineCond =
      lotIds.length === 0
        ? eq(vendorBillLines.poLineId, poLineId)
        : sql`(${vendorBillLines.poLineId} = ${poLineId} OR (${vendorBillLines.poLineId} IS NULL AND ${vendorBillLines.receiptLineId} IN (${sql.join(
            lotIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})))`;
    const rows = await tx
      .select({ quantity: vendorBillLines.quantity })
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
          lineCond,
          ...(filter.excludeBillId === undefined
            ? []
            : [ne(vendorBills.id, filter.excludeBillId)]),
          ...(filter.dateBefore === undefined
            ? []
            : [lt(vendorBills.invoiceDate, filter.dateBefore)]),
        ),
      );
    return rows.reduce((sum, row) => sum.plus(row.quantity), new Dec(0));
  }
}
