import type { PayoutBatchStatus, Permission } from '@bos/contracts';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';

export const PAYOUT_BATCH_OWNER_TYPE = 'payout_batch';
export const PAYOUT_BATCH_EXPORT_JOB = 'payables.payout_batch.export';

export interface PayoutBatchHead {
  status: PayoutBatchStatus;
  containsSalary: boolean;
  tenantId: string;
  organizationId: string;
}

export type PayoutBatchHeadLoader = (
  scope: TxScope,
  batchId: string,
  tx?: DbTransaction,
) => Promise<PayoutBatchHead | undefined>;

export class PayoutBatchDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = PAYOUT_BATCH_OWNER_TYPE;
  readonly readPermission: Permission = 'payables.payout.record';
  readonly allowedMime = ['text/csv'] as const;

  constructor(private readonly load: PayoutBatchHeadLoader) {}

  resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    void scope;
    void ownerId;
    throw new Error('not built');
  }

  canAttach(): Promise<boolean> {
    throw new Error('not built');
  }

  allowsSystemActor(
    scope: TxScope,
    ownerId: string,
    actor: Pick<Actor, 'kind' | 'id'>,
    tx?: DbTransaction,
  ): Promise<boolean> {
    void scope;
    void ownerId;
    void actor;
    void tx;
    throw new Error('not built');
  }
}

export function drizzlePayoutBatchHeadLoader(db: Db): PayoutBatchHeadLoader {
  void db;
  throw new Error('not built');
}
