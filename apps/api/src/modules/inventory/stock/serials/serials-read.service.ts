// Reads of the serial register (P7 unit S24): the unit list with filters and paging, and one unit with its history.
// Cost appears only with inventory.cost.read (the key is left out, not null).
import type { ListStockSerialsQuery, StockSerialListItem, StockSerialView } from '@bos/contracts';
import {
  catalogItems,
  deliveryOrderLines,
  deliveryOrders,
  parties,
  projects,
  receiptLines,
  receipts,
  salesOrders,
  scoped,
  stockBatches,
  stockSerialEvents,
  stockSerials,
  users,
  warehouseLocations,
  warehouses,
} from '@bos/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, eq, ilike, inArray, or, type SQL, sql } from 'drizzle-orm';
import { alias, type PgSelect } from 'drizzle-orm/pg-core';

import { can } from '../../../../platform/authz/can';
import { DB, type Db } from '../../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../../platform/db/tx';
import { escapeLike } from '../../../customers/customers.normalize';
import { kathmanduDay } from '../../../quotations/reference/reference.types';
import { sourceNumbers } from '../source-numbers';
import { SerialsReadCaller } from './serials-read.caller';

const vendorParties = alias(parties, 'vendor_parties');

const LIST_COLUMNS = {
  id: stockSerials.id,
  itemId: stockSerials.itemId,
  itemCode: catalogItems.code,
  itemName: catalogItems.name,
  serialNo: stockSerials.serialNo,
  status: stockSerials.status,
  warehouseCode: warehouses.code,
  locationId: stockSerials.locationId,
  locationCode: warehouseLocations.code,
  batchNo: stockBatches.batchNo,
  customerName: parties.legalName,
  salesOrderNumber: salesOrders.number,
  projectName: projects.name,
  vendorWarrantyUntil: stockSerials.vendorWarrantyUntil,
  customerWarrantyUntil: stockSerials.customerWarrantyUntil,
  costNpr: stockSerials.costNpr,
};

/** The joins every serial read uses: the item always; place, batch, customer, order and project when set. */
function withSerialJoins<T extends PgSelect>(qb: T) {
  return qb
    .innerJoin(
      catalogItems,
      and(
        eq(catalogItems.tenantId, stockSerials.tenantId),
        eq(catalogItems.id, stockSerials.itemId),
      ),
    )
    .leftJoin(
      warehouses,
      and(
        eq(warehouses.tenantId, stockSerials.tenantId),
        eq(warehouses.organizationId, stockSerials.organizationId),
        eq(warehouses.id, stockSerials.warehouseId),
      ),
    )
    .leftJoin(
      warehouseLocations,
      and(
        eq(warehouseLocations.tenantId, stockSerials.tenantId),
        eq(warehouseLocations.organizationId, stockSerials.organizationId),
        eq(warehouseLocations.id, stockSerials.locationId),
      ),
    )
    .leftJoin(
      stockBatches,
      and(
        eq(stockBatches.tenantId, stockSerials.tenantId),
        eq(stockBatches.organizationId, stockSerials.organizationId),
        eq(stockBatches.id, stockSerials.batchId),
      ),
    )
    .leftJoin(
      parties,
      and(
        eq(parties.tenantId, stockSerials.tenantId),
        eq(parties.id, stockSerials.customerPartyId),
      ),
    )
    .leftJoin(
      salesOrders,
      and(
        eq(salesOrders.tenantId, stockSerials.tenantId),
        eq(salesOrders.organizationId, stockSerials.organizationId),
        eq(salesOrders.id, stockSerials.salesOrderId),
      ),
    )
    .leftJoin(
      projects,
      and(
        eq(projects.tenantId, stockSerials.tenantId),
        eq(projects.organizationId, stockSerials.organizationId),
        eq(projects.id, stockSerials.projectId),
      ),
    );
}

interface ListRow {
  id: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  serialNo: string;
  status: StockSerialListItem['status'];
  warehouseCode: string | null;
  locationId: string | null;
  locationCode: string | null;
  batchNo: string | null;
  customerName: string | null;
  salesOrderNumber: string | null;
  projectName: string | null;
  vendorWarrantyUntil: string | null;
  customerWarrantyUntil: string | null;
  costNpr: string;
}

function toListItem(row: ListRow, showCost: boolean): StockSerialListItem {
  const { costNpr, ...rest } = row;
  return showCost ? { ...rest, costNpr } : rest;
}

@Injectable()
export class SerialsReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: SerialsReadCaller,
  ) {}

  list(query: ListStockSerialsQuery): Promise<{ rows: StockSerialListItem[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    const showCost = can(principal, 'inventory.cost.read').allowed;
    const filters: SQL[] = [];
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`;
      filters.push(
        or(
          ilike(stockSerials.serialNo, pattern),
          ilike(catalogItems.code, pattern),
          ilike(catalogItems.name, pattern),
        ) as SQL,
      );
    }
    if (query.itemId) filters.push(eq(stockSerials.itemId, query.itemId));
    if (query.locationId) filters.push(eq(stockSerials.locationId, query.locationId));
    if (query.customerPartyId) {
      filters.push(eq(stockSerials.customerPartyId, query.customerPartyId));
    }
    if (query.salesOrderId) filters.push(eq(stockSerials.salesOrderId, query.salesOrderId));
    if (query.projectId) filters.push(eq(stockSerials.projectId, query.projectId));
    if (query.status && query.status.length > 0)
      filters.push(inArray(stockSerials.status, query.status));
    if (query.warehouseId && query.warehouseId.length > 0) {
      filters.push(inArray(stockSerials.warehouseId, query.warehouseId));
    }
    if (query.warrantyEndsBy) {
      const today = kathmanduDay(new Date());
      filters.push(
        sql`coalesce(${stockSerials.customerWarrantyUntil}, ${stockSerials.vendorWarrantyUntil}) between ${today} and ${query.warrantyEndsBy}`,
      );
    }
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await withSerialJoins(
          tx
            .select(LIST_COLUMNS)
            .from(stockSerials)
            .where(scoped(scope).where(stockSerials, and(...filters)))
            .$dynamic(),
        )
          .orderBy(
            asc(sql`lower(${catalogItems.code})`),
            asc(sql`lower(${stockSerials.serialNo})`),
            asc(stockSerials.id),
          )
          .limit(query.limit)
          .offset(query.offset);
        const [totals] = await tx
          .select({ total: count() })
          .from(stockSerials)
          .innerJoin(
            catalogItems,
            and(
              eq(catalogItems.tenantId, stockSerials.tenantId),
              eq(catalogItems.id, stockSerials.itemId),
            ),
          )
          .where(scoped(scope).where(stockSerials, and(...filters)));
        return {
          rows: rows.map((row) => toListItem(row, showCost)),
          total: totals?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  get(id: string): Promise<StockSerialView> {
    const { scope, actor, principal } = this.caller.current();
    const showCost = can(principal, 'inventory.cost.read').allowed;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [found] = await withSerialJoins(
          tx
            .select({
              ...LIST_COLUMNS,
              receiptId: receiptLines.receiptId,
              receiptNumber: receipts.number,
              vendorId: stockSerials.vendorId,
              vendorName: vendorParties.legalName,
              customerPartyId: stockSerials.customerPartyId,
              salesOrderId: stockSerials.salesOrderId,
              projectId: stockSerials.projectId,
              deliveryOrderId: deliveryOrders.id,
              deliveryOrderNumber: deliveryOrders.number,
            })
            .from(stockSerials)
            .where(scoped(scope).where(stockSerials, eq(stockSerials.id, id)))
            .$dynamic(),
        )
          .leftJoin(
            deliveryOrderLines,
            and(
              eq(deliveryOrderLines.tenantId, stockSerials.tenantId),
              eq(deliveryOrderLines.organizationId, stockSerials.organizationId),
              eq(
                deliveryOrderLines.id,
                sql`coalesce(${stockSerials.deliveryOrderLineId}, (
                  select dos.delivery_order_line_id from app.delivery_order_serials dos
                  where dos.tenant_id = ${stockSerials.tenantId}
                    and dos.organization_id = ${stockSerials.organizationId}
                    and dos.serial_id = ${stockSerials.id}
                  order by dos.created_at desc
                  limit 1
                ))`,
              ),
            ),
          )
          .leftJoin(
            deliveryOrders,
            and(
              eq(deliveryOrders.tenantId, deliveryOrderLines.tenantId),
              eq(deliveryOrders.organizationId, deliveryOrderLines.organizationId),
              eq(deliveryOrders.id, deliveryOrderLines.deliveryOrderId),
            ),
          )
          .leftJoin(
            receiptLines,
            and(
              eq(receiptLines.tenantId, stockSerials.tenantId),
              eq(receiptLines.organizationId, stockSerials.organizationId),
              eq(receiptLines.id, stockSerials.receiptLineId),
            ),
          )
          .leftJoin(
            receipts,
            and(
              eq(receipts.tenantId, stockSerials.tenantId),
              eq(receipts.organizationId, stockSerials.organizationId),
              eq(receipts.id, receiptLines.receiptId),
            ),
          )
          .leftJoin(
            vendorParties,
            and(
              eq(vendorParties.tenantId, stockSerials.tenantId),
              eq(vendorParties.id, stockSerials.vendorId),
            ),
          );
        if (!found) {
          throw new NotFoundException({ code: 'not_found', message: 'Serial number not found' });
        }
        const events = await tx
          .select({
            id: stockSerialEvents.id,
            fromStatus: stockSerialEvents.fromStatus,
            toStatus: stockSerialEvents.toStatus,
            documentType: stockSerialEvents.documentType,
            documentId: stockSerialEvents.documentId,
            changedAt: stockSerialEvents.changedAt,
            displayName: users.displayName,
            email: users.email,
          })
          .from(stockSerialEvents)
          .leftJoin(
            users,
            and(
              eq(users.tenantId, stockSerialEvents.tenantId),
              eq(users.id, stockSerialEvents.changedBy),
            ),
          )
          .where(
            and(
              eq(stockSerialEvents.tenantId, scope.tenantId),
              eq(stockSerialEvents.organizationId, scope.organizationId),
              eq(stockSerialEvents.serialId, id),
            ),
          )
          .orderBy(asc(stockSerialEvents.changedAt), asc(stockSerialEvents.id));
        // Serial document types are stock source types (receipt, delivery_order, stock_issue, ...).
        const numbers = await sourceNumbers(
          tx,
          scope,
          events.map((e) => ({
            sourceType: e.documentType,
            sourceId: e.documentId,
          })),
        );
        const {
          receiptId,
          receiptNumber,
          vendorId,
          vendorName,
          customerPartyId,
          salesOrderId,
          projectId,
          deliveryOrderId,
          deliveryOrderNumber,
          ...listed
        } = found as ListRow & {
          receiptId: string | null;
          receiptNumber: string | null;
          vendorId: string | null;
          vendorName: string | null;
          customerPartyId: string | null;
          salesOrderId: string | null;
          projectId: string | null;
          deliveryOrderId: string | null;
          deliveryOrderNumber: string | null;
        };
        return {
          ...toListItem(listed, showCost),
          receiptId,
          receiptNumber,
          vendorId,
          vendorName,
          customerPartyId,
          salesOrderId,
          projectId,
          deliveryOrderId: deliveryOrderId ?? null,
          deliveryOrderNumber: deliveryOrderNumber ?? null,
          events: events.map((e) => ({
            id: e.id,
            fromStatus: e.fromStatus,
            toStatus: e.toStatus,
            documentType: e.documentType,
            documentId: e.documentId,
            documentNumber: numbers.get(`${e.documentType}:${e.documentId}`) ?? null,
            changedAt: e.changedAt.toISOString(),
            changedByName: e.displayName ?? e.email ?? 'Unknown user',
          })),
        };
      },
      READ_ONLY,
    );
  }
}
