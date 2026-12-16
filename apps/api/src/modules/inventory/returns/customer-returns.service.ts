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
  invoices,
  scoped,
  stockAdjustments,
  stockReturnLines,
  stockReturnSerials,
  stockReturns,
  stockSerials,
  warehouseLocations,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Dec } from '@bos/money-rules';
import {
  ConflictException,
  Inject,
  Injectable,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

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
  lineDecision,
  notFound,
  overReturn,
  returnLineValue,
} from './stock-return.rules';
import { buildCustomerReturnPostingEvent } from './stock-return.posting';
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
    return this.command(
      'inventory.return.receive',
      key,
      id,
      body,
      200,
      async (tx, scope, actor) => {
        const s = scoped(scope);
        const row = await this.lockReturn(tx, scope, id, body.expectedVersion);
        if (row.kind !== 'customer' || row.status !== 'authorised') {
          throw invalidTransition('This return cannot be received now.');
        }
        const [quarantine] = await tx
          .select({ id: warehouseLocations.id })
          .from(warehouseLocations)
          .where(
            s.where(
              warehouseLocations,
              and(
                eq(warehouseLocations.warehouseId, row.warehouseId),
                eq(warehouseLocations.kind, 'quarantine'),
                eq(warehouseLocations.status, 'active'),
              ),
            ),
          );
        if (!quarantine) throw invalidTransition('This warehouse has no quarantine location.');

        const lines = await tx
          .select({
            id: stockReturnLines.id,
            quantity: stockReturnLines.quantity,
            itemId: stockReturnLines.itemId,
            batchId: stockReturnLines.batchId,
            deliveryOrderLineId: stockReturnLines.deliveryOrderLineId,
            deliveredQuantity: deliveryOrderLines.quantity,
            deliveredCostNpr: deliveryOrderLines.costNpr,
            tracking: catalogItems.tracking,
            categoryId: catalogItems.categoryId,
          })
          .from(stockReturnLines)
          .innerJoin(
            deliveryOrderLines,
            and(
              eq(deliveryOrderLines.tenantId, stockReturnLines.tenantId),
              eq(deliveryOrderLines.organizationId, stockReturnLines.organizationId),
              eq(deliveryOrderLines.id, stockReturnLines.deliveryOrderLineId),
            ),
          )
          .innerJoin(
            catalogItems,
            and(
              eq(catalogItems.tenantId, stockReturnLines.tenantId),
              eq(catalogItems.id, stockReturnLines.itemId),
            ),
          )
          .where(s.where(stockReturnLines, eq(stockReturnLines.stockReturnId, id)))
          .orderBy(asc(stockReturnLines.lineNo));
        const lineIds = lines.map((l) => l.id);
        const serialRows =
          lineIds.length === 0
            ? []
            : await tx
                .select({
                  lineId: stockReturnSerials.stockReturnLineId,
                  serialId: stockReturnSerials.serialId,
                  costNpr: stockSerials.costNpr,
                })
                .from(stockReturnSerials)
                .innerJoin(
                  stockSerials,
                  and(
                    eq(stockSerials.tenantId, stockReturnSerials.tenantId),
                    eq(stockSerials.organizationId, stockReturnSerials.organizationId),
                    eq(stockSerials.id, stockReturnSerials.serialId),
                  ),
                )
                .where(
                  s.where(
                    stockReturnSerials,
                    inArray(stockReturnSerials.stockReturnLineId, lineIds),
                  ),
                );
        const serialsByLine = new Map<string, { serialId: string; costNpr: string }[]>();
        for (const serial of serialRows) {
          const list = serialsByLine.get(serial.lineId) ?? [];
          list.push({ serialId: serial.serialId, costNpr: serial.costNpr });
          serialsByLine.set(serial.lineId, list);
        }

        const deliveryLineIds = [
          ...new Set(lines.flatMap((l) => (l.deliveryOrderLineId ? [l.deliveryOrderLineId] : []))),
        ];
        const alreadyRows =
          deliveryLineIds.length === 0
            ? []
            : await tx
                .select({
                  deliveryOrderLineId: stockReturnLines.deliveryOrderLineId,
                  quantity: sql<string>`sum(${stockReturnLines.quantity})`,
                  valueNpr: sql<string>`coalesce(sum(${stockReturnLines.valueNpr}), 0)`,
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
                    inArray(stockReturnLines.deliveryOrderLineId, deliveryLineIds),
                    eq(stockReturns.kind, 'customer'),
                    inArray(stockReturns.status, ['received', 'closed']),
                    ne(stockReturnLines.stockReturnId, id),
                  ),
                )
                .groupBy(stockReturnLines.deliveryOrderLineId);
        const already = new Map(
          alreadyRows.flatMap((r) =>
            r.deliveryOrderLineId === null
              ? []
              : [[r.deliveryOrderLineId, { quantity: r.quantity, valueNpr: r.valueNpr }] as const],
          ),
        );

        const values = new Map<string, string>();
        const stockLines = [];
        for (const line of lines) {
          if (line.deliveredCostNpr === null) {
            throw new Error('customer return: the delivery line has no cost; was it dispatched?');
          }
          if (line.categoryId === null) {
            throw new Error(`customer return line ${line.id}: its item has no category`);
          }
          const serials = serialsByLine.get(line.id) ?? [];
          const prior = line.deliveryOrderLineId
            ? (already.get(line.deliveryOrderLineId) ?? { quantity: '0', valueNpr: '0.00' })
            : { quantity: '0', valueNpr: '0.00' };
          const value = returnLineValue({
            tracking: line.tracking,
            quantity: line.quantity,
            deliveredQuantity: line.deliveredQuantity,
            deliveredCostNpr: line.deliveredCostNpr,
            returnedQuantity: prior.quantity,
            returnedValueNpr: prior.valueNpr,
            serialCosts: serials.map((x) => x.costNpr),
          });
          values.set(line.id, value);
          stockLines.push({
            sourceLineId: line.id,
            movementType: 'customer_return' as const,
            itemId: line.itemId,
            place: {
              warehouseId: row.warehouseId,
              locationId: quarantine.id,
              batchId: line.batchId,
            },
            quantity: line.quantity,
            valueNpr: value,
            ...(line.tracking === 'serial'
              ? { returningSerialIds: serials.map((x) => x.serialId) }
              : {}),
          });
        }

        await this.stock.postIn(
          tx,
          scope,
          actor,
          { sourceType: 'stock_return', sourceId: id, occurredOn: body.receivedOn },
          stockLines,
        );
        const now = this.clock();
        for (const line of lines) {
          await tx
            .update(stockReturnLines)
            .set({ valueNpr: values.get(line.id), locationId: quarantine.id, updatedAt: now })
            .where(s.where(stockReturnLines, eq(stockReturnLines.id, line.id)));
        }
        const projectId = row.deliveryOrderId
          ? ((
              await tx
                .select({ projectId: deliveryOrders.projectId })
                .from(deliveryOrders)
                .where(s.where(deliveryOrders, eq(deliveryOrders.id, row.deliveryOrderId)))
            )[0]?.projectId ?? null)
          : null;
        const event = buildCustomerReturnPostingEvent({
          returnId: id,
          number: row.number ?? '',
          receivedOn: body.receivedOn,
          customerPartyId: row.partyId,
          projectId,
          lines: lines.map((l) => ({
            valueNpr: values.get(l.id)!,
            categoryId: l.categoryId!,
          })),
        });
        if (event !== null) await this.posting.post(tx, scope, actor, event);
        await this.bump(tx, scope, id, {
          status: 'received',
          receivedOn: body.receivedOn,
          receivedAt: now,
          receivedBy: actor.id,
        });
        await this.audit.record(tx, {
          action: 'inventory.return.received',
          entityType: STOCK_RETURN_AUDIT_ENTITY,
          entityId: id,
          after: { status: 'received', receivedOn: body.receivedOn },
        });
        return this.read.view(tx, scope, id, this.read.opts());
      },
    );
  }

  dispose(
    id: string,
    lineId: string,
    body: DisposeStockReturnLineBody,
    key: string,
  ): Promise<StockReturnView> {
    return this.command(
      'inventory.return.dispose',
      key,
      id,
      body,
      200,
      async (tx, scope, actor) => {
        const s = scoped(scope);
        const row = await this.lockReturn(tx, scope, id, body.expectedVersion);
        if (row.kind !== 'customer' || row.status !== 'received') {
          throw invalidTransition('This return cannot be decided now.');
        }
        const [line] = await tx
          .select()
          .from(stockReturnLines)
          .where(
            s.where(
              stockReturnLines,
              and(eq(stockReturnLines.id, lineId), eq(stockReturnLines.stockReturnId, id)),
            ),
          )
          .for('update');
        if (!line) throw notFound('Return line');
        let adjustmentStatus:
          'draft' | 'pending_approval' | 'approved' | 'rejected' | 'discarded' | null = null;
        if (line.disposition === 'scrap' && line.dispositionDocumentId) {
          const [adj] = await tx
            .select({ status: stockAdjustments.status })
            .from(stockAdjustments)
            .where(s.where(stockAdjustments, eq(stockAdjustments.id, line.dispositionDocumentId)));
          adjustmentStatus = adj?.status ?? null;
        }
        const state = lineDecision({
          disposition: line.disposition,
          dispositionDocumentId: line.dispositionDocumentId,
          dispositionAt: line.dispositionAt,
          adjustmentStatus,
        });
        if (state === 'decided') {
          throw invalidTransition('This line has already been decided.');
        }
        if (state === 'scrap_open') {
          throw invalidTransition('The scrap adjustment of this line is still open.');
        }
        if (body.toLocationId !== undefined && body.disposition !== 'restock') {
          throw badRequest('A location is only for Restock.');
        }
        const [item] = await tx
          .select({ tracking: catalogItems.tracking })
          .from(catalogItems)
          .where(and(eq(catalogItems.tenantId, scope.tenantId), eq(catalogItems.id, line.itemId)));
        const tracking = item?.tracking ?? 'none';
        const serialRows =
          tracking === 'serial'
            ? await tx
                .select({ id: stockSerials.id, serialNo: stockSerials.serialNo })
                .from(stockReturnSerials)
                .innerJoin(
                  stockSerials,
                  and(
                    eq(stockSerials.tenantId, stockReturnSerials.tenantId),
                    eq(stockSerials.organizationId, stockReturnSerials.organizationId),
                    eq(stockSerials.id, stockReturnSerials.serialId),
                  ),
                )
                .where(
                  s.where(stockReturnSerials, eq(stockReturnSerials.stockReturnLineId, line.id)),
                )
                .orderBy(asc(sql`lower(${stockSerials.serialNo})`))
            : [];
        const now = this.clock();
        const today = kathmanduDateString(now);
        let documentId: string | null = null;
        if (body.disposition === 'restock') {
          if (!body.toLocationId) throw badRequest('Choose the location to restock into.');
          const [loc] = await tx
            .select()
            .from(warehouseLocations)
            .where(s.where(warehouseLocations, eq(warehouseLocations.id, body.toLocationId)));
          if (!loc || loc.warehouseId !== row.warehouseId) throw notFound('Location');
          if (loc.kind !== 'storage' || loc.status !== 'active') {
            throw badRequest('Stock can be restocked only into a storage location.');
          }
          if (!line.locationId) {
            throw new Error('customer return: the line has no location to move from');
          }
          await this.stock.move(
            tx,
            scope,
            actor,
            { sourceType: 'stock_return', sourceId: id, occurredOn: today },
            [
              {
                sourceLineId: line.id,
                itemId: line.itemId,
                from: {
                  warehouseId: row.warehouseId,
                  locationId: line.locationId,
                  batchId: line.batchId,
                },
                to: {
                  warehouseId: row.warehouseId,
                  locationId: body.toLocationId,
                  batchId: line.batchId,
                },
                quantity: line.quantity,
                ...(tracking === 'serial' ? { serialIds: serialRows.map((x) => x.id) } : {}),
              },
            ],
          );
          await tx
            .update(stockReturnLines)
            .set({
              disposition: 'restock',
              dispositionDocumentId: null,
              dispositionAt: now,
              updatedAt: now,
            })
            .where(s.where(stockReturnLines, eq(stockReturnLines.id, line.id)));
        } else if (body.disposition === 'scrap') {
          if (!line.locationId) {
            throw new Error('customer return: the line has no location to scrap from');
          }
          const created = await this.adjustments.createFromSource(tx, scope, actor, {
            source: 'return',
            sourceId: id,
            reasonCode: 'scrap',
            warehouseId: row.warehouseId,
            note: `Scrap from customer return ${row.number ?? ''}, line ${line.lineNo}`,
            occurredOn: null,
            evidenceDocumentIds: [],
            sodUserIds: [],
            lines: [
              {
                itemId: line.itemId,
                locationId: line.locationId,
                ...(line.batchId ? { batchId: line.batchId } : {}),
                quantityDelta: new Dec(line.quantity).negated().toFixed(4),
                ...(tracking === 'serial' ? { serialNos: serialRows.map((x) => x.serialNo) } : {}),
              },
            ],
            submit: false,
          });
          documentId = created.id;
          await tx
            .update(stockReturnLines)
            .set({
              disposition: 'scrap',
              dispositionDocumentId: created.id,
              dispositionAt: null,
              updatedAt: now,
            })
            .where(s.where(stockReturnLines, eq(stockReturnLines.id, line.id)));
        } else {
          await tx
            .update(stockReturnLines)
            .set({
              disposition: 'return_to_vendor',
              dispositionDocumentId: null,
              dispositionAt: null,
              updatedAt: now,
            })
            .where(s.where(stockReturnLines, eq(stockReturnLines.id, line.id)));
        }
        await this.bump(tx, scope, id, {});
        await this.audit.record(tx, {
          action: 'inventory.return.line_decided',
          entityType: STOCK_RETURN_AUDIT_ENTITY,
          entityId: id,
          meta: { lineId, disposition: body.disposition, documentId },
        });
        await this.closeIfDone(tx, scope, id, now);
        return this.read.view(tx, scope, id, this.read.opts());
      },
    );
  }

  linkCredit(id: string, body: LinkStockReturnCreditBody, key: string): Promise<StockReturnView> {
    return this.command('inventory.return.credit', key, id, body, 200, async (tx, scope) => {
      const s = scoped(scope);
      const row = await this.lockReturn(tx, scope, id, body.expectedVersion);
      if (row.kind !== 'customer' || !['authorised', 'received', 'closed'].includes(row.status)) {
        throw invalidTransition('This return cannot be linked to a credit note now.');
      }
      if (row.creditDocumentId !== null) {
        throw new ConflictException({
          code: 'conflict',
          message: 'A credit note is already linked to this return.',
        });
      }
      const [invoice] = await tx
        .select({ id: invoices.id })
        .from(invoices)
        .where(
          s.where(
            invoices,
            and(
              eq(invoices.id, body.creditDocumentId),
              eq(invoices.kind, 'credit_note'),
              eq(invoices.customerPartyId, row.partyId),
              ne(invoices.status, 'discarded'),
            ),
          ),
        );
      if (!invoice) throw notFound('Credit note');
      await this.bump(tx, scope, id, { creditDocumentId: body.creditDocumentId });
      await this.audit.record(tx, {
        action: 'inventory.return.credit_linked',
        entityType: STOCK_RETURN_AUDIT_ENTITY,
        entityId: id,
        meta: { creditDocumentId: body.creditDocumentId },
      });
      return this.read.view(tx, scope, id, this.read.opts());
    });
  }

  /** The decided handler for adjustments with source 'return' (registered by ReturnsModule). */
  async onScrapDecided(
    tx: DbTransaction,
    scope: TxScope,
    adjustment: { id: string; sourceId: string | null; status: 'approved' | 'rejected' },
  ): Promise<void> {
    const s = scoped(scope);
    const [line] = await tx
      .select()
      .from(stockReturnLines)
      .where(
        s.where(
          stockReturnLines,
          and(
            eq(stockReturnLines.dispositionDocumentId, adjustment.id),
            eq(stockReturnLines.disposition, 'scrap'),
          ),
        ),
      )
      .for('update');
    if (!line) return;
    const now = this.clock();
    if (adjustment.status === 'approved') {
      await tx
        .update(stockReturnLines)
        .set({ dispositionAt: now, updatedAt: now })
        .where(s.where(stockReturnLines, eq(stockReturnLines.id, line.id)));
      await this.bump(tx, scope, line.stockReturnId, {});
      await this.closeIfDone(tx, scope, line.stockReturnId, now);
    } else {
      await tx
        .update(stockReturnLines)
        .set({ disposition: null, dispositionDocumentId: null, updatedAt: now })
        .where(s.where(stockReturnLines, eq(stockReturnLines.id, line.id)));
      await this.bump(tx, scope, line.stockReturnId, {});
    }
    await this.audit.record(tx, {
      action: 'inventory.return.line_decided',
      entityType: STOCK_RETURN_AUDIT_ENTITY,
      entityId: line.stockReturnId,
      meta: { lineId: line.id, disposition: 'scrap', outcome: adjustment.status },
    });
  }

  /** For S35: a vendor return was opened from a customer-return line with disposition return_to_vendor. */
  async completeVendorDisposition(
    tx: DbTransaction,
    scope: TxScope,
    lineId: string,
    vendorReturnId: string,
  ): Promise<void> {
    const s = scoped(scope);
    const [line] = await tx
      .select()
      .from(stockReturnLines)
      .where(s.where(stockReturnLines, eq(stockReturnLines.id, lineId)))
      .for('update');
    if (!line) throw notFound('Return line');
    if (line.disposition !== 'return_to_vendor' || line.dispositionDocumentId !== null) {
      throw invalidTransition('This line has already been decided.');
    }
    const now = this.clock();
    await tx
      .update(stockReturnLines)
      .set({ dispositionDocumentId: vendorReturnId, dispositionAt: now, updatedAt: now })
      .where(s.where(stockReturnLines, eq(stockReturnLines.id, lineId)));
    await this.bump(tx, scope, line.stockReturnId, {});
    await this.closeIfDone(tx, scope, line.stockReturnId, now);
  }

  private async closeIfDone(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    now: Date,
  ): Promise<void> {
    const s = scoped(scope);
    const [remaining] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(stockReturnLines)
      .where(
        s.where(
          stockReturnLines,
          and(eq(stockReturnLines.stockReturnId, id), isNull(stockReturnLines.dispositionAt)),
        ),
      );
    if (Number(remaining?.n ?? 0) > 0) return;
    const [head] = await tx
      .select({ status: stockReturns.status })
      .from(stockReturns)
      .where(s.where(stockReturns, eq(stockReturns.id, id)));
    if (head?.status !== 'received') return;
    await this.bump(tx, scope, id, { status: 'closed', closedAt: now });
    await this.audit.record(tx, {
      action: 'inventory.return.closed',
      entityType: STOCK_RETURN_AUDIT_ENTITY,
      entityId: id,
      after: { status: 'closed' },
    });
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
