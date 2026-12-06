import 'server-only';

// The vendor's delivery notices of a purchase order (unit S08): GET /v1/procurement/purchase-orders/:id/delivery-notices.
import { VendorDeliveryNoticeViewSchema, type VendorDeliveryNoticeView } from '@bos/contracts';
import { z } from 'zod';

import { call, seg } from './api-procurement';
import type { Session } from './session';

/** The notices of a PO, newest first; 403 without procurement.receipt.confirm or procurement.po.issue. */
export function listPoDeliveryNotices(
  session: Session,
  purchaseOrderId: string,
): Promise<VendorDeliveryNoticeView[]> {
  return call(
    session,
    `/v1/procurement/purchase-orders/${seg(purchaseOrderId)}/delivery-notices`,
    z.array(VendorDeliveryNoticeViewSchema),
  );
}
