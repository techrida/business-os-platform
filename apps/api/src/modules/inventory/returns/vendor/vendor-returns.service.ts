// Returns to vendors (P7 unit S35): open from a receipt or customer-return line, dispatch, settle.
import type {
  CreateVendorReturnBody,
  DispatchVendorReturnBody,
  SettleVendorReturnBody,
  StockReturnView,
} from '@bos/contracts';
import {
  catalogItems,
  purchaseOrderLines,
  purchaseOrders,
  receiptLines,
  receipts,
  scoped,
  stockReturnLines,
  stockReturnSerials,
  stockReturns,
  stockSerials,
  warehouseLocations,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  ConflictException,
  Inject,
  Injectable,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import { DB, type Db } from '../../../../platform/db/db.module';
import { withIdempotency } from '../../../../platform/db/idempotency';
import { withTx, type Actor, type DbTransaction, type TxScope } from '../../../../platform/db/tx';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../../ports/stock-posting.port';
import { StockLedgerService } from '../../stock/stock-ledger.service';
import { CustomerReturnsService } from '../customer-returns.service';
import {
  badRequest,
  invalidTransition,
  notFound,
  overReturn,
} from '../stock-return.rules';
import { StockReturnsCaller } from '../stock-returns.caller';
import { StockReturnsReadService } from '../stock-returns-read.service';

export const VENDOR_RETURNS_CLOCK = Symbol('VENDOR_RETURNS_CLOCK');

interface ReceiptLineFact {
  receiptLineId: string;
  purchaseOrderId: string;
  poLineId: string;
  quantity: string;
  stockValueNpr: string | null;
  stockPosted: boolean;
  receiptKind: string;
  receiptStatus: string;
  reversesReceiptId: string | null;
  warehouseId: string | null;
  itemId: string | null;
  itemType: string | null;
  tracking: 'none' | 'serial' | 'batch' | null;
  categoryId: string | null;
}

@Injectable()
export class VendorReturnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockReturnsCaller,
    private readonly read: StockReturnsReadService,
    private readonly customerReturns: CustomerReturnsService,
    private readonly stock: StockLedgerService,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
    @Optional()
    @Inject(VENDOR_RETURNS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  create(body: CreateVendorReturnBody, key: string): Promise<StockReturnView> {
    return this.command(
      'inventory.return.vendor_create',
      key,
      null,
      body,
      201,
      async (tx, scope, actor) => {
        const s = scoped(scope);
        const order = await this.lockOrder(tx, scope, body.purchaseOrderId);

        const seenTuples = new Set<string>();
        for (const line of body.lines) {
          const tuple = `${line.receiptLineId}|${line.locationId}|${line.batchId ?? ''}`;
          if (seenTuples.has(tuple)) {
            throw badRequest('Each receipt line, location and batch can appear once.');
          }
          seenTuples.add(tuple);
        }

        const receiptLineIds = [...new Set(body.lines.map((l) => l.receiptLineId))];
        const facts = await this.receiptLineFacts(tx, scope, receiptLineIds);
        for (const id of receiptLineIds) {
          if (!facts.has(id)) throw notFound('Receipt line');
        }

        for (const line of body.lines) {
          const fact = facts.get(line.receiptLineId)!;
          if (fact.purchaseOrderId !== order.id) {
            throw badRequest('The receipt line belongs to another purchase order.');
          }
          if (
            fact.receiptKind !== 'goods' ||
            fact.receiptStatus !== 'confirmed' ||
            fact.reversesReceiptId !== null
          ) {
            throw invalidTransition(
              'Goods can be returned to the vendor only from a confirmed goods receipt.',
            );
          }
          if (fact.warehouseId !== body.warehouseId) {
            throw badRequest("The warehouse must be the receipt's warehouse.");
          }
          if (fact.itemId === null || fact.itemType !== 'stock') {
            throw new UnprocessableEntityException({
              code: 'item_not_stock',
              message: 'This item is not kept in stock.',
            });
          }
          if (!fact.stockPosted) {
            throw invalidTransition(
              'Goods can be returned to the vendor only from a confirmed goods receipt.',
            );
          }
        }

        const locationIds = [...new Set(body.lines.map((l) => l.locationId))];
        const locations = await tx
          .select({
            id: warehouseLocations.id,
            warehouseId: warehouseLocations.warehouseId,
            kind: warehouseLocations.kind,
            status: warehouseLocations.status,
          })
          .from(warehouseLocations)
          .where(s.where(warehouseLocations, inArray(warehouseLocations.id, locationIds)));
        const locationById = new Map(locations.map((l) => [l.id, l]));
        if (locationById.size !== locationIds.length) throw notFound('Location');
        for (const [index, line] of body.lines.entries()) {
          const loc = locationById.get(line.locationId)!;
          if (
            loc.warehouseId !== body.warehouseId ||
            loc.status !== 'active' ||
            (loc.kind !== 'storage' && loc.kind !== 'quarantine')
          ) {
            throw badRequest(
              `Line ${index + 1}: choose a storage or quarantine location of this warehouse.`,
            );
          }
        }

        const taken = await this.liveVendorReturned(tx, scope, receiptLineIds, null);
        const wanted = new Map<string, Dec>();
        for (const line of body.lines) {
          wanted.set(
            line.receiptLineId,
            (wanted.get(line.receiptLineId) ?? new Dec(0)).plus(new Dec(line.quantity)),
          );
        }
        for (const [receiptLineId, quantity] of wanted) {
          const fact = facts.get(receiptLineId)!;
          if (quantity.plus(new Dec(taken.get(receiptLineId) ?? '0')).greaterThan(new Dec(fact.quantity))) {
            throw overReturn();
          }
        }

        if (body.sourceReturnLineId !== undefined) {
          const [sourceLine] = await tx
            .select({
              id: stockReturnLines.id,
              itemId: stockReturnLines.itemId,
              quantity: stockReturnLines.quantity,
              locationId: stockReturnLines.locationId,
              batchId: stockReturnLines.batchId,
              disposition: stockReturnLines.disposition,
              dispositionDocumentId: stockReturnLines.dispositionDocumentId,
              kind: stockReturns.kind,
              status: stockReturns.status,
            })
            .from(stockReturnLines)
            .innerJoin(
              stockReturns,
              and(
                eq(stockReturns.tenantId, stockReturnLines.tenantId),
                eq(stockReturns.organizationId, stockReturnLines.organizationId),
                eq(stockReturns.id, stockReturnLines.stockReturnId),
              ),
            )
            .where(
              s.where(stockReturnLines, eq(stockReturnLines.id, body.sourceReturnLineId)),
            );
          if (!sourceLine) throw notFound('Return line');
          if (
            sourceLine.kind !== 'customer' ||
            sourceLine.status !== 'received' ||
            sourceLine.disposition !== 'return_to_vendor' ||
            sourceLine.dispositionDocumentId !== null
          ) {
            throw invalidTransition('This line is not waiting for a return to vendor.');
          }
          const [sourceItem] = await tx
            .select({ tracking: catalogItems.tracking })
            .from(catalogItems)
            .where(
              and(
                eq(catalogItems.tenantId, scope.tenantId),
                eq(catalogItems.id, sourceLine.itemId),
              ),
            );
          const tracking = sourceItem?.tracking ?? 'none';
          const sourceSerialRows = await tx
            .select({ serialId: stockReturnSerials.serialId })
            .from(stockReturnSerials)
            .where(
              s.where(
                stockReturnSerials,
                eq(stockReturnSerials.stockReturnLineId, sourceLine.id),
              ),
            );
          const expectedSerials = new Set(sourceSerialRows.map((r) => r.serialId));
          let matches = body.lines.length === 1;
          if (matches) {
            const line = body.lines[0]!;
            const fact = facts.get(line.receiptLineId)!;
            matches =
              fact.itemId === sourceLine.itemId &&
              line.locationId === sourceLine.locationId &&
              (line.batchId ?? null) === (sourceLine.batchId ?? null) &&
              new Dec(line.quantity).equals(new Dec(sourceLine.quantity));
            if (matches && tracking === 'serial') {
              const actual = new Set(line.serialIds ?? []);
              matches =
                actual.size === expectedSerials.size &&
                [...expectedSerials].every((id) => actual.has(id));
            } else if (matches) {
              matches = (line.serialIds?.length ?? 0) === 0;
            }
          }
          if (!matches) {
            throw badRequest(
              'A return from a customer line must send back that whole line from its location.',
            );
          }
        }

        const allSerialIds: string[] = [];
        for (const [index, line] of body.lines.entries()) {
          const fact = facts.get(line.receiptLineId)!;
          const serialIds = line.serialIds ?? [];
          if (fact.tracking === 'serial') {
            const quantity = new Dec(line.quantity);
            const whole = quantity.mod(1).isZero();
            if (!whole || serialIds.length !== Number(quantity.toFixed(0))) {
              throw new UnprocessableEntityException({
                code: 'serials_required',
                message: `Line ${index + 1}: choose ${line.quantity} serial numbers.`,
              });
            }
          } else if (serialIds.length > 0) {
            throw badRequest(`Line ${index + 1}: this item has no serial numbers.`);
          }
          allSerialIds.push(...serialIds);
        }

        if (allSerialIds.length > 0) {
          const serialRows = await tx
            .select({
              id: stockSerials.id,
              receiptLineId: stockSerials.receiptLineId,
              status: stockSerials.status,
              locationId: stockSerials.locationId,
            })
            .from(stockSerials)
            .where(
              and(
                eq(stockSerials.tenantId, scope.tenantId),
                eq(stockSerials.organizationId, scope.organizationId),
                inArray(stockSerials.id, allSerialIds),
              ),
            );
          const byId = new Map(serialRows.map((r) => [r.id, r]));
          for (const line of body.lines) {
            for (const serialId of line.serialIds ?? []) {
              const row = byId.get(serialId);
              if (
                !row ||
                row.receiptLineId !== line.receiptLineId ||
                (row.status !== 'in_stock' && row.status !== 'quarantine') ||
                row.locationId !== line.locationId
              ) {
                throw new ConflictException({
                  code: 'serial_not_available',
                  message: 'A chosen serial number is not in stock from this receipt line.',
                });
              }
            }
          }
          const live = await this.liveVendorReturnedSerials(tx, scope, allSerialIds, null);
          if (live.length > 0) throw overReturn();
        }

        const [created] = await tx
          .insert(stockReturns)
          .values({
            ...scope,
            kind: 'vendor',
            purchaseOrderId: order.id,
            partyId: order.vendorId,
            partyKind: 'vendor',
            warehouseId: body.warehouseId,
            reason: body.reason,
            createdBy: actor.id,
          })
          .returning({ id: stockReturns.id });
        if (!created) throw new Error('vendor return: the insert returned no row');

        const insertedLines = await tx
          .insert(stockReturnLines)
          .values(
            body.lines.map((line, index) => {
              const fact = facts.get(line.receiptLineId)!;
              return {
                ...scope,
                stockReturnId: created.id,
                lineNo: index + 1,
                receiptLineId: line.receiptLineId,
                itemId: fact.itemId!,
                quantity: new Dec(line.quantity).toFixed(4),
                locationId: line.locationId,
                batchId: line.batchId ?? null,
              };
            }),
          )
          .returning({ id: stockReturnLines.id, lineNo: stockReturnLines.lineNo });
        const lineByNo = new Map(insertedLines.map((l) => [l.lineNo, l.id]));
        const serialValues: (typeof stockReturnSerials.$inferInsert)[] = [];
        for (const [index, line] of body.lines.entries()) {
          for (const serialId of line.serialIds ?? []) {
            serialValues.push({
              ...scope,
              stockReturnLineId: lineByNo.get(index + 1)!,
              serialId,
            });
          }
        }
        if (serialValues.length > 0) await tx.insert(stockReturnSerials).values(serialValues);

        if (body.sourceReturnLineId !== undefined) {
          await this.customerReturns.completeVendorDisposition(
            tx,
            scope,
            body.sourceReturnLineId,
            created.id,
          );
        }

        return this.read.view(tx, scope, created.id, this.read.opts());
      },
    );
  }

  dispatch(id: string, body: DispatchVendorReturnBody, key: string): Promise<StockReturnView> {
    void id;
    void body;
    void key;
    throw new Error('not implemented');
  }

  settle(id: string, body: SettleVendorReturnBody, key: string): Promise<StockReturnView> {
    void id;
    void body;
    void key;
    throw new Error('not implemented');
  }

  // ------------------------------------------------------------------------------------------- helpers

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return done.response;
    });
  }

  private async lockOrder(
    tx: DbTransaction,
    scope: TxScope,
    purchaseOrderId: string,
  ): Promise<{ id: string; vendorId: string; purchaseRequestId: string; number: string }> {
    const [order] = await tx
      .select({
        id: purchaseOrders.id,
        vendorId: purchaseOrders.vendorId,
        purchaseRequestId: purchaseOrders.purchaseRequestId,
        number: purchaseOrders.number,
      })
      .from(purchaseOrders)
      .where(scoped(scope).where(purchaseOrders, eq(purchaseOrders.id, purchaseOrderId)))
      .for('update');
    if (!order) throw notFound('Purchase order');
    return order;
  }

  private async lockReturn(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    expectedVersion?: number,
  ) {
    const [row] = await tx
      .select()
      .from(stockReturns)
      .where(scoped(scope).where(stockReturns, eq(stockReturns.id, id)))
      .for('update');
    if (!row) throw notFound('Return');
    if (expectedVersion !== undefined && row.version !== expectedVersion) {
      throw new ConflictException({
        code: 'conflict',
        message: 'This record was changed by someone else; reload it and try again',
      });
    }
    return row;
  }

  private async bump(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    set: Partial<typeof stockReturns.$inferInsert>,
  ): Promise<void> {
    await tx
      .update(stockReturns)
      .set({ ...set, version: sql`${stockReturns.version} + 1`, updatedAt: this.clock() })
      .where(scoped(scope).where(stockReturns, eq(stockReturns.id, id)));
  }

  private async liveVendorReturned(
    tx: DbTransaction,
    scope: TxScope,
    receiptLineIds: readonly string[],
    excludeReturnId: string | null,
  ): Promise<Map<string, string>> {
    if (receiptLineIds.length === 0) return new Map();
    const rows = await tx
      .select({
        receiptLineId: stockReturnLines.receiptLineId,
        total: sql<string>`sum(${stockReturnLines.quantity})`,
      })
      .from(stockReturnLines)
      .innerJoin(
        stockReturns,
        and(
          eq(stockReturns.tenantId, stockReturnLines.tenantId),
          eq(stockReturns.organizationId, stockReturnLines.organizationId),
          eq(stockReturns.id, stockReturnLines.stockReturnId),
        ),
      )
      .where(
        and(
          eq(stockReturnLines.tenantId, scope.tenantId),
          eq(stockReturnLines.organizationId, scope.organizationId),
          inArray(stockReturnLines.receiptLineId, [...receiptLineIds]),
          eq(stockReturns.kind, 'vendor'),
          ne(stockReturns.status, 'cancelled'),
          ...(excludeReturnId === null
            ? []
            : [ne(stockReturnLines.stockReturnId, excludeReturnId)]),
        ),
      )
      .groupBy(stockReturnLines.receiptLineId);
    return new Map(
      rows.flatMap((r) =>
        r.receiptLineId === null || r.total === null
          ? []
          : [[r.receiptLineId, r.total] as const],
      ),
    );
  }

  private async liveVendorReturnedSerials(
    tx: DbTransaction,
    scope: TxScope,
    serialIds: readonly string[],
    excludeReturnId: string | null,
  ): Promise<string[]> {
    if (serialIds.length === 0) return [];
    const rows = await tx
      .select({ serialId: stockReturnSerials.serialId })
      .from(stockReturnSerials)
      .innerJoin(
        stockReturnLines,
        and(
          eq(stockReturnLines.tenantId, stockReturnSerials.tenantId),
          eq(stockReturnLines.organizationId, stockReturnSerials.organizationId),
          eq(stockReturnLines.id, stockReturnSerials.stockReturnLineId),
        ),
      )
      .innerJoin(
        stockReturns,
        and(
          eq(stockReturns.tenantId, stockReturnLines.tenantId),
          eq(stockReturns.organizationId, stockReturnLines.organizationId),
          eq(stockReturns.id, stockReturnLines.stockReturnId),
        ),
      )
      .where(
        and(
          eq(stockReturnSerials.tenantId, scope.tenantId),
          eq(stockReturnSerials.organizationId, scope.organizationId),
          inArray(stockReturnSerials.serialId, [...serialIds]),
          eq(stockReturns.kind, 'vendor'),
          ne(stockReturns.status, 'cancelled'),
          ...(excludeReturnId === null
            ? []
            : [ne(stockReturnLines.stockReturnId, excludeReturnId)]),
        ),
      );
    return [...new Set(rows.map((r) => r.serialId))];
  }

  private async receiptLineFacts(
    tx: DbTransaction,
    scope: TxScope,
    receiptLineIds: readonly string[],
  ): Promise<Map<string, ReceiptLineFact>> {
    if (receiptLineIds.length === 0) return new Map();
    const rows = await tx
      .select({
        receiptLineId: receiptLines.id,
        purchaseOrderId: receiptLines.purchaseOrderId,
        poLineId: receiptLines.poLineId,
        quantity: receiptLines.quantity,
        stockValueNpr: receiptLines.stockValueNpr,
        stockPosted: receiptLines.stockPosted,
        receiptKind: receipts.kind,
        receiptStatus: receipts.status,
        reversesReceiptId: receipts.reversesReceiptId,
        warehouseId: receipts.warehouseId,
        itemId: catalogItems.id,
        itemType: catalogItems.itemType,
        tracking: catalogItems.tracking,
        categoryId: catalogItems.categoryId,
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
      .innerJoin(
        purchaseOrderLines,
        and(
          eq(purchaseOrderLines.tenantId, receiptLines.tenantId),
          eq(purchaseOrderLines.organizationId, receiptLines.organizationId),
          eq(purchaseOrderLines.id, receiptLines.poLineId),
        ),
      )
      .leftJoin(
        catalogItems,
        and(
          eq(catalogItems.tenantId, receiptLines.tenantId),
          eq(catalogItems.id, purchaseOrderLines.itemId),
        ),
      )
      .where(scoped(scope).where(receiptLines, inArray(receiptLines.id, [...receiptLineIds])));
    return new Map(rows.map((r) => [r.receiptLineId, r]));
  }
}
