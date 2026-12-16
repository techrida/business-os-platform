import {
  POSTED_BILL_STATUSES,
  SUPPLY_BILL_VARIANCE_POSTED,
  SUPPLY_BILL_VARIANCE_REVERSED,
  type PostingComponent,
  type PostingEventV2,
  type StockAdjustmentLineBody,
} from '@bos/contracts';
import {
  catalogItems,
  purchaseOrderLines,
  receiptLines,
  receipts,
  scoped,
  stockMovements,
  stockSerials,
  taxCodes,
  vendorBillLines,
  vendorBills,
  warehouses,
} from '@bos/db';
import { allocateLargestRemainder, Dec } from '@bos/money-rules';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Actor, DbTransaction, TxScope } from '../../../../platform/db/tx';
import { billComponentAmounts, type BillLineInput } from '../../../gl/loaders/bill-npr';
import { GlStockValuationService } from '../../../gl/stock-valuation/gl-stock-valuation.service';
import type { StockValuationSource } from '../../../gl/stock-valuation/stock-valuation.source';
import { StockAdjustmentsService } from '../../../inventory/adjustments/stock-adjustments.service';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../../../inventory/ports/stock-posting.port';
import { StockLedgerService } from '../../../inventory/stock/stock-ledger.service';
import { BILL_AUDIT_ENTITY } from '../vendor-bill.rules';
import { stockLineIdsOf } from './stock-match-valuation.source';
import {
  activationLotSplit,
  allocateOnHand,
  fillLots,
  lineVariance,
  varianceComponents,
  type ReceiptLot,
  type VarianceLineInput,
} from './stock-match.rules';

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
    const [bill] = await tx
      .select()
      .from(vendorBills)
      .where(scoped(scope).where(vendorBills, eq(vendorBills.id, billId)))
      .limit(1);
    if (bill === undefined || bill.kind !== 'bill') return;

    const lines = await tx
      .select()
      .from(vendorBillLines)
      .where(scoped(scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, billId)))
      .orderBy(asc(vendorBillLines.lineNo));
    const flags = await this.stockLineFlags(tx, scope, {
      invoiceDate: bill.invoiceDate,
      lines: lines.map((l) => ({ poLineId: l.poLineId, receiptLineId: l.receiptLineId })),
    });
    const localLines = lines.map((line, i) => {
      if (flags[i] === true && !line.stockMatched) {
        return { ...line, stockMatched: true };
      }
      return line;
    });
    for (let i = 0; i < lines.length; i += 1) {
      if (flags[i] === true && !lines[i]!.stockMatched) {
        await tx
          .update(vendorBillLines)
          .set({ stockMatched: true, updatedAt: new Date() })
          .where(scoped(scope).where(vendorBillLines, eq(vendorBillLines.id, lines[i]!.id)));
      }
    }
    const stockLines = localLines.filter((l) => l.stockMatched && l.grniClearedNpr === null);
    if (stockLines.length === 0) return;

    const poByLine = new Map<string, string>();
    for (const line of stockLines) {
      const po = await this.poLineOf(tx, scope, line);
      if (po === null) throw new Error(`stock line ${line.id} has no item`);
      poByLine.set(line.id, po);
    }
    const poLineIds = [...new Set(poByLine.values())];
    await tx
      .select({ id: purchaseOrderLines.id })
      .from(purchaseOrderLines)
      .where(scoped(scope).where(purchaseOrderLines, inArray(purchaseOrderLines.id, poLineIds)))
      .orderBy(asc(purchaseOrderLines.id))
      .for('update');

    const items = new Map<
      string,
      { itemId: string; tracking: 'none' | 'serial' | 'batch'; categoryId: string | null; code: string }
    >();
    if (poLineIds.length > 0) {
      const rows = await tx
        .select({
          id: purchaseOrderLines.id,
          itemId: purchaseOrderLines.itemId,
          tracking: catalogItems.tracking,
          categoryId: catalogItems.categoryId,
          code: catalogItems.code,
        })
        .from(purchaseOrderLines)
        .leftJoin(
          catalogItems,
          and(
            eq(catalogItems.tenantId, purchaseOrderLines.tenantId),
            eq(catalogItems.id, purchaseOrderLines.itemId),
          ),
        )
        .where(scoped(scope).where(purchaseOrderLines, inArray(purchaseOrderLines.id, poLineIds)));
      for (const row of rows) {
        if (row.itemId === null || row.tracking === null || row.code === null) continue;
        items.set(row.id, {
          itemId: row.itemId,
          tracking: row.tracking,
          categoryId: row.categoryId,
          code: row.code,
        });
      }
    }
    for (const line of stockLines) {
      const po = poByLine.get(line.id)!;
      const item = items.get(po);
      if (item === undefined) throw new Error(`stock line ${line.id} has no item`);
    }

    const lots = await this.lotsOf(tx, scope, poLineIds);
    const costs = await this.lineCosts(tx, scope, bill);
    const itemIds = [...new Set([...items.values()].map((item) => item.itemId))];
    const pools = new Map(
      (await this.stock.coverage(tx, scope, itemIds)).map((c) => [
        c.itemId,
        { onHand: new Dec(c.onHand), poolValueNpr: new Dec(c.poolValueNpr) },
      ]),
    );
    const seenOnPoLine = new Map<string, Dec>();
    const revalueLines: {
      sourceLineId: string;
      itemId: string;
      deltaNpr: string;
      serialDeltas?: { serialId: string; deltaNpr: string }[];
    }[] = [];
    const kept: VarianceLineInput[] = [];
    let totalCleared = new Dec(0);
    let totalToStock = new Dec(0);
    let totalToPpv = new Dec(0);

    for (const line of stockLines) {
      const po = poByLine.get(line.id)!;
      const item = items.get(po)!;
      const itemLots = lots.get(po) ?? [];
      const qty = new Dec(line.quantity);
      const seen = seenOnPoLine.get(po) ?? new Dec(0);
      const lotIds = itemLots.map((lot) => lot.receiptLineId);
      const billed = await this.billedQuantity(tx, scope, po, lotIds, {
        excludeBillId: bill.id,
      });
      const already = billed.plus(seen);
      seenOnPoLine.set(po, seen.plus(qty));
      const { parts } = fillLots(itemLots, already, qty);
      const cleared = parts.reduce((sum, part) => sum.plus(part.valueNpr), new Dec(0));
      const pool = pools.get(item.itemId) ?? { onHand: new Dec(0), poolValueNpr: new Dec(0) };
      let serialUnits: { id: string }[] = [];
      let covered: Dec;
      if (item.tracking === 'serial') {
        serialUnits =
          lotIds.length === 0
            ? []
            : await tx
                .select({ id: stockSerials.id })
                .from(stockSerials)
                .where(
                  scoped(scope).where(
                    stockSerials,
                    and(
                      eq(stockSerials.itemId, item.itemId),
                      inArray(stockSerials.receiptLineId, lotIds),
                      inArray(stockSerials.status, ['in_stock', 'reserved', 'quarantine']),
                    ),
                  ),
                )
                .orderBy(asc(stockSerials.id));
        const unitCount = Math.min(Number(qty.toFixed()), serialUnits.length);
        serialUnits = serialUnits.slice(0, unitCount);
        covered = new Dec(unitCount);
      } else {
        covered = Dec.min(qty, pool.onHand);
      }
      const v = lineVariance({
        expenseNpr: costs.get(line.id)!,
        grniClearedNpr: cleared,
        billedQuantity: qty,
        coveredQuantity: covered,
        poolValueNpr: pool.poolValueNpr,
      });
      if (!v.toStockNpr.isZero()) {
        let serialDeltas: { serialId: string; deltaNpr: string }[] | undefined;
        if (item.tracking === 'serial') {
          const shares = allocateLargestRemainder(
            v.toStockNpr.abs(),
            serialUnits.map(() => new Dec(1)),
          );
          serialDeltas = serialUnits.map((unit, i) => {
            const share = shares[i] ?? new Dec(0);
            return {
              serialId: unit.id,
              deltaNpr: (v.toStockNpr.isNegative() ? share.negated() : share).toFixed(2),
            };
          });
        }
        revalueLines.push({
          sourceLineId: line.id,
          itemId: item.itemId,
          deltaNpr: v.toStockNpr.toFixed(2),
          ...(serialDeltas === undefined ? {} : { serialDeltas }),
        });
        pool.poolValueNpr = pool.poolValueNpr.plus(v.toStockNpr);
        pools.set(item.itemId, pool);
      }
      await tx
        .update(vendorBillLines)
        .set({
          grniClearedNpr: cleared.toFixed(2),
          varianceToStockNpr: v.toStockNpr.toFixed(2),
          varianceToPpvNpr: v.toPpvNpr.toFixed(2),
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(vendorBillLines, eq(vendorBillLines.id, line.id)));
      if (item.categoryId === null) throw new Error(`stock line ${line.id} has no item category`);
      kept.push({
        categoryId: item.categoryId,
        projectId: line.projectId,
        toStockNpr: v.toStockNpr,
        toPpvNpr: v.toPpvNpr,
      });
      totalCleared = totalCleared.plus(cleared);
      totalToStock = totalToStock.plus(v.toStockNpr);
      totalToPpv = totalToPpv.plus(v.toPpvNpr);
    }

    if (revalueLines.length > 0) {
      await this.stock.revalue(
        tx,
        scope,
        actor,
        { sourceType: 'vendor_bill', sourceId: bill.id, occurredOn: bill.invoiceDate },
        revalueLines,
      );
    }
    const components = varianceComponents(kept, bill.currency, bill.fxRate);
    if (components.length > 0) {
      await this.posting.post(tx, scope, actor, this.varianceEvent(bill, components));
    }
    await this.audit.record(tx, {
      action: 'payables.bill.stock_matched',
      entityType: BILL_AUDIT_ENTITY,
      entityId: bill.id,
      after: { stockLines: stockLines.length, grniClearedNpr: totalCleared.toFixed(2) },
      meta: {
        varianceToStockNpr: totalToStock.toFixed(2),
        varianceToPpvNpr: totalToPpv.toFixed(2),
      },
    });
  }

  async onBillVoided(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    billId: string,
  ): Promise<void> {
    const lines = await tx
      .select()
      .from(vendorBillLines)
      .where(scoped(scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, billId)))
      .orderBy(asc(vendorBillLines.lineNo));
    const stockLines = lines.filter((l) => l.stockMatched && l.grniClearedNpr !== null);
    if (stockLines.length === 0) return;
    const [bill] = await tx
      .select()
      .from(vendorBills)
      .where(scoped(scope).where(vendorBills, eq(vendorBills.id, billId)))
      .limit(1);
    if (bill === undefined) return;
    const originals = await tx
      .select()
      .from(stockMovements)
      .where(
        scoped(scope).where(
          stockMovements,
          and(
            eq(stockMovements.sourceType, 'vendor_bill'),
            eq(stockMovements.sourceId, billId),
            eq(stockMovements.movementType, 'revaluation'),
            isNull(stockMovements.reversesMovementId),
          ),
        ),
      )
      .orderBy(asc(stockMovements.sourceLineId));
    const itemIds = [...new Set(originals.map((m) => m.itemId))];
    const pools = new Map(
      (await this.stock.coverage(tx, scope, itemIds)).map((c) => [
        c.itemId,
        { onHand: new Dec(c.onHand), poolValueNpr: new Dec(c.poolValueNpr) },
      ]),
    );
    const trackingById = new Map<string, 'none' | 'serial' | 'batch'>();
    if (itemIds.length > 0) {
      const itemRows = await tx
        .select({ id: catalogItems.id, tracking: catalogItems.tracking })
        .from(catalogItems)
        .where(and(eq(catalogItems.tenantId, scope.tenantId), inArray(catalogItems.id, itemIds)));
      for (const row of itemRows) trackingById.set(row.id, row.tracking);
    }
    const lineById = new Map(lines.map((line) => [line.id, line]));
    const lotsByLine = new Map<string, string[]>();
    for (const line of stockLines) {
      if (trackingById.get(originals.find((m) => m.sourceLineId === line.id)?.itemId ?? '') !== 'serial') {
        continue;
      }
      const po = await this.poLineOf(tx, scope, line);
      if (po === null) {
        lotsByLine.set(line.id, []);
        continue;
      }
      const lots = await this.lotsOf(tx, scope, [po]);
      lotsByLine.set(
        line.id,
        (lots.get(po) ?? []).map((lot) => lot.receiptLineId),
      );
    }
    const message =
      'The price difference of this bill went into stock that has since left. Ask Finance to correct the stock value with an adjustment before voiding.';
    const conflict = () => new ConflictException({ code: 'conflict', message });
    const linesToPost: {
      sourceLineId: string;
      itemId: string;
      deltaNpr: string;
      reversesMovementId: string;
      serialDeltas?: { serialId: string; deltaNpr: string }[];
    }[] = [];
    for (const original of originals) {
      const delta = new Dec(original.valueNpr).negated();
      const pool = pools.get(original.itemId) ?? {
        onHand: new Dec(0),
        poolValueNpr: new Dec(0),
      };
      if (!pool.onHand.greaterThan(0) || pool.poolValueNpr.plus(delta).isNegative()) {
        throw conflict();
      }
      let serialDeltas: { serialId: string; deltaNpr: string }[] | undefined;
      if (trackingById.get(original.itemId) === 'serial') {
        const line = lineById.get(original.sourceLineId);
        const lotIds = line === undefined ? [] : (lotsByLine.get(line.id) ?? []);
        const units =
          lotIds.length === 0
            ? []
            : await tx
                .select({ id: stockSerials.id })
                .from(stockSerials)
                .where(
                  scoped(scope).where(
                    stockSerials,
                    and(
                      eq(stockSerials.itemId, original.itemId),
                      inArray(stockSerials.receiptLineId, lotIds),
                      inArray(stockSerials.status, ['in_stock', 'reserved', 'quarantine']),
                    ),
                  ),
                )
                .orderBy(asc(stockSerials.id));
        if (units.length === 0) throw conflict();
        const shares = allocateLargestRemainder(
          delta.abs(),
          units.map(() => new Dec(1)),
        );
        serialDeltas = units.map((unit, i) => {
          const share = shares[i] ?? new Dec(0);
          return {
            serialId: unit.id,
            deltaNpr: (delta.isNegative() ? share.negated() : share).toFixed(2),
          };
        });
      }
      linesToPost.push({
        sourceLineId: original.sourceLineId,
        itemId: original.itemId,
        deltaNpr: delta.toFixed(2),
        reversesMovementId: original.id,
        ...(serialDeltas === undefined ? {} : { serialDeltas }),
      });
      pool.poolValueNpr = pool.poolValueNpr.plus(delta);
      pools.set(original.itemId, pool);
    }
    if (linesToPost.length > 0) {
      await this.stock.revalue(
        tx,
        scope,
        actor,
        { sourceType: 'vendor_bill', sourceId: billId, occurredOn: bill.invoiceDate },
        linesToPost,
      );
    }
    const hasVariance = stockLines.some(
      (line) =>
        !new Dec(line.varianceToStockNpr ?? '0').isZero() ||
        !new Dec(line.varianceToPpvNpr ?? '0').isZero(),
    );
    if (hasVariance) {
      await this.posting.post(tx, scope, actor, {
        eventType: SUPPLY_BILL_VARIANCE_REVERSED,
        sourceType: 'vendor_bill',
        sourceId: billId,
        accountingDate: bill.invoiceDate,
        documentDate: bill.invoiceDate,
        documentNumber: bill.number ?? '',
        currency: bill.currency,
        fxRate: bill.currency === 'NPR' ? '1' : bill.fxRate,
        ...(bill.currency === 'NPR' ? {} : { fxSource: bill.fxSource, fxDate: bill.fxDate }),
        party: { kind: 'vendor', id: bill.vendorId },
        components: [],
        reverses: {
          sourceType: 'vendor_bill',
          sourceId: billId,
          eventType: SUPPLY_BILL_VARIANCE_POSTED,
        },
      });
    }
  }

  async activate(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    startDate: string,
  ): Promise<{ adjustmentId: string }> {
    const [warehouse] = await tx
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(scoped(scope).where(warehouses, eq(warehouses.status, 'active')))
      .orderBy(sql`lower(${warehouses.code})`)
      .limit(1);
    if (warehouse === undefined) {
      throw new ConflictException({
        code: 'conflict',
        message: 'Add a warehouse before starting stock valuation.',
      });
    }

    const movementRows = await tx
      .select({
        itemId: stockMovements.itemId,
        quantity: sql<string>`sum(${stockMovements.quantity})::text`,
        valueNpr: sql<string>`sum(${stockMovements.valueNpr})::text`,
      })
      .from(stockMovements)
      .where(
        scoped(scope).where(stockMovements, lt(stockMovements.occurredOn, startDate)),
      )
      .groupBy(stockMovements.itemId);
    const onHand = new Map<string, { quantity: Dec; valueNpr: Dec }>();
    for (const row of movementRows) {
      onHand.set(row.itemId, {
        quantity: new Dec(row.quantity),
        valueNpr: new Dec(row.valueNpr),
      });
    }

    const stockPostedLines = await tx
      .selectDistinct({ poLineId: receiptLines.poLineId })
      .from(receiptLines)
      .where(
        scoped(scope).where(
          receiptLines,
          and(
            sql`${receiptLines.quantity} > 0`,
            eq(receiptLines.stockPosted, true),
          ),
        ),
      );
    const candidatePoLines = stockPostedLines.map((row) => row.poLineId);
    const lotsBefore = await this.lotsOf(tx, scope, candidatePoLines, startDate);
    const poLineIds = [...lotsBefore.keys()];
    const poItem = new Map<string, string>();
    if (poLineIds.length > 0) {
      const poRows = await tx
        .select({ id: purchaseOrderLines.id, itemId: purchaseOrderLines.itemId })
        .from(purchaseOrderLines)
        .where(scoped(scope).where(purchaseOrderLines, inArray(purchaseOrderLines.id, poLineIds)));
      for (const row of poRows) {
        if (row.itemId !== null) poItem.set(row.id, row.itemId);
      }
    }
    const itemLots = new Map<string, { poLineId: string; lot: ReceiptLot }[]>();
    for (const [poLineId, lots] of lotsBefore) {
      const itemId = poItem.get(poLineId);
      if (itemId === undefined) continue;
      const list = itemLots.get(itemId) ?? [];
      for (const lot of lots) list.push({ poLineId, lot });
      itemLots.set(itemId, list);
    }
    for (const list of itemLots.values()) {
      list.sort((a, b) =>
        a.lot.receivedOn < b.lot.receivedOn ? -1 : a.lot.receivedOn > b.lot.receivedOn ? 1 : 0,
      );
    }

    const itemIds = new Set<string>();
    for (const [itemId, hand] of onHand) {
      if (hand.quantity.greaterThan(0) || hand.valueNpr.greaterThan(0)) itemIds.add(itemId);
    }
    for (const itemId of itemLots.keys()) itemIds.add(itemId);
    if (itemIds.size === 0) {
      const { id } = await this.adjustments.createFromSource(tx, scope, actor, {
        source: 'activation',
        sourceId: null,
        reasonCode: 'opening_balance',
        warehouseId: warehouse.id,
        note: `Stock valuation start on ${startDate}`,
        occurredOn: startDate,
        evidenceDocumentIds: [],
        sodUserIds: [],
        lines: [],
        submit: false,
      });
      await this.audit.record(tx, {
        action: 'inventory.stock.valuation_started',
        entityType: 'stock_adjustments',
        entityId: id,
        after: { startDate, lineCount: 0, totalValueNpr: '0.00' },
      });
      return { adjustmentId: id };
    }
    const catalogRows = await tx
      .select({ id: catalogItems.id, code: catalogItems.code })
      .from(catalogItems)
      .where(
        and(
          eq(catalogItems.tenantId, scope.tenantId),
          inArray(catalogItems.id, [...itemIds]),
        ),
      )
      .orderBy(sql`lower(${catalogItems.code})`);
    const codeOfItem = new Map(catalogRows.map((row) => [row.id, row.code]));

    const billedByPoLot = new Map<string, Map<string, Dec>>();
    const accountByPoLine = new Map<string, string | null>();
    for (const poLineId of poLineIds) {
      const lots = (lotsBefore.get(poLineId) ?? []).map((lot) => lot.receiptLineId);
      const billed = await this.billedQuantity(tx, scope, poLineId, lots, {
        dateBefore: startDate,
      });
      const parts = fillLots(lotsBefore.get(poLineId) ?? [], new Dec(0), billed).parts;
      billedByPoLot.set(
        poLineId,
        new Map(parts.map((part) => [part.receiptLineId, part.quantity])),
      );
      accountByPoLine.set(
        poLineId,
        await this.newestAccount(tx, scope, { poLineId, dateBefore: startDate }),
      );
    }
    const itemFallbackAccount = new Map<string, string | null>();

    const lines: StockAdjustmentLineBody[] = [];
    let totalValue = new Dec(0);
    const orderedItemIds = [...itemIds].sort((a, b) => {
      const ca = codeOfItem.get(a) ?? '';
      const cb = codeOfItem.get(b) ?? '';
      return ca < cb ? -1 : ca > cb ? 1 : 0;
    });
    for (const itemId of orderedItemIds) {
      const code = codeOfItem.get(itemId) ?? itemId;
      const hand = onHand.get(itemId) ?? { quantity: new Dec(0), valueNpr: new Dec(0) };
      const lots = itemLots.get(itemId) ?? [];
      const { inStock } = allocateOnHand(
        lots.map((entry) => entry.lot),
        hand.quantity,
      );
      const case1 = new Map<string, Dec>();
      const case1Contribs: { account: string | null; amount: Dec }[] = [];
      let sumCase1Nonnull = new Dec(0);
      let sumCase3 = new Dec(0);
      const case4 = new Map<string, Dec>();
      let fallbackResolved = false;
      for (let i = 0; i < lots.length; i += 1) {
        const entry = lots[i]!;
        const billed = billedByPoLot.get(entry.poLineId)?.get(entry.lot.receiptLineId) ?? new Dec(0);
        const split = activationLotSplit({
          lot: entry.lot,
          billedQuantity: billed,
          inStockQuantity: inStock[i] ?? new Dec(0),
        });
        const account = accountByPoLine.get(entry.poLineId) ?? null;
        if (split.billedInStockNpr.greaterThan(0)) {
          case1Contribs.push({ account, amount: split.billedInStockNpr });
          if (account !== null) {
            case1.set(account, (case1.get(account) ?? new Dec(0)).plus(split.billedInStockNpr));
            sumCase1Nonnull = sumCase1Nonnull.plus(split.billedInStockNpr);
          }
        }
        if (split.unbilledInStockNpr.greaterThan(0)) {
          sumCase3 = sumCase3.plus(split.unbilledInStockNpr);
        }
        if (split.unbilledUsedNpr.greaterThan(0)) {
          let resolved = account;
          if (resolved === null) {
            if (!fallbackResolved) {
              itemFallbackAccount.set(
                itemId,
                await this.newestAccount(tx, scope, { itemId }),
              );
              fallbackResolved = true;
            }
            resolved = itemFallbackAccount.get(itemId) ?? null;
          }
          if (resolved === null) {
            throw new ConflictException({
              code: 'conflict',
              message: `Item ${code}: goods received before ${startDate} and already used are not billed, and no bill names an expense account for this item. Bill one of its receipts before ${startDate}, or ask Finance for the opening entry.`,
            });
          }
          case4.set(resolved, (case4.get(resolved) ?? new Dec(0)).plus(split.unbilledUsedNpr));
        }
      }
      let remainder = hand.valueNpr.minus(sumCase1Nonnull).minus(sumCase3);
      let case2 = new Dec(0);
      if (remainder.greaterThanOrEqualTo(0)) {
        case2 = remainder;
      } else {
        let deficit = remainder.negated();
        for (let i = case1Contribs.length - 1; i >= 0 && deficit.greaterThan(0); i -= 1) {
          const contrib = case1Contribs[i]!;
          if (contrib.account === null) continue;
          const available = case1.get(contrib.account) ?? new Dec(0);
          const take = Dec.min(available, deficit);
          if (take.greaterThan(0)) {
            const left = available.minus(take);
            if (left.isZero()) case1.delete(contrib.account);
            else case1.set(contrib.account, left);
            sumCase1Nonnull = sumCase1Nonnull.minus(take);
            deficit = deficit.minus(take);
          }
        }
        if (deficit.greaterThan(0)) {
          throw new ConflictException({
            code: 'conflict',
            message: `Item ${code}: the stock value before ${startDate} (${hand.valueNpr.toFixed(2)}) is less than its receipts not yet billed (${sumCase3.toFixed(2)}). Correct the stock value with an adjustment dated before ${startDate}, then start again.`,
          });
        }
        remainder = hand.valueNpr.minus(sumCase1Nonnull).minus(sumCase3);
        case2 = remainder.greaterThan(0) ? remainder : new Dec(0);
      }
      const pushLine = (line: {
        value: Dec;
        openingCase: 'billed_expensed' | 'billed_before_books' | 'unbilled' | 'unbilled_used';
        expenseAccountId?: string;
      }) => {
        if (!line.value.greaterThan(0)) return;
        totalValue = totalValue.plus(line.value);
        lines.push({
          itemId,
          quantityDelta: '0',
          valueNpr: line.value.toFixed(2),
          openingCase: line.openingCase,
          ...(line.expenseAccountId === undefined
            ? {}
            : { expenseAccountId: line.expenseAccountId }),
        });
      };
      for (const account of [...case1.keys()].sort()) {
        pushLine({
          value: case1.get(account)!,
          openingCase: 'billed_expensed',
          expenseAccountId: account,
        });
      }
      pushLine({ value: case2, openingCase: 'billed_before_books' });
      pushLine({ value: sumCase3, openingCase: 'unbilled' });
      for (const account of [...case4.keys()].sort()) {
        pushLine({
          value: case4.get(account)!,
          openingCase: 'unbilled_used',
          expenseAccountId: account,
        });
      }
    }

    const { id } = await this.adjustments.createFromSource(tx, scope, actor, {
      source: 'activation',
      sourceId: null,
      reasonCode: 'opening_balance',
      warehouseId: warehouse.id,
      note: `Stock valuation start on ${startDate}`,
      occurredOn: startDate,
      evidenceDocumentIds: [],
      sodUserIds: [],
      lines,
      submit: false,
    });
    await this.audit.record(tx, {
      action: 'inventory.stock.valuation_started',
      entityType: 'stock_adjustments',
      entityId: id,
      after: { startDate, lineCount: lines.length, totalValueNpr: totalValue.toFixed(2) },
    });
    return { adjustmentId: id };
  }

  stockBillLineIds(tx: DbTransaction, scope: TxScope, vendorBillId: string): Promise<string[]> {
    return stockLineIdsOf(tx, scope, vendorBillId);
  }

  private async newestAccount(
    tx: DbTransaction,
    scope: TxScope,
    filter:
      | { poLineId: string; dateBefore?: string }
      | { itemId: string; dateBefore?: string },
  ): Promise<string | null> {
    if ('poLineId' in filter) {
      const rows = await tx
        .select({ accountId: vendorBillLines.accountId })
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
            isNotNull(vendorBillLines.accountId),
            eq(vendorBillLines.poLineId, filter.poLineId),
            ...(filter.dateBefore === undefined
              ? []
              : [lt(vendorBills.invoiceDate, filter.dateBefore)]),
          ),
        )
        .orderBy(
          desc(vendorBills.invoiceDate),
          desc(vendorBills.createdAt),
          desc(vendorBillLines.lineNo),
        )
        .limit(1);
      return rows[0]?.accountId ?? null;
    }
    const rows = await tx
      .select({ accountId: vendorBillLines.accountId })
      .from(vendorBillLines)
      .innerJoin(
        vendorBills,
        and(
          eq(vendorBills.tenantId, vendorBillLines.tenantId),
          eq(vendorBills.organizationId, vendorBillLines.organizationId),
          eq(vendorBills.id, vendorBillLines.vendorBillId),
        ),
      )
      .innerJoin(
        purchaseOrderLines,
        and(
          eq(purchaseOrderLines.tenantId, vendorBillLines.tenantId),
          eq(purchaseOrderLines.organizationId, vendorBillLines.organizationId),
          eq(purchaseOrderLines.id, vendorBillLines.poLineId),
        ),
      )
      .where(
        and(
          scoped(scope).where(vendorBillLines),
          inArray(vendorBills.status, [...POSTED_BILL_STATUSES]),
          eq(vendorBills.kind, 'bill'),
          isNotNull(vendorBillLines.accountId),
          eq(purchaseOrderLines.itemId, filter.itemId),
          ...(filter.dateBefore === undefined
            ? []
            : [lt(vendorBills.invoiceDate, filter.dateBefore)]),
        ),
      )
      .orderBy(
        desc(vendorBills.invoiceDate),
        desc(vendorBills.createdAt),
        desc(vendorBillLines.lineNo),
      )
      .limit(1);
    return rows[0]?.accountId ?? null;
  }

  private async lineCosts(
    tx: DbTransaction,
    scope: TxScope,
    bill: typeof vendorBills.$inferSelect,
  ): Promise<Map<string, Dec>> {
    const rows = await tx
      .select({
        id: vendorBillLines.id,
        accountId: vendorBillLines.accountId,
        projectId: vendorBillLines.projectId,
        costCenterId: vendorBillLines.costCenterId,
        taxCodeId: vendorBillLines.taxCodeId,
        withholdingCodeId: vendorBillLines.withholdingCodeId,
        net: vendorBillLines.netAmount,
        vat: vendorBillLines.vatAmount,
        tds: vendorBillLines.tdsAmount,
        creditable: taxCodes.creditable,
      })
      .from(vendorBillLines)
      .leftJoin(
        taxCodes,
        and(
          eq(taxCodes.tenantId, scope.tenantId),
          eq(taxCodes.id, vendorBillLines.taxCodeId),
        ),
      )
      .where(scoped(scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, bill.id)))
      .orderBy(asc(vendorBillLines.lineNo));
    const lines: BillLineInput[] = rows.map((row) => ({
      lineId: row.id,
      accountId: row.accountId,
      projectId: row.projectId,
      costCenterId: row.costCenterId,
      taxCodeId: row.taxCodeId,
      withholdingCodeId: row.withholdingCodeId,
      net: row.net,
      vat: row.vat,
      creditable: row.creditable ?? false,
      tds: row.tds,
    }));
    const amounts = billComponentAmounts({
      currency: bill.currency,
      fxRate: bill.fxRate,
      payableTotalNpr: bill.payableTotalNpr,
      tdsTotal: bill.tdsTotal,
      lines,
    });
    return new Map(amounts.map((amount) => [amount.line.lineId, amount.expenseNpr]));
  }

  private varianceEvent(
    bill: typeof vendorBills.$inferSelect,
    components: PostingComponent[],
  ): PostingEventV2 {
    if (bill.number === null) throw new Error(`approved bill ${bill.id} has no number`);
    return {
      eventType: SUPPLY_BILL_VARIANCE_POSTED,
      sourceType: 'vendor_bill',
      sourceId: bill.id,
      accountingDate: bill.invoiceDate,
      documentDate: bill.invoiceDate,
      documentNumber: bill.number,
      currency: bill.currency,
      fxRate: bill.currency === 'NPR' ? '1' : bill.fxRate,
      ...(bill.currency === 'NPR' ? {} : { fxSource: bill.fxSource, fxDate: bill.fxDate }),
      party: { kind: 'vendor', id: bill.vendorId },
      components,
    };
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
