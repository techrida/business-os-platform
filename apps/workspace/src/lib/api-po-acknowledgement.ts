import 'server-only';

// The vendor's answer to a purchase order version (unit S07): GET and POST
// /v1/procurement/purchase-orders/:id/acknowledgement.
import {
  PoAcknowledgementViewSchema,
  type PoAcknowledgementView,
  type RecordPoAcknowledgementBody,
} from '@bos/contracts';

import { call, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

const pathOf = (purchaseOrderId: string) =>
  `/v1/procurement/purchase-orders/${seg(purchaseOrderId)}/acknowledgement`;

/** The current version's answer; 404 when the caller may not read the order. */
export function getPoAcknowledgement(
  session: Session,
  purchaseOrderId: string,
): Promise<PoAcknowledgementView> {
  return call(session, pathOf(purchaseOrderId), PoAcknowledgementViewSchema);
}

/** Records the vendor's answer with its proof (procurement.po.issue). */
export function recordPoAcknowledgement(
  session: Session,
  purchaseOrderId: string,
  body: RecordPoAcknowledgementBody,
  idempotencyKey: string,
): Promise<PoAcknowledgementView> {
  return call(
    session,
    pathOf(purchaseOrderId),
    PoAcknowledgementViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
