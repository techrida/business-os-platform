// Document owner policy of a stock adjustment (owner type `stock_adjustment`, owner id = the adjustment id; unit
// S32). A requester attaches and removes evidence only while the adjustment is a draft, so no file appears on an
// adjustment after its approvers saw it. No background job adds a file to an adjustment, so every system actor is
// refused. The policy decides on the head alone and reads it through a loader, so unit tests need no database; the
// real loader (`drizzleStockAdjustmentHeadLoader`) is what AdjustmentsModule registers.
import { stockAdjustments } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { STOCK_ADJUSTMENT_OWNER_TYPE } from './stock-adjustment.rules';

/** What the policy needs of an adjustment: its status and what authz decides on. */
export interface StockAdjustmentOwnerHead {
  tenantId: string;
  organizationId: string;
  requestedBy: string;
  status: string;
}

/** With `lock`, the adjustment row is locked FOR SHARE in `tx`, so an attach cannot interleave with a submit. */
export type StockAdjustmentHeadLoader = (
  scope: TxScope,
  adjustmentId: string,
  lock?: { tx: DbTransaction; lock: 'share' },
) => Promise<StockAdjustmentOwnerHead | undefined>;

export class StockAdjustmentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = STOCK_ADJUSTMENT_OWNER_TYPE;
  readonly uploadPermission = ['inventory.adjustment.request', 'inventory.count.manage'] as const;
  readonly readPermission = 'inventory.stock.read' as const;
  /**
   * An adjustment's files change only on its own evidence routes: the generic remove and new-version routes would
   * leave a file of an adjustment whose status has moved on.
   */
  readonly ownRoutesOnly = true;

  constructor(private readonly load: StockAdjustmentHeadLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId, undefined);
    return head === undefined ? null : stockAdjustmentRef(head);
  }

  /** The requester may attach to, and remove from, a draft adjustment only. */
  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(
      scope,
      ownerId,
      tx === undefined ? undefined : { tx, lock: 'share' },
    );
    return head !== undefined && head.status === 'draft';
  }

  /** No background job adds a file to an adjustment. */
  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/** The record the authz check reads: an adjustment is owned by its requester. */
export function stockAdjustmentRef(row: {
  tenantId: string;
  organizationId: string;
  requestedBy: string;
}): ResourceRef {
  return {
    tenantId: row.tenantId,
    organizationId: row.organizationId,
    ownerUserId: row.requestedBy,
    sodUserIds: [],
  };
}

/**
 * The loader on the real table: the adjustment in this tenant and acting entity. Without `lock` it reads in its own
 * READ_ONLY system-actor transaction, because the documents service calls `resource` with no transaction and a bare
 * read outside a request carries no tenant once stock_adjustments has the tenant rule (R-55). With `lock` it reads
 * FOR SHARE in the caller's transaction.
 */
export function drizzleStockAdjustmentHeadLoader(db: Db): StockAdjustmentHeadLoader {
  return async (scope, id, lock) => {
    const key = and(
      eq(stockAdjustments.tenantId, scope.tenantId),
      eq(stockAdjustments.organizationId, scope.organizationId),
      eq(stockAdjustments.id, id),
    );
    const columns = {
      tenantId: stockAdjustments.tenantId,
      organizationId: stockAdjustments.organizationId,
      requestedBy: stockAdjustments.requestedBy,
      status: stockAdjustments.status,
    };
    if (lock !== undefined) {
      const [row] = await lock.tx.select(columns).from(stockAdjustments).where(key).for('share');
      return row;
    }
    return withTx(
      db,
      scope,
      systemActor('stock-adjustment-file-read'),
      async (tx) => {
        const [row] = await tx.select(columns).from(stockAdjustments).where(key);
        return row;
      },
      READ_ONLY,
    );
  };
}
