import { scoped, stockMovements, stockSerials } from '@bos/db';
import { Dec, splitSerialCosts } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import type { StockInLine, StockOutLine } from './stock-ledger.types';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../ports/stock-posting.port';
import type {
  StockReceiptInput,
  StockReceiptReversalInput,
  StockReceivingPort,
} from '../ports/stock-receiving.port';
import { StockLedgerService } from './stock-ledger.service';
import {
  MOVED_TYPES,
  movedOr,
  receiptComponents,
  receiptPostingEvent,
  reversalPostingEvent,
  stockAlreadyMoved,
  splitByBatches,
} from './receiving.rules';

@Injectable()
export class StockReceivingAdapter implements StockReceivingPort {
  constructor(
    private readonly ledger: StockLedgerService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
  ) {}

  postReceipt(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: StockReceiptInput,
  ): Promise<void> {
    return this.postReceiptIn(tx, scope, actor, input);
  }

  postReceiptReversal(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: StockReceiptReversalInput,
  ): Promise<void> {
    return this.postReceiptReversalIn(tx, scope, actor, input);
  }

  private async postReceiptIn(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: StockReceiptInput,
  ): Promise<void> {
    if (input.lines.length === 0) return;

    const entries: StockInLine[] = [];
    for (const line of input.lines) {
      const place = (batchId: string | null) => ({
        warehouseId: input.warehouseId,
        locationId: line.locationId,
        batchId,
      });
      const common = {
        sourceLineId: line.receiptLineId,
        movementType: 'receipt' as const,
        itemId: line.itemId,
        receiptLineId: line.receiptLineId,
        vendorId: input.vendorId,
      };
      if (line.batches.length > 0) {
        const values = splitByBatches(
          line.valueNpr,
          line.quantity,
          line.batches.map((batch) => batch.quantity),
        );
        for (const [index, batch] of line.batches.entries()) {
          const batchId = await this.ledger.ensureBatch(tx, scope, line.itemId, {
            batchNo: batch.batchNo,
            expiryOn: batch.expiryOn,
            manufacturedOn: null,
            vendorId: input.vendorId,
          });
          entries.push({
            ...common,
            place: place(batchId),
            quantity: batch.quantity,
            valueNpr: values[index]!,
          });
        }
        continue;
      }
      if (line.serialNos.length > 0) {
        const costs = splitSerialCosts(new Dec(line.valueNpr), line.serialNos.length);
        entries.push({
          ...common,
          place: place(null),
          quantity: line.quantity,
          valueNpr: line.valueNpr,
          newSerials: line.serialNos.map((serialNo, index) => ({
            serialNo,
            costNpr: costs[index]!.toFixed(2),
          })),
          ...(line.vendorWarrantyUntil === null
            ? {}
            : { vendorWarrantyUntil: line.vendorWarrantyUntil }),
        });
        continue;
      }
      entries.push({
        ...common,
        place: place(null),
        quantity: line.quantity,
        valueNpr: line.valueNpr,
      });
    }

    const posted = await this.ledger.postIn(
      tx,
      scope,
      actor,
      { sourceType: 'receipt', sourceId: input.receiptId, occurredOn: input.occurredOn },
      entries,
    );
    const categoryByLine = new Map<string, string>();
    for (const movement of posted) {
      if (!categoryByLine.has(movement.sourceLineId)) {
        categoryByLine.set(movement.sourceLineId, movement.categoryId);
      }
    }
    const components = receiptComponents(
      input.lines.map((line) => ({
        categoryId: categoryByLine.get(line.receiptLineId)!,
        projectId: line.projectId,
        amount: line.amount,
        valueNpr: line.valueNpr,
      })),
    );
    if (components.length === 0) return;
    await this.posting.post(tx, scope, actor, receiptPostingEvent(input, components));
  }

  private async postReceiptReversalIn(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: StockReceiptReversalInput,
  ): Promise<void> {
    if (input.lines.length === 0) return;
    const originalLineIds = input.lines.map((line) => line.reversesReceiptLineId);
    const originals = await tx
      .select()
      .from(stockMovements)
      .where(
        scoped(scope).where(
          stockMovements,
          and(
            eq(stockMovements.sourceType, 'receipt'),
            eq(stockMovements.sourceId, input.reversesReceiptId),
            eq(stockMovements.movementType, 'receipt'),
            inArray(stockMovements.sourceLineId, originalLineIds),
          ),
        ),
      )
      .orderBy(asc(stockMovements.movementSeq));

    const itemIds = [...new Set(originals.map((movement) => movement.itemId))];
    const firstMovementSeqByItem = new Map(
      itemIds.map((itemId) => [
        itemId,
        Math.min(
          ...originals
            .filter((movement) => movement.itemId === itemId)
            .map((movement) => movement.movementSeq),
        ),
      ]),
    );
    const assertNoMovementSinceReceipt = async (): Promise<void> => {
      for (const [itemId, firstMovementSeq] of firstMovementSeqByItem) {
        const [moved] = await tx
          .select({ id: stockMovements.id })
          .from(stockMovements)
          .where(
            scoped(scope).where(
              stockMovements,
              and(
                eq(stockMovements.itemId, itemId),
                gt(stockMovements.movementSeq, firstMovementSeq),
                inArray(stockMovements.movementType, [...MOVED_TYPES]),
              ),
            ),
          )
          .limit(1);
        if (moved !== undefined) throw stockAlreadyMoved();
      }
    };
    await assertNoMovementSinceReceipt();

    const outLines: StockOutLine[] = [];
    for (const movement of originals) {
      const [line] = input.lines.filter(
        (candidate) => candidate.reversesReceiptLineId === movement.sourceLineId,
      );
      if (line === undefined) continue;
      const units = await tx
        .select({
          id: stockSerials.id,
          status: stockSerials.status,
          locationId: stockSerials.locationId,
          batchId: stockSerials.batchId,
        })
        .from(stockSerials)
        .where(
          scoped(scope).where(
            stockSerials,
            and(
              eq(stockSerials.itemId, movement.itemId),
              eq(stockSerials.receiptLineId, movement.sourceLineId),
            ),
          ),
        )
        .orderBy(asc(stockSerials.id));
      const expected = new Dec(movement.quantity).toNumber();
      if (
        units.length > 0 &&
        (units.length !== expected ||
          units.some(
            (unit) =>
              (unit.status !== 'in_stock' && unit.status !== 'quarantine') ||
              unit.locationId !== movement.locationId,
          ))
      ) {
        throw stockAlreadyMoved();
      }
      outLines.push({
        sourceLineId: line.receiptLineId,
        movementType: 'receipt_reversal',
        itemId: movement.itemId,
        place: {
          warehouseId: movement.warehouseId!,
          locationId: movement.locationId!,
          batchId: movement.batchId,
        },
        quantity: new Dec(movement.quantity).abs().toFixed(4),
        exactValueNpr: new Dec(movement.valueNpr).abs().toFixed(2),
        reversesMovementId: movement.id,
        ...(units.length === 0 ? {} : { serialIds: units.map((unit) => unit.id) }),
      });
    }
    try {
      await this.ledger.postOut(
        tx,
        scope,
        actor,
        { sourceType: 'receipt', sourceId: input.receiptId, occurredOn: input.occurredOn },
        outLines,
      );
      await assertNoMovementSinceReceipt();
    } catch (error) {
      throw movedOr(error);
    }
    if (input.forwardPosted) {
      await this.posting.post(tx, scope, actor, reversalPostingEvent(input));
    }
  }
}
