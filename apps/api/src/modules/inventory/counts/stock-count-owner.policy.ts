import type { StockCountStatus } from '@bos/contracts';
import { stockCounts } from '@bos/db';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { createScopedHeadLoader } from '../../../platform/documents/scoped-head-loader';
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

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    return head === undefined
      ? null
      : {
          tenantId: head.tenantId,
          organizationId: head.organizationId,
          ownerUserId: head.createdBy,
        };
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(
      scope,
      ownerId,
      tx === undefined ? undefined : { tx, lock: 'share' },
    );
    return head !== undefined && (head.status === 'counting' || head.status === 'submitted');
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

export function drizzleStockCountHeadLoader(db: Db): StockCountHeadLoader {
  return createScopedHeadLoader(
    db,
    stockCounts,
    {
      tenantId: stockCounts.tenantId,
      organizationId: stockCounts.organizationId,
      createdBy: stockCounts.createdBy,
      status: stockCounts.status,
    },
    'stock-count-file-read',
  );
}
