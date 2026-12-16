// Delivery orders (P7 unit S28): list, view, the plan a new delivery order is made from, and the create, edit,
// reserve, release and cancel commands.
import type {
  CancelDeliveryOrderBody,
  CreateDeliveryOrderBody,
  DeliveryOrderLineBody,
  DeliveryOrderListItem,
  DeliveryOrderVersionBody,
  DeliveryOrderView,
  DeliveryPlanQuery,
  DeliveryPlanView,
  ListDeliveryOrdersQuery,
  ReserveDeliveryOrderBody,
  UpdateDeliveryOrderBody,
} from '@bos/contracts';
import {
  catalogItems,
  deliveryOrderLines,
  deliveryOrderSerials,
  deliveryOrders,
  projects,
  salesOrderLines,
  salesOrders,
  salesUnits,
  scoped,
  warehouseLocations,
  warehouses,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  ConflictException,
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import {
  DELIVERY_ORDER_AUDIT_ENTITY,
  DELIVERY_ORDER_SERIES,
  invalidTransition,
  isOverDeliveryError,
  notFound,
  overDelivery,
  unprocessable,
} from './delivery-order.rules';
import { DeliveryOrdersCaller } from './delivery-orders.caller';
import {
  customerShipTo,
  listDeliveryOrders,
  loadDeliveryOrderView,
  loadDeliveryPlan,
  takenByLine,
} from './delivery-orders.read';

type LineCheck = Map<string, { lineNo: number; warrantyMonths: number | null }>;

@Injectable()
export class DeliveryOrdersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: DeliveryOrdersCaller,
    private readonly stock: StockLedgerService,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
  ) {}

  list(query: ListDeliveryOrdersQuery): Promise<{ rows: DeliveryOrderListItem[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => listDeliveryOrders(tx, scope, query), READ_ONLY);
  }

  get(id: string): Promise<DeliveryOrderView> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.view(tx, scope, id), READ_ONLY);
  }

  plan(query: DeliveryPlanQuery): Promise<DeliveryPlanView> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => loadDeliveryPlan(tx, scope, query), READ_ONLY);
  }

  create(body: CreateDeliveryOrderBody, key: string): Promise<DeliveryOrderView> {
    return this.command('inventory.delivery.create', key, null, body, 201, async (tx, scope) => {
      const { actor } = this.caller.current();
      const order = await this.lockSalesOrder(tx, scope, body.salesOrderId);
      if (order.status !== 'confirmed') {
        throw invalidTransition('Only a confirmed sales order can be delivered.');
      }
      await this.checkWarehouse(tx, scope, body.warehouseId);
      const checked = await this.checkLines(tx, scope, order.id, body.lines, null);
      const [project] = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(
          scoped(scope).where(
            projects,
            and(eq(projects.salesOrderId, order.id), sql`${projects.status} <> 'cancelled'`),
          ),
        )
        .orderBy(asc(projects.createdAt), asc(projects.id))
        .limit(1);
      if (!order.customerPartyId) throw notFound('Sales order');
      const shipTo = body.shipTo ?? (await customerShipTo(tx, scope, order.customerPartyId));
      const [row] = await tx
        .insert(deliveryOrders)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          salesOrderId: order.id,
          customerPartyId: order.customerPartyId,
          projectId: project?.id ?? null,
          warehouseId: body.warehouseId,
          shipTo,
          contactName: body.contactName ?? null,
          contactPhone: body.contactPhone ?? null,
          plannedOn: body.plannedOn ?? null,
          createdBy: actor.id,
        })
        .returning();
      await this.insertLines(tx, scope, row!.id, order.id, body.lines, checked);
      const after = await this.view(tx, scope, row!.id);
      await this.audit.record(tx, {
        action: 'inventory.delivery.created',
        entityType: DELIVERY_ORDER_AUDIT_ENTITY,
        entityId: row!.id,
        after,
        meta: { salesOrderId: order.id, lineCount: body.lines.length },
      });
      return after;
    });
  }

  update(id: string, body: UpdateDeliveryOrderBody, key: string): Promise<DeliveryOrderView> {
    return this.command('inventory.delivery.update', key, id, body, 200, async (tx, scope) => {
      const [head] = await tx
        .select({ salesOrderId: deliveryOrders.salesOrderId })
        .from(deliveryOrders)
        .where(scoped(scope).where(deliveryOrders, eq(deliveryOrders.id, id)));
      if (!head) throw notFound('Delivery order');
      await this.lockSalesOrder(tx, scope, head.salesOrderId);
      const row = await this.lockDeliveryOrder(tx, scope, id, body.expectedVersion);
      if (row.status !== 'draft') {
        throw invalidTransition('Only a draft delivery order can be changed.');
      }
      if (body.warehouseId !== undefined) await this.checkWarehouse(tx, scope, body.warehouseId);
      if (body.lines !== undefined) {
        const checked = await this.checkLines(tx, scope, row.salesOrderId, body.lines, row.id);
        await tx
          .delete(deliveryOrderLines)
          .where(
            and(
              eq(deliveryOrderLines.tenantId, scope.tenantId),
              eq(deliveryOrderLines.organizationId, scope.organizationId),
              eq(deliveryOrderLines.deliveryOrderId, id),
            ),
          );
        await this.insertLines(tx, scope, id, row.salesOrderId, body.lines, checked);
      }
      const patch: Partial<typeof deliveryOrders.$inferInsert> = { updatedAt: new Date() };
      if (body.warehouseId !== undefined) patch.warehouseId = body.warehouseId;
      if (body.plannedOn !== undefined) patch.plannedOn = body.plannedOn;
      if (body.shipTo !== undefined) patch.shipTo = body.shipTo;
      if (body.contactName !== undefined) patch.contactName = body.contactName;
      if (body.contactPhone !== undefined) patch.contactPhone = body.contactPhone;
      await updateVersioned(tx, deliveryOrders, id, body.expectedVersion, patch);
      return this.view(tx, scope, id);
    });
  }

  reserve(id: string, body: ReserveDeliveryOrderBody, key: string): Promise<DeliveryOrderView> {
    return this.command('inventory.delivery.reserve', key, id, body, 200, async (tx, scope) => {
      const { actor } = this.caller.current();
      const row = await this.lockDeliveryOrder(tx, scope, id, body.expectedVersion);
      if (row.status !== 'draft') {
        throw invalidTransition('Only a draft delivery order can be changed.');
      }
      const docLines = await tx
        .select({
          id: deliveryOrderLines.id,
          itemId: deliveryOrderLines.itemId,
          quantity: deliveryOrderLines.quantity,
          salesOrderLineId: deliveryOrderLines.salesOrderLineId,
        })
        .from(deliveryOrderLines)
        .where(
          and(
            eq(deliveryOrderLines.tenantId, scope.tenantId),
            eq(deliveryOrderLines.organizationId, scope.organizationId),
            eq(deliveryOrderLines.deliveryOrderId, id),
          ),
        );
      this.assertReserveBody(docLines, body);
      await this.assertUnitsOnReserve(tx, scope, docLines);
      const locationIds = body.lines.map((l) => l.locationId);
      const locations = await tx
        .select({
          id: warehouseLocations.id,
          warehouseId: warehouseLocations.warehouseId,
          kind: warehouseLocations.kind,
        })
        .from(warehouseLocations)
        .where(
          and(
            eq(warehouseLocations.tenantId, scope.tenantId),
            eq(warehouseLocations.organizationId, scope.organizationId),
            inArray(warehouseLocations.id, locationIds),
          ),
        );
      const locationById = new Map(locations.map((l) => [l.id, l]));
      const lineById = new Map(docLines.map((l) => [l.id, l]));
      const seenSerials = new Set<string>();
      for (const bl of body.lines) {
        if (!lineById.has(bl.lineId)) throw unprocessable('Choose a location for every line.');
        const location = locationById.get(bl.locationId);
        if (!location || location.warehouseId !== row.warehouseId) throw notFound('Location');
        if (location.kind !== 'storage') {
          throw unprocessable('Stock can be set aside only from a storage location.');
        }
        for (const serialId of bl.serialIds ?? []) {
          const normalized = serialId.toLowerCase();
          if (seenSerials.has(normalized)) {
            throw unprocessable('Each serial number can appear once.');
          }
          seenSerials.add(normalized);
        }
      }
      await this.stock.reserve(
        tx,
        scope,
        actor,
        { sourceType: 'delivery_order', sourceId: id },
        body.lines.map((b) => {
          const line = lineById.get(b.lineId)!;
          return {
            sourceLineId: b.lineId,
            itemId: line.itemId,
            place: {
              warehouseId: row.warehouseId,
              locationId: b.locationId,
              batchId: b.batchId ?? null,
            },
            quantity: line.quantity,
            ...(b.serialIds !== undefined ? { serialIds: b.serialIds } : {}),
          };
        }),
      );
      for (const b of body.lines) {
        await tx
          .update(deliveryOrderLines)
          .set({
            locationId: b.locationId,
            batchId: b.batchId ?? null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(deliveryOrderLines.tenantId, scope.tenantId),
              eq(deliveryOrderLines.organizationId, scope.organizationId),
              eq(deliveryOrderLines.id, b.lineId),
            ),
          );
      }
      const serialValues = body.lines.flatMap((b) =>
        (b.serialIds ?? []).map((serialId) => ({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          deliveryOrderLineId: b.lineId,
          serialId,
        })),
      );
      if (serialValues.length > 0) await tx.insert(deliveryOrderSerials).values(serialValues);
      const numbered =
        row.number === null
          ? await this.numbering.issue(tx, DELIVERY_ORDER_SERIES, new Date())
          : null;
      await updateVersioned(tx, deliveryOrders, id, body.expectedVersion, {
        status: 'reserved',
        updatedAt: new Date(),
        ...(numbered
          ? { number: numbered.number, numberSeq: numbered.seq, fiscalYear: numbered.fiscalYear }
          : {}),
      });
      const after = await this.view(tx, scope, id);
      await this.audit.record(tx, {
        action: 'inventory.delivery.reserved',
        entityType: DELIVERY_ORDER_AUDIT_ENTITY,
        entityId: id,
        after,
        meta: { lineCount: body.lines.length },
      });
      return after;
    });
  }

  release(id: string, body: DeliveryOrderVersionBody, key: string): Promise<DeliveryOrderView> {
    return this.command('inventory.delivery.release', key, id, body, 200, async (tx, scope) => {
      const { actor } = this.caller.current();
      const row = await this.lockDeliveryOrder(tx, scope, id, body.expectedVersion);
      if (row.status !== 'reserved') {
        throw invalidTransition('Only a reserved delivery order can be released.');
      }
      await this.releaseStock(tx, scope, actor, row);
      await updateVersioned(tx, deliveryOrders, id, body.expectedVersion, {
        status: 'draft',
        updatedAt: new Date(),
      });
      const after = await this.view(tx, scope, id);
      await this.audit.record(tx, {
        action: 'inventory.delivery.released',
        entityType: DELIVERY_ORDER_AUDIT_ENTITY,
        entityId: id,
        after,
      });
      return after;
    });
  }

  cancel(id: string, body: CancelDeliveryOrderBody, key: string): Promise<DeliveryOrderView> {
    return this.command('inventory.delivery.cancel', key, id, body, 200, async (tx, scope) => {
      const { actor } = this.caller.current();
      const row = await this.lockDeliveryOrder(tx, scope, id, body.expectedVersion);
      if (row.status !== 'draft' && row.status !== 'reserved') {
        throw invalidTransition('This delivery order can no longer be cancelled.');
      }
      if (row.status === 'reserved') await this.releaseStock(tx, scope, actor, row);
      await updateVersioned(tx, deliveryOrders, id, body.expectedVersion, {
        status: 'cancelled',
        cancelledAt: new Date(),
        cancelledBy: actor.id,
        cancelReason: body.reason,
        updatedAt: new Date(),
      });
      const after = await this.view(tx, scope, id);
      await this.audit.record(tx, {
        action: 'inventory.delivery.cancelled',
        entityType: DELIVERY_ORDER_AUDIT_ENTITY,
        entityId: id,
        after,
        meta: { reason: body.reason },
      });
      return after;
    });
  }

  private opts() {
    const { principal } = this.caller.current();
    return {
      showCost: can(principal, 'inventory.cost.read').allowed,
      mayPrepare: can(principal, 'inventory.delivery.prepare').allowed,
      mayDispatch: can(principal, 'inventory.delivery.dispatch').allowed,
      mayAcknowledge: can(principal, 'inventory.delivery.acknowledge').allowed,
      mayReturn: can(principal, 'inventory.return.manage').allowed,
    };
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope) }),
      );
      return done.response;
    });
  }

  private view(tx: DbTransaction, scope: TxScope, id: string): Promise<DeliveryOrderView> {
    return loadDeliveryOrderView(tx, scope, id, this.opts());
  }

  private async lockSalesOrder(tx: DbTransaction, scope: TxScope, salesOrderId: string) {
    const [row] = await tx
      .select()
      .from(salesOrders)
      .where(scoped(scope).where(salesOrders, eq(salesOrders.id, salesOrderId)))
      .for('no key update');
    if (!row) throw notFound('Sales order');
    return row;
  }

  private async lockDeliveryOrder(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    expectedVersion: number,
  ) {
    const [row] = await tx
      .select()
      .from(deliveryOrders)
      .where(scoped(scope).where(deliveryOrders, eq(deliveryOrders.id, id)))
      .for('update');
    if (!row) throw notFound('Delivery order');
    if (row.version !== expectedVersion) {
      throw new ConflictException({
        code: 'conflict',
        message: 'This record was changed by someone else; reload it and try again',
      });
    }
    return row;
  }

  private async checkWarehouse(tx: DbTransaction, scope: TxScope, warehouseId: string) {
    const [row] = await tx
      .select({ status: warehouses.status })
      .from(warehouses)
      .where(scoped(scope).where(warehouses, eq(warehouses.id, warehouseId)));
    if (!row) throw notFound('Warehouse');
    if (row.status === 'retired') throw unprocessable('This warehouse is retired.');
  }

  private async canonicalUnitIds(
    tx: DbTransaction,
    scope: TxScope,
    uoms: readonly string[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(uoms.map((u) => u.toLowerCase()))];
    const rows = await tx
      .select({ id: salesUnits.id, code: salesUnits.code })
      .from(salesUnits)
      .where(eq(salesUnits.tenantId, scope.tenantId));
    const out = new Map<string, string>();
    for (const uom of unique) {
      const matches = rows.filter((r) => r.code.toLowerCase() === uom);
      if (matches.length !== 1) {
        throw unprocessable('The unit on the order line is not recognized.');
      }
      out.set(uom, matches[0]!.id);
    }
    return out;
  }

  private async checkLines(
    tx: DbTransaction,
    scope: TxScope,
    salesOrderId: string,
    lines: readonly DeliveryOrderLineBody[],
    excludeDeliveryOrderId: string | null,
  ): Promise<LineCheck> {
    const ids = lines.map((l) => l.salesOrderLineId);
    if (new Set(ids).size !== ids.length) throw unprocessable('Each order line can appear once.');
    const orderLines = await tx
      .select({
        id: salesOrderLines.id,
        lineNo: salesOrderLines.lineNo,
        supplyKind: salesOrderLines.supplyKind,
        catalogItemId: salesOrderLines.catalogItemId,
        quantity: salesOrderLines.quantity,
        uom: salesOrderLines.uom,
      })
      .from(salesOrderLines)
      .where(
        and(
          eq(salesOrderLines.tenantId, scope.tenantId),
          eq(salesOrderLines.organizationId, scope.organizationId),
          eq(salesOrderLines.salesOrderId, salesOrderId),
          inArray(salesOrderLines.id, ids),
        ),
      );
    if (orderLines.length !== ids.length) throw notFound('Order line');
    const orderById = new Map(orderLines.map((l) => [l.id, l]));
    const unitIds = await this.canonicalUnitIds(
      tx,
      scope,
      orderLines.map((l) => l.uom),
    );
    const itemIds = lines.map((l) => l.itemId);
    const items = await tx
      .select({
        id: catalogItems.id,
        code: catalogItems.code,
        name: catalogItems.name,
        itemType: catalogItems.itemType,
        status: catalogItems.status,
        warrantyMonths: catalogItems.warrantyMonths,
        unitId: catalogItems.unitId,
      })
      .from(catalogItems)
      .where(and(eq(catalogItems.tenantId, scope.tenantId), inArray(catalogItems.id, itemIds)));
    const itemById = new Map(items.map((i) => [i.id, i]));
    const checked: LineCheck = new Map();
    for (const bodyLine of lines) {
      const orderLine = orderById.get(bodyLine.salesOrderLineId)!;
      if (orderLine.supplyKind === 'service') {
        throw unprocessable(
          `Line ${orderLine.lineNo} of the order is a service and is not delivered from stock.`,
        );
      }
      if (orderLine.catalogItemId !== null && orderLine.catalogItemId !== bodyLine.itemId) {
        throw unprocessable(`Line ${orderLine.lineNo} of the order is for another item.`);
      }
      const item = itemById.get(bodyLine.itemId);
      if (!item) throw notFound('Item');
      if (item.itemType !== 'stock') {
        throw new UnprocessableEntityException({
          code: 'item_not_stock',
          message: `${item.code} ${item.name} is not a stock item.`,
        });
      }
      if (item.status === 'retired') {
        throw new UnprocessableEntityException({
          code: 'item_retired',
          message: `${item.code} ${item.name} is retired.`,
        });
      }
      const orderUnitId = unitIds.get(orderLine.uom.toLowerCase());
      if (!orderUnitId || orderUnitId !== item.unitId) {
        throw unprocessable(
          `Line ${orderLine.lineNo} of the order uses a different unit than the item.`,
        );
      }
      checked.set(bodyLine.salesOrderLineId, {
        lineNo: orderLine.lineNo,
        warrantyMonths: item.warrantyMonths,
      });
    }
    const taken = await takenByLine(tx, scope, ids, excludeDeliveryOrderId);
    for (const bodyLine of lines) {
      const orderLine = orderById.get(bodyLine.salesOrderLineId)!;
      if (
        new Dec(taken.get(bodyLine.salesOrderLineId) ?? '0')
          .plus(bodyLine.quantity)
          .gt(orderLine.quantity)
      ) {
        throw overDelivery();
      }
    }
    return checked;
  }

  private async insertLines(
    tx: DbTransaction,
    scope: TxScope,
    deliveryOrderId: string,
    salesOrderId: string,
    lines: readonly DeliveryOrderLineBody[],
    checked: LineCheck,
  ) {
    try {
      await tx.insert(deliveryOrderLines).values(
        lines.map((line, index) => ({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          deliveryOrderId,
          salesOrderId,
          lineNo: index + 1,
          salesOrderLineId: line.salesOrderLineId,
          itemId: line.itemId,
          quantity: line.quantity,
          warrantyMonths: checked.get(line.salesOrderLineId)?.warrantyMonths ?? null,
        })),
      );
    } catch (error) {
      if (isOverDeliveryError(error)) throw overDelivery();
      throw error;
    }
  }

  private assertReserveBody(docLines: readonly { id: string }[], body: ReserveDeliveryOrderBody) {
    if (body.lines.length !== docLines.length)
      throw unprocessable('Choose a location for every line.');
    const docIds = new Set(docLines.map((l) => l.id));
    const seen = new Set<string>();
    for (const bl of body.lines) {
      if (!docIds.has(bl.lineId) || seen.has(bl.lineId)) {
        throw unprocessable('Choose a location for every line.');
      }
      seen.add(bl.lineId);
    }
  }

  private async assertUnitsOnReserve(
    tx: DbTransaction,
    scope: TxScope,
    docLines: readonly { salesOrderLineId: string; itemId: string }[],
  ) {
    const orderLineIds = docLines.map((l) => l.salesOrderLineId);
    const orderLines = await tx
      .select({ id: salesOrderLines.id, lineNo: salesOrderLines.lineNo, uom: salesOrderLines.uom })
      .from(salesOrderLines)
      .where(
        and(
          eq(salesOrderLines.tenantId, scope.tenantId),
          eq(salesOrderLines.organizationId, scope.organizationId),
          inArray(salesOrderLines.id, orderLineIds),
        ),
      );
    const orderById = new Map(orderLines.map((l) => [l.id, l]));
    const unitIds = await this.canonicalUnitIds(
      tx,
      scope,
      orderLines.map((l) => l.uom),
    );
    const items = await tx
      .select({ id: catalogItems.id, unitId: catalogItems.unitId })
      .from(catalogItems)
      .where(
        and(
          eq(catalogItems.tenantId, scope.tenantId),
          inArray(
            catalogItems.id,
            docLines.map((l) => l.itemId),
          ),
        ),
      );
    const itemById = new Map(items.map((i) => [i.id, i]));
    for (const line of docLines) {
      const orderLine = orderById.get(line.salesOrderLineId)!;
      const item = itemById.get(line.itemId);
      const orderUnitId = unitIds.get(orderLine.uom.toLowerCase());
      if (!item || !orderUnitId || orderUnitId !== item.unitId) {
        throw unprocessable(
          `Line ${orderLine.lineNo} of the order uses a different unit than the item.`,
        );
      }
    }
  }

  private async releaseStock(tx: DbTransaction, scope: TxScope, actor: Actor, row: { id: string }) {
    const lines = await tx
      .select({ id: deliveryOrderLines.id })
      .from(deliveryOrderLines)
      .where(
        and(
          eq(deliveryOrderLines.tenantId, scope.tenantId),
          eq(deliveryOrderLines.organizationId, scope.organizationId),
          eq(deliveryOrderLines.deliveryOrderId, row.id),
        ),
      );
    const lineIds = lines.map((l) => l.id);
    const serialRows =
      lineIds.length === 0
        ? []
        : await tx
            .select({
              lineId: deliveryOrderSerials.deliveryOrderLineId,
              serialId: deliveryOrderSerials.serialId,
            })
            .from(deliveryOrderSerials)
            .where(
              and(
                eq(deliveryOrderSerials.tenantId, scope.tenantId),
                eq(deliveryOrderSerials.organizationId, scope.organizationId),
                inArray(deliveryOrderSerials.deliveryOrderLineId, lineIds),
              ),
            );
    const serialsOf = (lineId: string) =>
      serialRows.filter((s) => s.lineId === lineId).map((s) => s.serialId);
    await this.stock.release(
      tx,
      scope,
      actor,
      { sourceType: 'delivery_order', sourceId: row.id },
      lines.map((l) => {
        const serialIds = serialsOf(l.id);
        return {
          sourceLineId: l.id,
          ...(serialIds.length > 0 ? { serialIds } : {}),
        };
      }),
    );
    if (lineIds.length > 0) {
      await tx
        .delete(deliveryOrderSerials)
        .where(
          and(
            eq(deliveryOrderSerials.tenantId, scope.tenantId),
            eq(deliveryOrderSerials.organizationId, scope.organizationId),
            inArray(deliveryOrderSerials.deliveryOrderLineId, lineIds),
          ),
        );
      await tx
        .update(deliveryOrderLines)
        .set({ locationId: null, batchId: null, updatedAt: new Date() })
        .where(
          and(
            eq(deliveryOrderLines.tenantId, scope.tenantId),
            eq(deliveryOrderLines.organizationId, scope.organizationId),
            eq(deliveryOrderLines.deliveryOrderId, row.id),
          ),
        );
    }
  }
}
