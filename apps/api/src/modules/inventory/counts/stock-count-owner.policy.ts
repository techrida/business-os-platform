import type { StockCountStatus } from '@bos/contracts';
import { stockCounts } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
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
  return async (scope, id, lock) => {
    const key = and(
      eq(stockCounts.tenantId, scope.tenantId),
      eq(stockCounts.organizationId, scope.organizationId),
      eq(stockCounts.id, id),
    );
    const columns = {
      tenantId: stockCounts.tenantId,
      organizationId: stockCounts.organizationId,
      createdBy: stockCounts.createdBy,
      status: stockCounts.status,
    };
    if (lock !== undefined) {
      const [row] = await lock.tx.select(columns).from(stockCounts).where(key).for('share');
      return row;
    }
    return withTx(
      db,
      scope,
      systemActor('stock-count-file-read'),
      async (tx) => {
        const [row] = await tx.select(columns).from(stockCounts).where(key);
        return row;
      },
      READ_ONLY,
    );
  };
}
