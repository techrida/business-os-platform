import 'server-only';

// The vendor's answer to its own purchase order (unit S07).
import {
  AcknowledgePurchaseOrderBodySchema,
  VendorPortalPoAcknowledgementSchema,
  type AcknowledgePurchaseOrderBody,
  type VendorPortalPoAcknowledgement,
} from '@bos/contracts';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** POST /v1/portal/vendor/purchase-orders/:id/acknowledgement with an Idempotency-Key. */
export async function acknowledgeVendorPurchaseOrder(
  session: Session,
  purchaseOrderId: string,
  body: AcknowledgePurchaseOrderBody,
  idempotencyKey: string,
): Promise<VendorPortalPoAcknowledgement> {
  AcknowledgePurchaseOrderBodySchema.parse(body);
  const path = `/v1/portal/vendor/purchase-orders/${encodeURIComponent(purchaseOrderId)}/acknowledgement`;
  const res = await apiFetch(session, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new ApiError(res.status, `POST ${path} failed with ${res.status}`, await readBody(res));
  }
  return VendorPortalPoAcknowledgementSchema.parse(await res.json());
}
