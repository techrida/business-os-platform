// Reads of delivery orders (P7 unit S28; names/supply/api.md 3.14). Plain functions that run in the caller's
// transaction: the view, the list, the plan a new delivery order is made from, the quantity other delivery orders
// already hold per sales order line, and the customer's address snapshot.
import {
  CountryCodeSchema,
  type DeliveryOrderListItem,
  type DeliveryOrderView,
  type DeliveryPlanQuery,
  type DeliveryPlanView,
  type ListDeliveryOrdersQuery,
  type PrintAddress,
} from '@bos/contracts';
import {
  catalogItems,
  customers,
  deliveryOrderLines,
  deliveryOrderSerials,
  deliveryOrders,
  salesOrderLines,
  salesOrders,
  salesUnits,
  scoped,
  stockBatches,
  stockSerials,
  vSalesOrderLineDelivery,
  warehouses,
  warehouseLocations,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { ConflictException } from '@nestjs/common';
import { and, asc, count, desc, eq, ilike, inArray, ne, or, sql, type SQL } from 'drizzle-orm';

import { can, type Principal } from '../../../platform/authz/can';
import { escapeLike } from '../../customers/customers.normalize';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import {
  deliveryCan,
  invalidTransition,
  notFound,
  remainingQuantity,
} from './delivery-order.rules';
import { deliveryNoteStatus } from './render/delivery-note-state';

export type DeliveryViewOpts = {
  showCost: boolean;
  mayPrepare: boolean;
  mayDispatch: boolean;
  mayAcknowledge: boolean;
  mayReturn: boolean;
};

export function deliveryViewOpts(principal: Principal): DeliveryViewOpts {
  return {
    showCost: can(principal, 'inventory.cost.read').allowed,
    mayPrepare: can(principal, 'inventory.delivery.prepare').allowed,
    mayDispatch: can(principal, 'inventory.delivery.dispatch').allowed,
    mayAcknowledge: can(principal, 'inventory.delivery.acknowledge').allowed,
    mayReturn: can(principal, 'inventory.return.manage').allowed,
  };
}

export async function lockDeliveryOrder(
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

export async function loadDeliveryOrderView(
  tx: DbTransaction,
  scope: TxScope,
  id: string,
  opts: DeliveryViewOpts,
): Promise<DeliveryOrderView> {
  const [head] = await tx
    .select({
      id: deliveryOrders.id,
      number: deliveryOrders.number,
      salesOrderId: deliveryOrders.salesOrderId,
      salesOrderNumber: salesOrders.number,
      customerName: customers.legalName,
      warehouseCode: warehouses.code,
      plannedOn: deliveryOrders.plannedOn,
      status: deliveryOrders.status,
      dispatchedAt: deliveryOrders.dispatchedAt,
      customerPartyId: deliveryOrders.customerPartyId,
      projectId: deliveryOrders.projectId,
      warehouseId: deliveryOrders.warehouseId,
      shipTo: deliveryOrders.shipTo,
      contactName: deliveryOrders.contactName,
      contactPhone: deliveryOrders.contactPhone,
      holdState: deliveryOrders.holdState,
      dispatchedOn: deliveryOrders.dispatchedOn,
      carrierNote: deliveryOrders.carrierNote,
      acknowledgedAt: deliveryOrders.acknowledgedAt,
      receivedByName: deliveryOrders.receivedByName,
      ackDocumentId: deliveryOrders.ackDocumentId,
      cancelledAt: deliveryOrders.cancelledAt,
      cancelReason: deliveryOrders.cancelReason,
      version: deliveryOrders.version,
    })
    .from(deliveryOrders)
    .innerJoin(
      salesOrders,
      and(
        eq(salesOrders.tenantId, deliveryOrders.tenantId),
        eq(salesOrders.organizationId, deliveryOrders.organizationId),
        eq(salesOrders.id, deliveryOrders.salesOrderId),
      ),
    )
    .innerJoin(
      customers,
      and(
        eq(customers.tenantId, deliveryOrders.tenantId),
        eq(customers.id, deliveryOrders.customerPartyId),
      ),
    )
    .innerJoin(
      warehouses,
      and(
        eq(warehouses.tenantId, deliveryOrders.tenantId),
        eq(warehouses.organizationId, deliveryOrders.organizationId),
        eq(warehouses.id, deliveryOrders.warehouseId),
      ),
    )
    .where(scoped(scope).where(deliveryOrders, eq(deliveryOrders.id, id)));
  if (!head?.customerPartyId) throw notFound('Delivery order');

  const lineRows = await tx
    .select({
      id: deliveryOrderLines.id,
      lineNo: deliveryOrderLines.lineNo,
      salesOrderLineId: deliveryOrderLines.salesOrderLineId,
      description: salesOrderLines.description,
      itemId: deliveryOrderLines.itemId,
      itemCode: catalogItems.code,
      itemName: catalogItems.name,
      tracking: catalogItems.tracking,
      unitCode: salesUnits.code,
      quantity: deliveryOrderLines.quantity,
      orderedQuantity: vSalesOrderLineDelivery.orderedQuantity,
      dispatchedQuantity: vSalesOrderLineDelivery.dispatchedQuantity,
      returnedQuantity: vSalesOrderLineDelivery.returnedQuantity,
      locationId: deliveryOrderLines.locationId,
      locationCode: warehouseLocations.code,
      batchId: deliveryOrderLines.batchId,
      batchNo: stockBatches.batchNo,
      costNpr: deliveryOrderLines.costNpr,
      warrantyMonths: deliveryOrderLines.warrantyMonths,
    })
    .from(deliveryOrderLines)
    .innerJoin(
      catalogItems,
      and(
        eq(catalogItems.tenantId, deliveryOrderLines.tenantId),
        eq(catalogItems.id, deliveryOrderLines.itemId),
      ),
    )
    .innerJoin(
      salesUnits,
      and(eq(salesUnits.tenantId, catalogItems.tenantId), eq(salesUnits.id, catalogItems.unitId)),
    )
    .innerJoin(
      salesOrderLines,
      and(
        eq(salesOrderLines.tenantId, deliveryOrderLines.tenantId),
        eq(salesOrderLines.organizationId, deliveryOrderLines.organizationId),
        eq(salesOrderLines.id, deliveryOrderLines.salesOrderLineId),
      ),
    )
    .innerJoin(
      vSalesOrderLineDelivery,
      and(
        eq(vSalesOrderLineDelivery.tenantId, deliveryOrderLines.tenantId),
        eq(vSalesOrderLineDelivery.organizationId, deliveryOrderLines.organizationId),
        eq(vSalesOrderLineDelivery.salesOrderLineId, deliveryOrderLines.salesOrderLineId),
      ),
    )
    .leftJoin(
      warehouseLocations,
      and(
        eq(warehouseLocations.tenantId, deliveryOrderLines.tenantId),
        eq(warehouseLocations.organizationId, deliveryOrderLines.organizationId),
        eq(warehouseLocations.id, deliveryOrderLines.locationId),
      ),
    )
    .leftJoin(
      stockBatches,
      and(
        eq(stockBatches.tenantId, deliveryOrderLines.tenantId),
        eq(stockBatches.organizationId, deliveryOrderLines.organizationId),
        eq(stockBatches.id, deliveryOrderLines.batchId),
      ),
    )
    .where(
      and(
        eq(deliveryOrderLines.tenantId, scope.tenantId),
        eq(deliveryOrderLines.organizationId, scope.organizationId),
        eq(deliveryOrderLines.deliveryOrderId, id),
      ),
    )
    .orderBy(asc(deliveryOrderLines.lineNo));

  const lineIds = lineRows.map((l) => l.id);
  const serialRows =
    lineIds.length === 0
      ? []
      : await tx
          .select({
            lineId: deliveryOrderSerials.deliveryOrderLineId,
            id: stockSerials.id,
            serialNo: stockSerials.serialNo,
          })
          .from(deliveryOrderSerials)
          .innerJoin(
            stockSerials,
            and(
              eq(stockSerials.tenantId, deliveryOrderSerials.tenantId),
              eq(stockSerials.organizationId, deliveryOrderSerials.organizationId),
              eq(stockSerials.id, deliveryOrderSerials.serialId),
            ),
          )
          .where(
            and(
              eq(deliveryOrderSerials.tenantId, scope.tenantId),
              eq(deliveryOrderSerials.organizationId, scope.organizationId),
              inArray(deliveryOrderSerials.deliveryOrderLineId, lineIds),
            ),
          )
          .orderBy(asc(sql`lower(${stockSerials.serialNo})`));

  const serialsByLine = new Map<string, { id: string; serialNo: string }[]>();
  for (const row of serialRows) {
    const list = serialsByLine.get(row.lineId) ?? [];
    list.push({ id: row.id, serialNo: row.serialNo });
    serialsByLine.set(row.lineId, list);
  }

  const lines = lineRows.map((line) => {
    const ordered = new Dec(line.orderedQuantity);
    const dispatched = new Dec(line.dispatchedQuantity);
    const undelivered = Dec.max(0, ordered.minus(dispatched)).toFixed(4);
    const base = {
      id: line.id,
      lineNo: line.lineNo,
      salesOrderLineId: line.salesOrderLineId,
      description: line.description,
      itemId: line.itemId,
      itemCode: line.itemCode,
      itemName: line.itemName,
      tracking: line.tracking,
      unitCode: line.unitCode,
      quantity: new Dec(line.quantity).toFixed(4),
      orderedQuantity: ordered.toFixed(4),
      undeliveredQuantity: undelivered,
      locationId: line.locationId,
      locationCode: line.locationCode,
      batchId: line.batchId,
      batchNo: line.batchNo,
      serials: serialsByLine.get(line.id) ?? [],
      warrantyMonths: line.warrantyMonths,
    };
    return opts.showCost
      ? { ...base, costNpr: line.costNpr === null ? null : new Dec(line.costNpr).toFixed(2) }
      : base;
  });

  const noteStatus = await deliveryNoteStatus(tx, scope, id, head.status);

  return {
    id: head.id,
    number: head.number,
    salesOrderId: head.salesOrderId,
    salesOrderNumber: head.salesOrderNumber ?? '',
    customerName: head.customerName,
    warehouseCode: head.warehouseCode,
    plannedOn: head.plannedOn,
    status: head.status,
    dispatchedAt: head.dispatchedAt?.toISOString() ?? null,
    customerPartyId: head.customerPartyId,
    projectId: head.projectId,
    warehouseId: head.warehouseId,
    shipTo: head.shipTo as PrintAddress,
    contactName: head.contactName,
    contactPhone: head.contactPhone,
    holdState: head.holdState,
    dispatchedOn: head.dispatchedOn,
    carrierNote: head.carrierNote,
    acknowledgedAt: head.acknowledgedAt?.toISOString() ?? null,
    receivedByName: head.receivedByName,
    ackDocumentId: head.ackDocumentId,
    cancelledAt: head.cancelledAt?.toISOString() ?? null,
    cancelReason: head.cancelReason,
    version: head.version,
    note: { status: noteStatus },
    can: deliveryCan(
      head.status,
      opts.mayPrepare,
      opts.mayDispatch,
      opts.mayAcknowledge,
      opts.mayReturn,
    ),
    lines,
  };
}

export async function listDeliveryOrders(
  tx: DbTransaction,
  scope: TxScope,
  query: ListDeliveryOrdersQuery,
): Promise<{ rows: DeliveryOrderListItem[]; total: number }> {
  const filters: SQL[] = [];
  if (query.q !== undefined && query.q !== '') {
    const pattern = `%${escapeLike(query.q)}%`;
    filters.push(
      or(
        ilike(deliveryOrders.number, pattern),
        ilike(salesOrders.number, pattern),
        ilike(customers.legalName, pattern),
      )!,
    );
  }
  if (query.status?.length) filters.push(inArray(deliveryOrders.status, query.status));
  if (query.warehouseId?.length)
    filters.push(inArray(deliveryOrders.warehouseId, query.warehouseId));
  if (query.salesOrderId !== undefined)
    filters.push(eq(deliveryOrders.salesOrderId, query.salesOrderId));
  if (query.plannedOn !== undefined) filters.push(eq(deliveryOrders.plannedOn, query.plannedOn));

  const where = scoped(scope).where(deliveryOrders, filters.length ? and(...filters) : undefined);

  const lineCount = sql<number>`(select count(*)::int from app.delivery_order_lines l
    where l.tenant_id = ${deliveryOrders.tenantId}
      and l.organization_id = ${deliveryOrders.organizationId}
      and l.delivery_order_id = ${deliveryOrders.id})`;

  const base = tx
    .select({
      id: deliveryOrders.id,
      number: deliveryOrders.number,
      salesOrderId: deliveryOrders.salesOrderId,
      salesOrderNumber: salesOrders.number,
      customerName: customers.legalName,
      warehouseCode: warehouses.code,
      plannedOn: deliveryOrders.plannedOn,
      status: deliveryOrders.status,
      lineCount,
      dispatchedAt: deliveryOrders.dispatchedAt,
      createdAt: deliveryOrders.createdAt,
    })
    .from(deliveryOrders)
    .innerJoin(
      salesOrders,
      and(
        eq(salesOrders.tenantId, deliveryOrders.tenantId),
        eq(salesOrders.organizationId, deliveryOrders.organizationId),
        eq(salesOrders.id, deliveryOrders.salesOrderId),
      ),
    )
    .innerJoin(
      customers,
      and(
        eq(customers.tenantId, deliveryOrders.tenantId),
        eq(customers.id, deliveryOrders.customerPartyId),
      ),
    )
    .innerJoin(
      warehouses,
      and(
        eq(warehouses.tenantId, deliveryOrders.tenantId),
        eq(warehouses.organizationId, deliveryOrders.organizationId),
        eq(warehouses.id, deliveryOrders.warehouseId),
      ),
    )
    .where(where);

  const [totalRow] = await tx
    .select({ total: count() })
    .from(deliveryOrders)
    .innerJoin(
      salesOrders,
      and(
        eq(salesOrders.tenantId, deliveryOrders.tenantId),
        eq(salesOrders.organizationId, deliveryOrders.organizationId),
        eq(salesOrders.id, deliveryOrders.salesOrderId),
      ),
    )
    .innerJoin(
      customers,
      and(
        eq(customers.tenantId, deliveryOrders.tenantId),
        eq(customers.id, deliveryOrders.customerPartyId),
      ),
    )
    .innerJoin(
      warehouses,
      and(
        eq(warehouses.tenantId, deliveryOrders.tenantId),
        eq(warehouses.organizationId, deliveryOrders.organizationId),
        eq(warehouses.id, deliveryOrders.warehouseId),
      ),
    )
    .where(where);
  const rows = await base
    .orderBy(desc(deliveryOrders.createdAt), desc(deliveryOrders.id))
    .limit(query.limit)
    .offset(query.offset);

  return {
    total: totalRow?.total ?? 0,
    rows: rows.map((row) => ({
      id: row.id,
      number: row.number,
      salesOrderId: row.salesOrderId,
      salesOrderNumber: row.salesOrderNumber ?? '',
      customerName: row.customerName,
      warehouseCode: row.warehouseCode,
      plannedOn: row.plannedOn,
      status: row.status,
      lineCount: row.lineCount,
      dispatchedAt: row.dispatchedAt?.toISOString() ?? null,
    })),
  };
}

export async function loadDeliveryPlan(
  tx: DbTransaction,
  scope: TxScope,
  query: DeliveryPlanQuery,
): Promise<DeliveryPlanView> {
  const orderWhere =
    query.salesOrderId !== undefined
      ? eq(salesOrders.id, query.salesOrderId)
      : eq(sql`lower(${salesOrders.number})`, query.salesOrderNumber!.toLowerCase());

  const [order] = await tx
    .select({
      id: salesOrders.id,
      number: salesOrders.number,
      status: salesOrders.status,
      legalName: customers.legalName,
      addressLine: customers.addressLine,
      addressCity: customers.addressCity,
      country: customers.country,
    })
    .from(salesOrders)
    .innerJoin(
      customers,
      and(
        eq(customers.tenantId, salesOrders.tenantId),
        eq(customers.id, salesOrders.customerPartyId),
      ),
    )
    .where(scoped(scope).where(salesOrders, orderWhere));
  if (!order) throw notFound('Sales order');
  if (order.status !== 'confirmed') {
    throw invalidTransition('Only a confirmed sales order can be delivered.');
  }

  const lineRows = await tx
    .select({
      salesOrderLineId: salesOrderLines.id,
      lineNo: salesOrderLines.lineNo,
      description: salesOrderLines.description,
      catalogItemId: salesOrderLines.catalogItemId,
      supplyKind: salesOrderLines.supplyKind,
      uom: salesOrderLines.uom,
      orderedQuantity: vSalesOrderLineDelivery.orderedQuantity,
      plannedQuantity: vSalesOrderLineDelivery.plannedQuantity,
      dispatchedQuantity: vSalesOrderLineDelivery.dispatchedQuantity,
    })
    .from(salesOrderLines)
    .innerJoin(
      vSalesOrderLineDelivery,
      and(
        eq(vSalesOrderLineDelivery.tenantId, salesOrderLines.tenantId),
        eq(vSalesOrderLineDelivery.organizationId, salesOrderLines.organizationId),
        eq(vSalesOrderLineDelivery.salesOrderLineId, salesOrderLines.id),
      ),
    )
    .where(
      and(
        eq(salesOrderLines.tenantId, scope.tenantId),
        eq(salesOrderLines.organizationId, scope.organizationId),
        eq(salesOrderLines.salesOrderId, order.id),
      ),
    )
    .orderBy(asc(salesOrderLines.lineNo));

  return {
    salesOrderId: order.id,
    salesOrderNumber: order.number,
    salesOrderStatus: order.status,
    customerName: order.legalName,
    shipTo: {
      line: order.addressLine,
      city: order.addressCity,
      country: CountryCodeSchema.parse(order.country),
    },
    lines: lineRows.map((line) => ({
      salesOrderLineId: line.salesOrderLineId,
      lineNo: line.lineNo,
      description: line.description,
      catalogItemId: line.catalogItemId,
      supplyKind: line.supplyKind,
      uom: line.uom,
      orderedQuantity: new Dec(line.orderedQuantity).toFixed(4),
      plannedQuantity: new Dec(line.plannedQuantity).toFixed(4),
      dispatchedQuantity: new Dec(line.dispatchedQuantity).toFixed(4),
      remainingQuantity: remainingQuantity(
        line.orderedQuantity,
        line.plannedQuantity,
        line.dispatchedQuantity,
      ),
    })),
  };
}

/** Planned and dispatched quantity per order line on delivery orders that are not cancelled, leaving one delivery order out. */
export async function takenByLine(
  tx: DbTransaction,
  scope: TxScope,
  salesOrderLineIds: readonly string[],
  excludeDeliveryOrderId: string | null,
): Promise<Map<string, string>> {
  if (salesOrderLineIds.length === 0) return new Map();
  const conditions = [
    eq(deliveryOrderLines.tenantId, scope.tenantId),
    eq(deliveryOrderLines.organizationId, scope.organizationId),
    inArray(deliveryOrderLines.salesOrderLineId, [...salesOrderLineIds]),
    ne(deliveryOrders.status, 'cancelled'),
  ];
  if (excludeDeliveryOrderId !== null) {
    conditions.push(ne(deliveryOrderLines.deliveryOrderId, excludeDeliveryOrderId));
  }
  const rows = await tx
    .select({
      salesOrderLineId: deliveryOrderLines.salesOrderLineId,
      total: sql<string>`sum(${deliveryOrderLines.quantity})::text`,
    })
    .from(deliveryOrderLines)
    .innerJoin(
      deliveryOrders,
      and(
        eq(deliveryOrders.tenantId, deliveryOrderLines.tenantId),
        eq(deliveryOrders.organizationId, deliveryOrderLines.organizationId),
        eq(deliveryOrders.id, deliveryOrderLines.deliveryOrderId),
      ),
    )
    .where(and(...conditions))
    .groupBy(deliveryOrderLines.salesOrderLineId);
  return new Map(rows.map((r) => [r.salesOrderLineId, new Dec(r.total ?? '0').toFixed(4)]));
}

/** The customer's address as a PrintAddress, from customers.address_line, address_city, country. */
export async function customerShipTo(
  tx: DbTransaction,
  scope: TxScope,
  customerPartyId: string,
): Promise<PrintAddress> {
  const [row] = await tx
    .select({
      line: customers.addressLine,
      city: customers.addressCity,
      country: customers.country,
    })
    .from(customers)
    .where(and(eq(customers.tenantId, scope.tenantId), eq(customers.id, customerPartyId)));
  if (!row) throw notFound('Sales order');
  return { line: row.line, city: row.city, country: CountryCodeSchema.parse(row.country) };
}
