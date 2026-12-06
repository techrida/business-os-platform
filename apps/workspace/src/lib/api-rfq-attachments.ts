import 'server-only';

// The files of an RFQ shared with its invited vendors, and quotation revisions (unit S03):
// GET/POST/DELETE /v1/procurement/rfqs/:id/attachments and POST .../quotations/:quotationId/revise.
import {
  RfqAttachmentViewSchema,
  type LinkRfqFileBody,
  type ReviseVendorQuotationBody,
  type RfqAttachmentView,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, seg } from './api-procurement';
import { QuotationDtoSchema, type QuotationDto } from './api-rfqs';
import type { Session } from './session';

const RFQ_PATH = '/v1/procurement/rfqs';

const pathOf = (rfqId: string, attachmentId?: string): string =>
  `${RFQ_PATH}/${seg(rfqId)}/attachments` +
  (attachmentId === undefined ? '' : `/${seg(attachmentId)}`);

/** The files shared on an RFQ, oldest first; 404 outside the caller's scope. */
export function listRfqAttachments(session: Session, rfqId: string): Promise<RfqAttachmentView[]> {
  return call(session, pathOf(rfqId), z.array(RfqAttachmentViewSchema));
}

/** Shares a document uploaded with owner type `rfq` and this RFQ's id; 409 once the RFQ is not open. */
export function linkRfqFile(
  session: Session,
  rfqId: string,
  body: LinkRfqFileBody,
  idempotencyKey: string,
): Promise<RfqAttachmentView> {
  return call(
    session,
    pathOf(rfqId),
    RfqAttachmentViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** Un-shares one file (204, empty body). */
export async function removeRfqAttachment(
  session: Session,
  rfqId: string,
  attachmentId: string,
  idempotencyKey: string,
): Promise<void> {
  // readBody answers an empty 204 body with undefined.
  await call(session, pathOf(rfqId, attachmentId), z.undefined(), {
    method: 'DELETE',
    headers: { 'idempotency-key': idempotencyKey },
  });
}

/**
 * Records a vendor's better offer as a new revision: 201. 409 `quotation_recommended` for the
 * recommended quotation, `invalid_transition` for one already replaced, `rfq_deadline_passed` after the deadline.
 */
export function reviseQuotation(
  session: Session,
  rfqId: string,
  quotationId: string,
  body: ReviseVendorQuotationBody,
  idempotencyKey: string,
): Promise<QuotationDto> {
  return call(
    session,
    `${RFQ_PATH}/${seg(rfqId)}/quotations/${seg(quotationId)}/revise`,
    QuotationDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
