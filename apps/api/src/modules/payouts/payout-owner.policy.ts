// Document owner policy for payout proofs (P7 unit F11). The owner id of a `payout` document is the PAYMENT REQUEST
// id: the file is uploaded before the payout exists. Reads also pass through `documents.read`.
import type { PaymentRequestStatus, Permission } from '@bos/contracts';
import { paymentRequests } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../platform/authz/can';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../platform/documents/documents.ports';

export const PAYOUT_OWNER_TYPE = 'payout';

export type PayoutRequestHeadLoader = (
  scope: TxScope,
  paymentRequestId: string,
  tx?: DbTransaction,
) => Promise<
  { status: PaymentRequestStatus; tenantId: string; organizationId: string } | undefined
>;

export class PayoutDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = PAYOUT_OWNER_TYPE;
  readonly uploadPermission: Permission = 'payables.payout.record';
  readonly readPermission: Permission = 'payables.payout.record';

  constructor(private readonly load: PayoutRequestHeadLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    return head === undefined
      ? null
      : { tenantId: head.tenantId, organizationId: head.organizationId, sodUserIds: [] };
  }

  /** Proof may be uploaded while the request can still be paid. */
  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(scope, ownerId, tx);
    return head !== undefined && (head.status === 'approved' || head.status === 'partially_paid');
  }

  /** No job uploads payout proof. */
  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/**
 * The request head in this tenant and acting entity. With `tx`, read on it under FOR SHARE. Without one (documents
 * calls `resource` with no transaction, also from the worker where no request sets the tenant), read inside its own
 * read-only scope so the tenant rule sees the tenant (R-55); never on bare `db`.
 */
export function drizzlePayoutHeadLoader(db: Db): PayoutRequestHeadLoader {
  const select = (on: Db | DbTransaction, scope: TxScope, paymentRequestId: string) =>
    on
      .select({
        status: paymentRequests.status,
        tenantId: paymentRequests.tenantId,
        organizationId: paymentRequests.organizationId,
      })
      .from(paymentRequests)
      .where(
        and(
          eq(paymentRequests.tenantId, scope.tenantId),
          eq(paymentRequests.organizationId, scope.organizationId),
          eq(paymentRequests.id, paymentRequestId),
        ),
      )
      .limit(1);
  return async (scope, paymentRequestId, tx) => {
    if (tx !== undefined) {
      const [found] = await select(tx, scope, paymentRequestId).for('share');
      return found;
    }
    const [found] = await withTx(
      db,
      scope,
      systemActor('payout-proof-read'),
      async (t) => await select(t, scope, paymentRequestId),
      READ_ONLY,
    );
    return found;
  };
}
