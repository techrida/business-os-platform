import 'server-only';

// The files of a purchase request (unit S01): GET/POST/PATCH/DELETE /v1/procurement/purchase-requests/:id/attachments.
import {
  PurchaseRequestAttachmentViewSchema,
  type LinkPurchaseRequestFileBody,
  type PurchaseRequestAttachmentView,
  type UpdatePurchaseRequestAttachmentBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

const pathOf = (purchaseRequestId: string, attachmentId?: string): string =>
  `/v1/procurement/purchase-requests/${seg(purchaseRequestId)}/attachments` +
  (attachmentId === undefined ? '' : `/${seg(attachmentId)}`);

/** The files of a request, oldest first; 404 outside the caller's scope. */
export function listPurchaseRequestAttachments(
  session: Session,
  purchaseRequestId: string,
): Promise<PurchaseRequestAttachmentView[]> {
  return call(session, pathOf(purchaseRequestId), z.array(PurchaseRequestAttachmentViewSchema));
}

/** Links a document uploaded with owner type `purchase_request` and this request's id. */
export function linkPurchaseRequestFile(
  session: Session,
  purchaseRequestId: string,
  body: LinkPurchaseRequestFileBody,
  idempotencyKey: string,
): Promise<PurchaseRequestAttachmentView> {
  return call(
    session,
    pathOf(purchaseRequestId),
    PurchaseRequestAttachmentViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** Changes the marks of one file; 409 invalid_transition once the request is past draft or returned. */
export function updatePurchaseRequestAttachment(
  session: Session,
  purchaseRequestId: string,
  attachmentId: string,
  body: UpdatePurchaseRequestAttachmentBody,
  idempotencyKey: string,
): Promise<PurchaseRequestAttachmentView> {
  return call(
    session,
    pathOf(purchaseRequestId, attachmentId),
    PurchaseRequestAttachmentViewSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

/** Removes one file (204, empty body). */
export async function removePurchaseRequestAttachment(
  session: Session,
  purchaseRequestId: string,
  attachmentId: string,
  idempotencyKey: string,
): Promise<void> {
  // readBody answers an empty 204 body with undefined.
  await call(session, pathOf(purchaseRequestId, attachmentId), z.undefined(), {
    method: 'DELETE',
    headers: { 'idempotency-key': idempotencyKey },
  });
}
