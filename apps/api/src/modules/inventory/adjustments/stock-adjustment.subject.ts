// Approval subject for stock_adjustment (unit S32). No link method: /inventory/... is outside the email allow-list.
import {
  STOCK_ADJUSTMENT_DOCUMENT_TYPE,
  STOCK_ADJUSTMENT_REASON_LABEL,
  type ApprovalContext,
  type StockAdjustmentReasonCode,
  type StockAdjustmentSource,
} from '@bos/contracts';
import { documents, scoped, stockAdjustments, warehouses } from '@bos/db';
import { and, asc, eq, isNull } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { fact, hrefFor, readableDocuments } from '../../approvals/context';
import type { ApprovalSubject } from '../../approvals/requests.service';
import {
  drizzleStockAdjustmentHeadLoader,
  StockAdjustmentOwnerPolicy,
  stockAdjustmentRef,
} from './stock-adjustment-owner.policy';
import type { StockAdjustmentsService } from './stock-adjustments.service';

export interface StockAdjustmentApprovalFacts extends Record<string, unknown> {
  totalValueNpr: string;
  needsManagement: boolean;
  reasonCode: StockAdjustmentReasonCode;
  source: StockAdjustmentSource;
}

export class StockAdjustmentSubject implements ApprovalSubject {
  readonly documentType = STOCK_ADJUSTMENT_DOCUMENT_TYPE;

  constructor(private readonly adjustments: StockAdjustmentsService) {}

  /** Runs in the deciding transaction: the stock effect, the posting event and the domain event. */
  onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    return this.adjustments.decide(tx, documentId, outcome);
  }

  /**
   * The adjustment as it stands now. Its evidence files are listed for whoever may read them (the owner policy and
   * `documents.read` on its ref); its page is linked only when the reader's `inventory.stock.read` reaches it.
   */
  async context(
    q: Db,
    scope: TxScope,
    request: { documentId: string },
    viewer: Principal,
  ): Promise<ApprovalContext | null> {
    const [row] = await q
      .select({
        id: stockAdjustments.id,
        tenantId: stockAdjustments.tenantId,
        organizationId: stockAdjustments.organizationId,
        number: stockAdjustments.number,
        reasonCode: stockAdjustments.reasonCode,
        source: stockAdjustments.source,
        status: stockAdjustments.status,
        occurredOn: stockAdjustments.occurredOn,
        totalValueNpr: stockAdjustments.totalValueNpr,
        requestedBy: stockAdjustments.requestedBy,
        warehouseCode: warehouses.code,
      })
      .from(stockAdjustments)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.tenantId, stockAdjustments.tenantId),
          eq(warehouses.organizationId, stockAdjustments.organizationId),
          eq(warehouses.id, stockAdjustments.warehouseId),
        ),
      )
      .where(scoped(scope).where(stockAdjustments, eq(stockAdjustments.id, request.documentId)));
    if (row === undefined) return null;

    const files = await q
      .select({ documentId: documents.id })
      .from(documents)
      .where(
        scoped(scope).where(
          documents,
          and(
            eq(documents.ownerType, STOCK_ADJUSTMENT_DOCUMENT_TYPE),
            eq(documents.ownerId, row.id),
            isNull(documents.removedAt),
          ),
        ),
      )
      .orderBy(asc(documents.createdAt));

    return {
      title: `Stock adjustment ${row.number ?? ''}`.trim(),
      fields: [
        ...fact.text('reason', 'Reason', STOCK_ADJUSTMENT_REASON_LABEL[row.reasonCode]),
        ...fact.text('source', 'Source', row.source),
        ...fact.text('warehouse', 'Warehouse', row.warehouseCode),
        ...fact.date('occurredOn', 'Date', row.occurredOn),
        ...fact.money('totalValueNpr', 'Adjustment value', row.totalValueNpr, 'NPR'),
        ...fact.status(row.status),
      ],
      documents: await readableDocuments(
        q,
        scope,
        viewer,
        files.map((f) => f.documentId),
        [new StockAdjustmentOwnerPolicy(drizzleStockAdjustmentHeadLoader(q))],
      ),
      href: hrefFor(viewer, `/inventory/adjustments/${row.id}`, 'inventory.stock.read', {
        ...stockAdjustmentRef(row),
      }),
    };
  }
}
