// Document owner policy of a stock adjustment (owner type `stock_adjustment`, unit S32).
import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { STOCK_ADJUSTMENT_OWNER_TYPE } from './stock-adjustment.rules';

export interface StockAdjustmentOwnerHead {
  tenantId: string;
  organizationId: string;
  requestedBy: string;
  status: string;
}

export type StockAdjustmentHeadLoader = (
  scope: TxScope,
  adjustmentId: string,
  lock?: { tx: DbTransaction; lock: 'share' },
) => Promise<StockAdjustmentOwnerHead | undefined>;

export class StockAdjustmentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = STOCK_ADJUSTMENT_OWNER_TYPE;
  readonly uploadPermission = ['inventory.adjustment.request', 'inventory.count.manage'] as const;
  readonly readPermission = 'inventory.stock.read' as const;
  readonly ownRoutesOnly = true;

  constructor(private readonly load: StockAdjustmentHeadLoader) {}

  resource(_scope: TxScope, _ownerId: string): Promise<ResourceRef | null> {
    throw new Error('not implemented');
  }

  canAttach(_scope: TxScope, _ownerId: string, _tx?: DbTransaction): Promise<boolean> {
    throw new Error('not implemented');
  }

  allowsSystemActor(): Promise<boolean> {
    throw new Error('not implemented');
  }
}

export function drizzleStockAdjustmentHeadLoader(_db: Db): StockAdjustmentHeadLoader {
  return () => {
    throw new Error('not implemented');
  };
}
