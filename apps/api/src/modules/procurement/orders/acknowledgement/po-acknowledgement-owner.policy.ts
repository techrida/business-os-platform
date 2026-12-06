// The document owner policy of a staff-recorded acknowledgement proof (owner type purchase_order_acknowledgement,
// owner id = the purchase order id, unit S07). Issuers upload and read it; a file attaches only while the order
// still takes an answer, and a proof an answer points at is never removed or replaced. No background job adds one.
import { purchaseOrderAcknowledgements, purchaseOrders, purchaseRequests } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../../platform/documents/documents.ports';
import { purchaseRequestRef } from '../../requests/purchase-requests.service';
import { requestFactsColumns, requestOf } from '../po-read-access';
import { ACKNOWLEDGEABLE_PO_STATUSES, PO_ACK_OWNER_TYPE } from './po-acknowledgement.rules';

const READ_ACTOR = 'purchase-order-ack-read';

const poKey = (scope: TxScope, ownerId: string) =>
  and(
    eq(purchaseOrders.tenantId, scope.tenantId),
    eq(purchaseOrders.organizationId, scope.organizationId),
    eq(purchaseOrders.id, ownerId),
  );

export class PoAcknowledgementOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = PO_ACK_OWNER_TYPE;
  readonly uploadPermission = 'procurement.po.issue' as const;
  readonly readPermission = 'procurement.po.issue' as const;

  constructor(private readonly db: Db) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const [row] = await withTx(
      this.db,
      scope,
      systemActor(READ_ACTOR),
      async (tx) =>
        await tx
          .select(requestFactsColumns)
          .from(purchaseOrders)
          .innerJoin(purchaseRequests, requestOf(purchaseOrders))
          .where(poKey(scope, ownerId))
          .limit(1),
      READ_ONLY,
    );
    return row === undefined ? null : purchaseRequestRef(row);
  }

  /**
   * Only while the order still takes an answer; in the upload transaction the order row is locked FOR SHARE. A file
   * a recorded answer cites (any version) is evidence of an append-only row: no new version, no removal.
   */
  async canAttach(
    scope: TxScope,
    ownerId: string,
    tx?: DbTransaction,
    documentId?: string,
  ): Promise<boolean> {
    const read = async (t: DbTransaction, lock: boolean) => {
      const q = t
        .select({ status: purchaseOrders.status })
        .from(purchaseOrders)
        .where(poKey(scope, ownerId))
        .limit(1);
      const [po] = await (lock ? q.for('share') : q);
      if (po === undefined || !ACKNOWLEDGEABLE_PO_STATUSES.includes(po.status)) return false;
      if (documentId === undefined) return true;
      const [cited] = await t
        .select({ id: purchaseOrderAcknowledgements.id })
        .from(purchaseOrderAcknowledgements)
        .where(
          and(
            eq(purchaseOrderAcknowledgements.tenantId, scope.tenantId),
            eq(purchaseOrderAcknowledgements.organizationId, scope.organizationId),
            eq(purchaseOrderAcknowledgements.evidenceDocumentId, documentId),
          ),
        )
        .limit(1);
      return cited === undefined;
    };
    return tx === undefined
      ? await withTx(this.db, scope, systemActor(READ_ACTOR), (t) => read(t, false), READ_ONLY)
      : await read(tx, true);
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
