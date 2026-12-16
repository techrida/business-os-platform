// Customer returns (P7 unit S34): create, authorise, cancel, receive, decide each line and link the credit note.
import type {
  CancelStockReturnBody,
  CreateCustomerReturnBody,
  CustomerReturnLineBody,
  DisposeStockReturnLineBody,
  LinkStockReturnCreditBody,
  ReceiveCustomerReturnBody,
  StockReturnVersionBody,
  StockReturnView,
} from '@bos/contracts';
import {
  catalogItems,
  deliveryOrderLines,
  deliveryOrderSerials,
  deliveryOrders,
  scoped,
  stockReturnLines,
  stockReturnSerials,
  stockReturns,
  stockSerials,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  ConflictException,
  Inject,
  Injectable,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { withTx, type Actor, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { StockAdjustmentsService } from '../adjustments/stock-adjustments.service';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../ports/stock-posting.port';
import { StockLedgerService } from '../stock/stock-ledger.service';
import {
  CUSTOMER_RETURN_SERIES,
  STOCK_RETURN_AUDIT_ENTITY,
  badRequest,
  invalidTransition,
  notFound,
  overReturn,
} from './stock-return.rules';
import { StockReturnsCaller } from './stock-returns.caller';
import { StockReturnsReadService } from './stock-returns-read.service';

export const STOCK_RETURNS_CLOCK = Symbol('STOCK_RETURNS_CLOCK');

type DeliveryLineRow = {
  id: string;
  lineNo: number;
  itemId: string;
  quantity: string;
  batchId: string | null;
};

@Injectable()
export class CustomerReturnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockReturnsCaller,
    private readonly read: StockReturnsReadService,
    private readonly stock: StockLedgerService,
    private readonly adjustments: StockAdjustmentsService,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
    @Optional() @Inject(STOCK_RETURNS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  create(body: CreateCustomerReturnBody, key: string): Promise<StockReturnView> {
    return this.command(
      'inventory.return.create',
      key,
      null,
      body,
      201,
      async (tx, scope, actor) => {
        const s = scoped(scope);
        const [order] = await tx
          .select()
          .from(deliveryOrders)
          .where(s.where(deliveryOrders, eq(deliveryOrders.id, body.deliveryOrderId)))
          .for('update');
        if (!order) throw notFound('Delivery order');
        if (order.status !== 'dispatched' && order.status !== 'delivered') {
          throw invalidTransition('Goods can be returned only from a dispatched delivery order.');
        }
        if (!order.customerPartyId) throw notFound('Delivery order');
        const byId = await this.checkLines(tx, scope, order.id, body.lines, null);
        const [created] = await tx
          .insert(stockReturns)
          .values({
            ...scope,
            kind: 'customer',
            deliveryOrderId: order.id,
            partyId: order.customerPartyId,
            partyKind: 'customer',
            warehouseId: order.warehouseId,
            reason: body.reason,
            createdBy: actor.id,
          })
          .returning({ id: stockReturns.id });
        if (!created) throw new Error('stock return: the insert returned no row');
        const inserted = await tx
          .insert(stockReturnLines)
          .values(
            body.lines.map((line, index) => {
              const dl = byId.get(line.deliveryOrderLineId)!;
              return {
                ...scope,
                stockReturnId: created.id,
                lineNo: index + 1,
                deliveryOrderLineId: dl.id,
                itemId: dl.itemId,
                quantity: new Dec(line.quantity).toFixed(4),
                batchId: dl.batchId,
              };
            }),
          )
          .returning({
            id: stockReturnLines.id,
            deliveryOrderLineId: stockReturnLines.deliveryOrderLineId,
          });
        const serialValues: (typeof stockReturnSerials.$inferInsert)[] = [];
        for (const line of body.lines) {
          if (!line.serialIds || line.serialIds.length === 0) continue;
          const row = inserted.find((r) => r.deliveryOrderLineId === line.deliveryOrderLineId);
          if (!row) throw new Error('stock return: the line insert returned no row');
          for (const serialId of line.serialIds) {
            serialValues.push({
              ...scope,
              stockReturnLineId: row.id,
              serialId,
            });
          }
        }
        if (serialValues.length > 0) await tx.insert(stockReturnSerials).values(serialValues);
        return this.read.view(tx, scope, created.id, this.read.opts());
      },
    );
  }

  authorise(id: string, body: StockReturnVersionBody, key: string): Promise<StockReturnView> {
    return this.command(
      'inventory.return.authorise',
      key,
      id,
      body,
      200,
      async (tx, scope, actor) => {
        const s = scoped(scope);
        const row = await this.lockReturn(tx, scope, id, body.expectedVersion);
        if (row.kind !== 'customer' || row.status !== 'draft') {
          throw invalidTransition('This return cannot be authorised now.');
        }
        if (!row.deliveryOrderId) throw notFound('Delivery order');
        await tx
          .select({ id: deliveryOrders.id })
          .from(deliveryOrders)
          .where(s.where(deliveryOrders, eq(deliveryOrders.id, row.deliveryOrderId)))
          .for('update');
        const storedLines = await tx
          .select()
          .from(stockReturnLines)
          .where(s.where(stockReturnLines, eq(stockReturnLines.stockReturnId, id)))
          .orderBy(asc(stockReturnLines.lineNo));
        const storedSerials =
          storedLines.length === 0
            ? []
            : await tx
                .select({
                  lineId: stockReturnSerials.stockReturnLineId,
                  serialId: stockReturnSerials.serialId,
                })
                .from(stockReturnSerials)
                .where(
                  s.where(
                    stockReturnSerials,
                    inArray(
                      stockReturnSerials.stockReturnLineId,
                      storedLines.map((l) => l.id),
                    ),
                  ),
                );
        const serialsByLine = new Map<string, string[]>();
        for (const serial of storedSerials) {
          const list = serialsByLine.get(serial.lineId) ?? [];
          list.push(serial.serialId);
          serialsByLine.set(serial.lineId, list);
        }
        const lines: CustomerReturnLineBody[] = storedLines.map((l) => ({
          deliveryOrderLineId: l.deliveryOrderLineId!,
          quantity: new Dec(l.quantity).toFixed(4),
          ...(serialsByLine.get(l.id)?.length ? { serialIds: serialsByLine.get(l.id)! } : {}),
        }));
        await this.checkLines(tx, scope, row.deliveryOrderId, lines, id);
        const issued = await this.numbering.issue(tx, CUSTOMER_RETURN_SERIES, this.clock());
        const now = this.clock();
        await this.bump(tx, scope, id, {
          status: 'authorised',
          authorisedAt: now,
          authorisedBy: actor.id,
          number: issued.number,
          numberSeq: issued.seq,
          fiscalYear: issued.fiscalYear,
        });
        await this.audit.record(tx, {
          action: 'inventory.return.authorised',
          entityType: STOCK_RETURN_AUDIT_ENTITY,
          entityId: id,
          after: { status: 'authorised', number: issued.number },
        });
        return this.read.view(tx, scope, id, this.read.opts());
      },
    );
  }

  cancel(id: string, body: CancelStockReturnBody, key: string): Promise<StockReturnView> {
    return this.command('inventory.return.cancel', key, id, body, 200, async (tx, scope, actor) => {
      const row = await this.lockReturn(tx, scope, id, body.expectedVersion);
      const allowed =
        row.kind === 'customer'
          ? row.status === 'draft' || row.status === 'authorised'
          : row.kind === 'vendor' && row.status === 'draft';
      if (!allowed) throw invalidTransition('This return cannot be cancelled now.');
      const now = this.clock();
      await this.bump(tx, scope, id, {
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: actor.id,
        cancelReason: body.reason,
      });
      await this.audit.record(tx, {
        action: 'inventory.return.cancelled',
        entityType: STOCK_RETURN_AUDIT_ENTITY,
        entityId: id,
        meta: { reason: body.reason },
      });
      return this.read.view(tx, scope, id, this.read.opts());
    });
  }

  receive(id: string, body: ReceiveCustomerReturnBody, key: string): Promise<StockReturnView> {
    void id;
    void body;
    void key;
    throw new Error('not implemented');
  }

  dispose(
    id: string,
    lineId: string,
    body: DisposeStockReturnLineBody,
    key: string,
  ): Promise<StockReturnView> {
    void id;
    void lineId;
    void body;
    void key;
    throw new Error('not implemented');
  }

  linkCredit(id: string, body: LinkStockReturnCreditBody, key: string): Promise<StockReturnView> {
    void id;
    void body;
    void key;
    throw new Error('not implemented');
  }

  /** The decided handler for adjustments with source 'return' (registered by ReturnsModule). */
  onScrapDecided(
    tx: DbTransaction,
    scope: TxScope,
    adjustment: { id: string; sourceId: string | null; status: 'approved' | 'rejected' },
  ): Promise<void> {
    void tx;
    void scope;
    void adjustment;
    throw new Error('not implemented');
  }

  /** For S35: a vendor return was opened from a customer-return line with disposition return_to_vendor. */
  completeVendorDisposition(
    tx: DbTransaction,
    scope: TxScope,
    lineId: string,
    vendorReturnId: string,
  ): Promise<void> {
    void tx;
    void scope;
    void lineId;
    void vendorReturnId;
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

  private async liveReturned(
    tx: DbTransaction,
    scope: TxScope,
    deliveryOrderLineIds: readonly string[],
    excludeReturnId: string | null,
  ): Promise<Map<string, string>> {
    if (deliveryOrderLineIds.length === 0) return new Map();
    const rows = await tx
      .select({
        deliveryOrderLineId: stockReturnLines.deliveryOrderLineId,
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
          inArray(stockReturnLines.deliveryOrderLineId, [...deliveryOrderLineIds]),
          eq(stockReturns.kind, 'customer'),
          ne(stockReturns.status, 'cancelled'),
          ...(excludeReturnId === null
            ? []
            : [ne(stockReturnLines.stockReturnId, excludeReturnId)]),
        ),
      )
      .groupBy(stockReturnLines.deliveryOrderLineId);
    return new Map(
      rows.flatMap((r) =>
        r.deliveryOrderLineId === null || r.total === null
          ? []
          : [[r.deliveryOrderLineId, r.total] as const],
      ),
    );
  }

  private async liveReturnedSerials(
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
          eq(stockReturns.kind, 'customer'),
          ne(stockReturns.status, 'cancelled'),
          ...(excludeReturnId === null
            ? []
            : [ne(stockReturnLines.stockReturnId, excludeReturnId)]),
        ),
      );
    return [...new Set(rows.map((r) => r.serialId))];
  }

  private async checkLines(
    tx: DbTransaction,
    scope: TxScope,
    deliveryOrderId: string,
    lines: readonly CustomerReturnLineBody[],
    excludeReturnId: string | null,
  ): Promise<Map<string, DeliveryLineRow>> {
    const s = scoped(scope);
    const ids = lines.map((l) => l.deliveryOrderLineId);
    if (new Set(ids).size !== ids.length) {
      throw badRequest('Each delivery line can appear once.');
    }
    const lineRows = await tx
      .select({
        id: deliveryOrderLines.id,
        lineNo: deliveryOrderLines.lineNo,
        itemId: deliveryOrderLines.itemId,
        quantity: deliveryOrderLines.quantity,
        batchId: deliveryOrderLines.batchId,
      })
      .from(deliveryOrderLines)
      .where(
        s.where(
          deliveryOrderLines,
          and(
            eq(deliveryOrderLines.deliveryOrderId, deliveryOrderId),
            inArray(deliveryOrderLines.id, ids),
          ),
        ),
      );
    if (lineRows.length !== ids.length) throw notFound('Delivery line');
    const byId = new Map(lineRows.map((l) => [l.id, l]));

    const itemIds = [...new Set(lineRows.map((l) => l.itemId))];
    const itemRows = await tx
      .select({ id: catalogItems.id, tracking: catalogItems.tracking })
      .from(catalogItems)
      .where(and(eq(catalogItems.tenantId, scope.tenantId), inArray(catalogItems.id, itemIds)));
    const trackingOf = new Map(itemRows.map((i) => [i.id, i.tracking]));

    const taken = await this.liveReturned(tx, scope, ids, excludeReturnId);
    for (const [index, line] of lines.entries()) {
      const dl = byId.get(line.deliveryOrderLineId)!;
      const already = new Dec(taken.get(dl.id) ?? '0');
      if (already.plus(new Dec(line.quantity)).greaterThan(new Dec(dl.quantity))) {
        throw overReturn();
      }
      const tracking = trackingOf.get(dl.itemId) ?? 'none';
      const n = index + 1;
      const serialIds = line.serialIds ?? [];
      if (tracking === 'serial') {
        const quantity = new Dec(line.quantity);
        const whole = quantity.mod(1).isZero();
        if (!whole || serialIds.length !== Number(quantity.toFixed(0))) {
          throw new UnprocessableEntityException({
            code: 'serials_required',
            message: `Line ${n}: choose ${line.quantity} serial numbers.`,
          });
        }
      } else if (serialIds.length > 0) {
        throw badRequest(`Line ${n}: this item has no serial numbers.`);
      }
    }

    const allSerialIds = lines.flatMap((l) => l.serialIds ?? []);
    if (allSerialIds.length > 0) {
      for (const line of lines) {
        const serialIds = line.serialIds ?? [];
        if (serialIds.length === 0) continue;
        const dl = byId.get(line.deliveryOrderLineId)!;
        const deliveredBySerialColumn = await tx
          .select({ id: stockSerials.id })
          .from(stockSerials)
          .where(
            s.where(
              stockSerials,
              and(eq(stockSerials.deliveryOrderLineId, dl.id), inArray(stockSerials.id, serialIds)),
            ),
          );
        const deliveredByTable = await tx
          .select({ serialId: deliveryOrderSerials.serialId })
          .from(deliveryOrderSerials)
          .where(
            s.where(
              deliveryOrderSerials,
              and(
                eq(deliveryOrderSerials.deliveryOrderLineId, dl.id),
                inArray(deliveryOrderSerials.serialId, serialIds),
              ),
            ),
          );
        const delivered = new Set([
          ...deliveredBySerialColumn.map((r) => r.id),
          ...deliveredByTable.map((r) => r.serialId),
        ]);
        for (const serialId of serialIds) {
          if (!delivered.has(serialId)) {
            throw new ConflictException({
              code: 'serial_not_available',
              message: 'A chosen serial number was not delivered on this line.',
            });
          }
        }
      }
      const liveSerials = await this.liveReturnedSerials(tx, scope, allSerialIds, excludeReturnId);
      if (liveSerials.length > 0) throw overReturn();
    }
    return byId;
  }
}
