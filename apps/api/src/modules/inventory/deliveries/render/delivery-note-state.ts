import { documents, documentVersions } from '@bos/db';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';

import type { DeliveryOrderStatus } from '@bos/contracts';
import type { GeneratedPdfState } from '../../../invoices/render/render-state';
import { generatedPdfState, renderStateOf } from '../../../invoices/render/render-state';
import {
  renderGivenUp,
  type RenderFailureOwner,
} from '../../../invoices/render/render-failures';
import type { DbTransaction, TxScope } from '../../../../platform/db/tx';
import { DELIVERY_ORDER_OWNER_TYPE } from './delivery-order-owner.policy';

export const noteOwnerOf = (scope: TxScope, deliveryOrderId: string): RenderFailureOwner => ({
  tenantId: scope.tenantId,
  organizationId: scope.organizationId,
  ownerType: DELIVERY_ORDER_OWNER_TYPE,
  ownerId: deliveryOrderId,
});

/** Uploads of the generated note only: a signed note by a person does not block rendering. */
export async function deliveryNotePdf(
  tx: DbTransaction,
  scope: TxScope,
  deliveryOrderId: string,
): Promise<GeneratedPdfState> {
  const uploads = await tx
    .select({ documentId: documents.id, status: documentVersions.status })
    .from(documents)
    .innerJoin(
      documentVersions,
      and(
        eq(documentVersions.tenantId, documents.tenantId),
        eq(documentVersions.documentId, documents.id),
      ),
    )
    .where(
      and(
        eq(documents.tenantId, scope.tenantId),
        eq(documents.organizationId, scope.organizationId),
        eq(documents.ownerType, DELIVERY_ORDER_OWNER_TYPE),
        eq(documents.ownerId, deliveryOrderId),
        isNull(documents.createdBy),
        isNull(documents.removedAt),
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id), desc(documentVersions.version));
  return generatedPdfState(uploads, await renderGivenUp(tx, noteOwnerOf(scope, deliveryOrderId)));
}

/** The rendered note state for the delivery order view. */
export async function deliveryNoteStatus(
  tx: DbTransaction,
  scope: TxScope,
  deliveryOrderId: string,
  status: DeliveryOrderStatus,
): Promise<'none' | 'pending' | 'ready' | 'failed'> {
  if (status !== 'dispatched' && status !== 'delivered') return 'none';
  return renderStateOf(await deliveryNotePdf(tx, scope, deliveryOrderId));
}
