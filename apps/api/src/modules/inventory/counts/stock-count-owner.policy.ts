import type { StockCountStatus } from '@bos/contracts';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { STOCK_COUNT_OWNER_TYPE } from './stock-count.rules';

export interface StockCountOwnerHead {
  tenantId: string;
  organizationId: string;
  createdBy: string;
  status: StockCountStatus;
}

export type StockCountHeadLoader = (
  scope: TxScope,
  stockCountId: string,
  lock?: { tx: DbTransaction; lock: 'share' },
) => Promise<StockCountOwnerHead | undefined>;

export class StockCountOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = STOCK_COUNT_OWNER_TYPE;
  readonly uploadPermission = ['inventory.count.enter', 'inventory.count.manage'] as const;
  readonly readPermission = 'inventory.stock.read' as const;

  constructor(private readonly load: StockCountHeadLoader) {}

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

export function drizzleStockCountHeadLoader(_db: Db): StockCountHeadLoader {
  return async (_scope, _stockCountId, _lock) => {
    throw new Error('not implemented');
  };
}
