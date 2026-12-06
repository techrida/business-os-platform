// Vendor email notices (unit S02): pure helpers, no database. The deadline text of the RFQ email, the per-recipient
// end of a dedupe key, and the notice the RFQ and PO reads show from the outbox rows of one email of one vendor.
import type { VendorEmailNotice, VendorEmailTemplate } from '@bos/contracts';

/** `YYYY-MM-DD HH:mm` in Asia/Kathmandu (UTC+5:45 all year, no daylight saving), for the email text. */
export function kathmanduDeadline(at: Date): string {
  void at;
  throw new Error('not implemented');
}

/** The per-recipient end of a dedupe key: `user:<email>` or `contact:<email>`. */
export function recipientKey(email: string, usedPrimaryContact: boolean): string {
  void email;
  void usedPrimaryContact;
  throw new Error('not implemented');
}

export interface OutboxNoticeRow {
  dedupeKey: string;
  createdAt: Date;
}

/**
 * The notice for one email of one vendor from its outbox rows. `base` is the dedupe key without the recipient end
 * (for an RFQ, without the deadline either: `rfq:<rfqId>:invited:<vendorId>`). Rows are grouped by batch = the key
 * without its last two segments (`:user:<email>` or `:contact:<email>`); the newest batch (largest createdAt) counts.
 */
export function noticeFromRows(
  template: VendorEmailTemplate,
  rows: readonly OutboxNoticeRow[],
  enabled: boolean,
): VendorEmailNotice {
  void template;
  void rows;
  void enabled;
  throw new Error('not implemented');
}
