import { randomUUID } from 'node:crypto';

import type { PayoutBatchStatus, Permission } from '@bos/contracts';
import { payoutBatches } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import { can, type ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { currentPrincipal } from '../../../platform/tenancy/request-context';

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

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    if (head === undefined) return null;
    const principal = currentPrincipal();
    if (
      head.containsSalary &&
      principal !== undefined &&
      !can(principal, 'payroll.payout.read').allowed
    ) {
      return null;
    }
    return { tenantId: head.tenantId, organizationId: head.organizationId, sodUserIds: [] };
  }

  canAttach(): Promise<boolean> {
    return Promise.resolve(false);
  }

  async allowsSystemActor(
    scope: TxScope,
    ownerId: string,
    actor: Pick<Actor, 'kind' | 'id'>,
    tx?: DbTransaction,
  ): Promise<boolean> {
    if (actor.kind !== 'system' || actor.id !== `system:${PAYOUT_BATCH_EXPORT_JOB}`) {
      return false;
    }
    const head = await this.load(scope, ownerId, tx);
    return head !== undefined && (head.status === 'draft' || head.status === 'exported');
  }
}

export function drizzlePayoutBatchHeadLoader(db: Db): PayoutBatchHeadLoader {
  const select = (on: DbTransaction, scope: TxScope, batchId: string) =>
    on
      .select({
        status: payoutBatches.status,
        containsSalary: payoutBatches.containsSalary,
        tenantId: payoutBatches.tenantId,
        organizationId: payoutBatches.organizationId,
      })
      .from(payoutBatches)
      .where(
        and(
          eq(payoutBatches.tenantId, scope.tenantId),
          eq(payoutBatches.organizationId, scope.organizationId),
          eq(payoutBatches.id, batchId),
        ),
      )
      .limit(1);

  return async (scope, batchId, tx) => {
    const [found] =
      tx !== undefined
        ? await select(tx, scope, batchId).for('share')
        : await withTx(
            db,
            scope,
            {
              kind: 'system',
              id: 'system:payout-batch-read',
              correlationId: `sys-${randomUUID()}`,
            },
            async (t) => await select(t, scope, batchId),
            READ_ONLY,
          );
    return found;
  };
}
