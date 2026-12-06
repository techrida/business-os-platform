// The batch list (P7 unit S24): every batch of the acting entity with the quantity it has in stock, soonest expiry
// first.
import type { ListStockBatchesQuery, StockBatchListItem } from '@bos/contracts';
import { catalogItems, stockBatches, vendors } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, eq, ilike, lte, or, type SQL, sql } from 'drizzle-orm';

import { DB, type Db } from '../../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../../platform/db/tx';
import { escapeLike } from '../../../customers/customers.normalize';
import { SerialsReadCaller } from '../serials/serials-read.caller';

@Injectable()
export class BatchesReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: SerialsReadCaller,
  ) {}

  list(query: ListStockBatchesQuery): Promise<{ rows: StockBatchListItem[]; total: number }> {
    const { scope, actor } = this.caller.current();
    const filters: SQL[] = [
      eq(stockBatches.tenantId, scope.tenantId),
      eq(stockBatches.organizationId, scope.organizationId),
    ];
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`;
      filters.push(
        or(
          ilike(stockBatches.batchNo, pattern),
          ilike(catalogItems.code, pattern),
          ilike(catalogItems.name, pattern),
        ) as SQL,
      );
    }
    if (query.itemId) filters.push(eq(stockBatches.itemId, query.itemId));
    if (query.expiringBefore) filters.push(lte(stockBatches.expiryOn, query.expiringBefore));
    const where = and(...filters);
    const itemJoin = and(
      eq(catalogItems.tenantId, stockBatches.tenantId),
      eq(catalogItems.id, stockBatches.itemId),
    );
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select({
            id: stockBatches.id,
            itemId: stockBatches.itemId,
            itemCode: catalogItems.code,
            itemName: catalogItems.name,
            batchNo: stockBatches.batchNo,
            expiryOn: stockBatches.expiryOn,
            manufacturedOn: stockBatches.manufacturedOn,
            vendorName: vendors.legalName,
            quantity: sql<string>`(select coalesce(sum(b.quantity), 0) from app.stock_balances b where b.tenant_id = ${stockBatches.tenantId} and b.organization_id = ${stockBatches.organizationId} and b.batch_id = ${stockBatches.id})`,
          })
          .from(stockBatches)
          .innerJoin(catalogItems, itemJoin)
          .leftJoin(
            vendors,
            and(eq(vendors.tenantId, stockBatches.tenantId), eq(vendors.id, stockBatches.vendorId)),
          )
          .where(where)
          .orderBy(
            sql`${stockBatches.expiryOn} asc nulls last`,
            asc(sql`lower(${catalogItems.code})`),
            asc(stockBatches.batchNo),
          )
          .limit(query.limit)
          .offset(query.offset);
        const [totals] = await tx
          .select({ total: count() })
          .from(stockBatches)
          .innerJoin(catalogItems, itemJoin)
          .where(where);
        return {
          rows: rows.map((row) => ({ ...row, quantity: new Dec(row.quantity).toFixed(4) })),
          total: totals?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }
}
