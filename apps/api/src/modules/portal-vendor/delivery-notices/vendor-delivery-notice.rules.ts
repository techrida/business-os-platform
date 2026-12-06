// Pure rules of the vendor delivery notice (P7 unit S08): its moves, the date and line checks of a new notice, the
// upload path of its files and the bell dedupe key. No I/O.
import {
  VENDOR_DELIVERY_NOTICE_TRANSITIONS,
  type CreateVendorDeliveryNoticeBody,
  type PoStatus,
  type VendorDeliveryNoticeStatus,
} from '@bos/contracts';

/** audit_events.entity_type of a notice. */
export const DELIVERY_NOTICE_AUDIT_ENTITY = 'vendor_delivery_notices';

/** The PO statuses a vendor may send a delivery notice against. */
export const OPEN_FOR_DELIVERY: readonly PoStatus[] = ['issued', 'partially_received'];

export const deliveryNoticeUploadPath = (documentId: string, versionId: string): string =>
  `/v1/portal/vendor/delivery-notices/files/${documentId}/versions/${versionId}/content`;

export function canMove(from: VendorDeliveryNoticeStatus, to: VendorDeliveryNoticeStatus): boolean {
  return VENDOR_DELIVERY_NOTICE_TRANSITIONS[from].includes(to);
}

/** The first thing wrong with a parsed body against `today` (Kathmandu, `YYYY-MM-DD`), or null. */
export function noticeProblem(body: CreateVendorDeliveryNoticeBody, today: string): string | null {
  if (body.dispatchedOn > today) return 'The dispatch date cannot be in the future';
  if (body.expectedOn !== undefined && body.expectedOn < body.dispatchedOn) {
    return 'The expected date cannot be before the dispatch date';
  }
  // Postgres reads a uuid in any case, so ids compare in lower case.
  const unique = (ids: readonly string[]) =>
    new Set(ids.map((id) => id.toLowerCase())).size === ids.length;
  if (!unique((body.lines ?? []).map((l) => l.poLineId))) return 'Each order line can appear once';
  if (!unique(body.documentIds)) return 'Each file can appear once';
  return null;
}

export const deliveryNoticeDedupeKey = (noticeId: string): string =>
  `delivery_notice:${noticeId}:submitted`;
