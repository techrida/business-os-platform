// Stock reads (P7 unit S23): the on-hand list, the movement list and one item's availability per warehouse.
// Values (`valueNpr`) are left out of every row, the key absent, when the caller lacks inventory.cost.read.
import type {
  ItemAvailabilityRow,
  ItemAvailabilityView,
  ListStockMovementsQuery,
  ListStockQuery,
  StockMovementRow,
  StockRow,
} from '@bos/contracts';
import {
  catalogItems,
  salesUnits,
  stockBalances,
  stockBatches,
  stockItemCosts,
  stockMovements,
  users,
  warehouseLocations,
  warehouses,
} from '@bos/db';
import { Dec, roundMoney } from '@bos/money-rules';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import { can } from '../../../../platform/authz/can';
import { DB, type Db } from '../../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../../platform/db/tx';
import { sourceNumbers } from '../source-numbers';
import { StockReadCaller } from './stock-read.caller';

const quantityText = (value: string | number): string => new Dec(value).toFixed(4);
const freeOf = (onHand: string | number, reserved: string | number): string =>
  Dec.max(new Dec(onHand).minus(reserved), 0).toFixed(4);
/** `q` for ILIKE: `%`, `_` and `\` match themselves. */
const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;

@Injectable()
export class StockReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockReadCaller,
  ) {}

  async listStock(query: ListStockQuery): Promise<{ rows: StockRow[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    const showValue = can(principal, 'inventory.cost.read').allowed;
    const { tenantId, organizationId } = scope;

    const where: SQL[] = [
      eq(stockBalances.tenantId, tenantId),
      eq(stockBalances.organizationId, organizationId),
    ];
    if (query.itemId !== undefined) where.push(eq(stockBalances.itemId, query.itemId));
    if (query.warehouseId?.length)
      where.push(inArray(stockBalances.warehouseId, query.warehouseId));
    if (query.locationId?.length) where.push(inArray(stockBalances.locationId, query.locationId));
    if (query.categoryId?.length) where.push(inArray(catalogItems.categoryId, query.categoryId));
    if (query.onlyAvailable === 'true') where.push(gt(stockBalances.quantity, '0'));
    if (query.q !== undefined) {
      const pattern = likePattern(query.q);
      const match = or(
        ilike(catalogItems.code, pattern),
        ilike(catalogItems.name, pattern),
        ilike(stockBatches.batchNo, pattern),
      );
      if (match) where.push(match);
    }
    const itemJoin = and(
      eq(catalogItems.tenantId, tenantId),
      eq(catalogItems.id, stockBalances.itemId),
    );
    const batchJoin = and(
      eq(stockBatches.tenantId, tenantId),
      eq(stockBatches.organizationId, organizationId),
      eq(stockBatches.id, stockBalances.batchId),
    );

    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const found = await tx
          .select({
            itemId: stockBalances.itemId,
            itemCode: catalogItems.code,
            itemName: catalogItems.name,
            unitCode: salesUnits.code,
            tracking: catalogItems.tracking,
            warehouseId: stockBalances.warehouseId,
            warehouseCode: warehouses.code,
            locationId: stockBalances.locationId,
            locationCode: warehouseLocations.code,
            locationKind: warehouseLocations.kind,
            batchId: stockBalances.batchId,
            batchNo: stockBatches.batchNo,
            expiryOn: stockBatches.expiryOn,
            quantity: stockBalances.quantity,
            reserved: stockBalances.reserved,
          })
          .from(stockBalances)
          .innerJoin(catalogItems, itemJoin)
          .innerJoin(
            salesUnits,
            and(eq(salesUnits.tenantId, tenantId), eq(salesUnits.id, catalogItems.unitId)),
          )
          .innerJoin(
            warehouses,
            and(
              eq(warehouses.tenantId, tenantId),
              eq(warehouses.organizationId, organizationId),
              eq(warehouses.id, stockBalances.warehouseId),
            ),
          )
          .innerJoin(
            warehouseLocations,
            and(
              eq(warehouseLocations.tenantId, tenantId),
              eq(warehouseLocations.organizationId, organizationId),
              eq(warehouseLocations.id, stockBalances.locationId),
            ),
          )
          .leftJoin(stockBatches, batchJoin)
          .where(and(...where))
          .orderBy(
            asc(sql`lower(${catalogItems.code})`),
            asc(sql`lower(${warehouses.code})`),
            asc(sql`lower(${warehouseLocations.code})`),
            asc(stockBatches.batchNo),
            asc(stockBalances.id),
          )
          .limit(query.limit)
          .offset(query.offset);

        // The batch join is needed only by the search, which also matches the batch number.
        const [totalRow] =
          query.q !== undefined
            ? await tx
                .select({ n: count() })
                .from(stockBalances)
                .innerJoin(catalogItems, itemJoin)
                .leftJoin(stockBatches, batchJoin)
                .where(and(...where))
            : await tx
                .select({ n: count() })
                .from(stockBalances)
                .innerJoin(catalogItems, itemJoin)
                .where(and(...where));

        const pools = new Map<string, { quantity: string; valueNpr: string }>();
        const itemIds = [...new Set(found.map((r) => r.itemId))];
        if (showValue && itemIds.length > 0) {
          const costs = await tx
            .select({
              itemId: stockItemCosts.itemId,
              quantity: stockItemCosts.quantity,
              valueNpr: stockItemCosts.valueNpr,
            })
            .from(stockItemCosts)
            .where(
              and(
                eq(stockItemCosts.tenantId, tenantId),
                eq(stockItemCosts.organizationId, organizationId),
                inArray(stockItemCosts.itemId, itemIds),
              ),
            );
          for (const c of costs) pools.set(c.itemId, c);
        }

        const rows = found.map((r): StockRow => {
          const row: StockRow = {
            ...r,
            quantity: quantityText(r.quantity),
            reserved: quantityText(r.reserved),
            available:
              r.locationKind === 'storage' ? freeOf(r.quantity, r.reserved) : quantityText(0),
          };
          if (showValue) {
            const pool = pools.get(r.itemId);
            row.valueNpr =
              pool === undefined || new Dec(pool.quantity).isZero()
                ? '0.00'
                : roundMoney(new Dec(pool.valueNpr).times(r.quantity).div(pool.quantity)).toFixed(
                    2,
                  );
          }
          return row;
        });
        return { rows, total: totalRow?.n ?? 0 };
      },
      READ_ONLY,
    );
  }

  async listMovements(
    query: ListStockMovementsQuery,
  ): Promise<{ rows: StockMovementRow[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    const showValue = can(principal, 'inventory.cost.read').allowed;
    const { tenantId, organizationId } = scope;

    const where: SQL[] = [
      eq(stockMovements.tenantId, tenantId),
      eq(stockMovements.organizationId, organizationId),
    ];
    if (query.itemId !== undefined) where.push(eq(stockMovements.itemId, query.itemId));
    if (query.warehouseId?.length)
      where.push(inArray(stockMovements.warehouseId, query.warehouseId));
    if (query.locationId !== undefined) where.push(eq(stockMovements.locationId, query.locationId));
    if (query.movementType?.length)
      where.push(inArray(stockMovements.movementType, query.movementType));
    if (query.sourceType?.length) where.push(inArray(stockMovements.sourceType, query.sourceType));
    if (query.sourceId !== undefined) where.push(eq(stockMovements.sourceId, query.sourceId));
    if (query.from !== undefined) where.push(gte(stockMovements.occurredOn, query.from));
    if (query.to !== undefined) where.push(lte(stockMovements.occurredOn, query.to));
    const itemJoin = and(
      eq(catalogItems.tenantId, tenantId),
      eq(catalogItems.id, stockMovements.itemId),
    );

    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const found = await tx
          .select({
            id: stockMovements.id,
            movementSeq: stockMovements.movementSeq,
            occurredOn: stockMovements.occurredOn,
            createdAt: stockMovements.createdAt,
            movementType: stockMovements.movementType,
            sourceType: stockMovements.sourceType,
            sourceId: stockMovements.sourceId,
            itemId: stockMovements.itemId,
            itemCode: catalogItems.code,
            itemName: catalogItems.name,
            warehouseCode: warehouses.code,
            locationCode: warehouseLocations.code,
            batchNo: stockBatches.batchNo,
            quantity: stockMovements.quantity,
            valueNpr: stockMovements.valueNpr,
            userName: users.displayName,
            userEmail: users.email,
          })
          .from(stockMovements)
          .innerJoin(catalogItems, itemJoin)
          .leftJoin(
            warehouses,
            and(
              eq(warehouses.tenantId, tenantId),
              eq(warehouses.organizationId, organizationId),
              eq(warehouses.id, stockMovements.warehouseId),
            ),
          )
          .leftJoin(
            warehouseLocations,
            and(
              eq(warehouseLocations.tenantId, tenantId),
              eq(warehouseLocations.organizationId, organizationId),
              eq(warehouseLocations.id, stockMovements.locationId),
            ),
          )
          .leftJoin(
            stockBatches,
            and(
              eq(stockBatches.tenantId, tenantId),
              eq(stockBatches.organizationId, organizationId),
              eq(stockBatches.id, stockMovements.batchId),
            ),
          )
          .leftJoin(
            users,
            and(eq(users.tenantId, tenantId), eq(users.id, stockMovements.createdBy)),
          )
          .where(and(...where))
          .orderBy(desc(stockMovements.movementSeq))
          .limit(query.limit)
          .offset(query.offset);

        const [totalRow] = await tx
          .select({ n: count() })
          .from(stockMovements)
          .innerJoin(catalogItems, itemJoin)
          .where(and(...where));

        const numbers = await sourceNumbers(
          tx,
          scope,
          found.map((r) => ({ sourceType: r.sourceType, sourceId: r.sourceId })),
        );

        const running = new Map<string, string>();
        if (query.itemId !== undefined && found.length > 0) {
          const place: SQL[] = [];
          if (query.warehouseId?.length) {
            place.push(
              sql`and m2.warehouse_id in (${sql.join(
                query.warehouseId.map((id) => sql`${id}`),
                sql`, `,
              )})`,
            );
          }
          if (query.locationId !== undefined) {
            place.push(sql`and m2.location_id = ${query.locationId}`);
          }
          const result = await tx.execute<{ id: string; running: string }>(
            sql`select m.id, (select coalesce(sum(m2.quantity), 0) from app.stock_movements m2
                  where m2.tenant_id = m.tenant_id and m2.organization_id = m.organization_id
                    and m2.item_id = m.item_id and m2.movement_type <> 'revaluation'
                    and m2.movement_seq <= m.movement_seq ${sql.join(place, sql` `)})::text as running
                from app.stock_movements m
                where m.id in (${sql.join(
                  found.map((r) => sql`${r.id}`),
                  sql`, `,
                )})`,
          );
          for (const r of result.rows) running.set(r.id, r.running);
        }

        const rows = found.map((r): StockMovementRow => {
          const row: StockMovementRow = {
            id: r.id,
            movementSeq: r.movementSeq,
            occurredOn: r.occurredOn,
            createdAt: r.createdAt.toISOString(),
            movementType: r.movementType,
            sourceType: r.sourceType,
            sourceId: r.sourceId,
            sourceNumber: numbers.get(`${r.sourceType}:${r.sourceId}`) ?? null,
            itemId: r.itemId,
            itemCode: r.itemCode,
            itemName: r.itemName,
            warehouseCode: r.warehouseCode,
            locationCode: r.locationCode,
            batchNo: r.batchNo,
            quantity: quantityText(r.quantity),
            createdByName: r.userName ?? r.userEmail ?? 'Unknown user',
          };
          if (query.itemId !== undefined) {
            row.runningQuantity = quantityText(running.get(r.id) ?? '0');
          }
          if (showValue) row.valueNpr = new Dec(r.valueNpr).toFixed(2);
          return row;
        });
        return { rows, total: totalRow?.n ?? 0 };
      },
      READ_ONLY,
    );
  }

  async itemAvailability(itemId: string): Promise<ItemAvailabilityView> {
    const { scope, actor } = this.caller.current();
    const { tenantId, organizationId } = scope;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [item] = await tx
          .select({ id: catalogItems.id })
          .from(catalogItems)
          .where(and(eq(catalogItems.tenantId, tenantId), eq(catalogItems.id, itemId)));
        if (!item) throw new NotFoundException({ code: 'not_found', message: 'Item not found' });

        const sums = await tx
          .select({
            warehouseId: warehouses.id,
            warehouseCode: warehouses.code,
            warehouseName: warehouses.name,
            onHand: sql<string>`sum(${stockBalances.quantity})`,
            reserved: sql<string>`sum(${stockBalances.reserved})`,
          })
          .from(stockBalances)
          .innerJoin(
            warehouseLocations,
            and(
              eq(warehouseLocations.tenantId, tenantId),
              eq(warehouseLocations.organizationId, organizationId),
              eq(warehouseLocations.id, stockBalances.locationId),
            ),
          )
          .innerJoin(
            warehouses,
            and(
              eq(warehouses.tenantId, tenantId),
              eq(warehouses.organizationId, organizationId),
              eq(warehouses.id, stockBalances.warehouseId),
            ),
          )
          .where(
            and(
              eq(stockBalances.tenantId, tenantId),
              eq(stockBalances.organizationId, organizationId),
              eq(stockBalances.itemId, itemId),
              eq(warehouseLocations.kind, 'storage'),
              or(gt(stockBalances.quantity, '0'), gt(stockBalances.reserved, '0')),
            ),
          )
          .groupBy(warehouses.id, warehouses.code, warehouses.name)
          .orderBy(asc(sql`lower(${warehouses.code})`));

        const rows = sums.map((s): ItemAvailabilityRow => ({
          warehouseId: s.warehouseId,
          warehouseCode: s.warehouseCode,
          warehouseName: s.warehouseName,
          onHand: quantityText(s.onHand),
          reserved: quantityText(s.reserved),
          available: freeOf(s.onHand, s.reserved),
          onOrder: quantityText(0),
        }));
        const total = (key: 'onHand' | 'reserved' | 'available' | 'onOrder') =>
          rows.reduce((sum, r) => sum.plus(r[key]), new Dec(0)).toFixed(4);
        return {
          itemId,
          warehouses: rows,
          totals: {
            onHand: total('onHand'),
            reserved: total('reserved'),
            available: total('available'),
            onOrder: total('onOrder'),
          },
        };
      },
      READ_ONLY,
    );
  }
}
