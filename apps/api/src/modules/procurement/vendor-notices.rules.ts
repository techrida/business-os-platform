// Vendor email notices (unit S02): pure helpers, no database. The deadline text of the RFQ email, the per-recipient
// end of a dedupe key, and the notice the RFQ and PO reads show from the outbox rows of one email of one vendor.
import type { VendorEmailNotice, VendorEmailTemplate } from '@bos/contracts';

/** Asia/Kathmandu is UTC+5:45 all year. */
const KATHMANDU_OFFSET_MS = 345 * 60_000;

/** `YYYY-MM-DD HH:mm` in Asia/Kathmandu (UTC+5:45 all year, no daylight saving), for the email text. */
export function kathmanduDeadline(at: Date): string {
  const local = new Date(at.getTime() + KATHMANDU_OFFSET_MS);
  return local.toISOString().slice(0, 16).replace('T', ' ');
}

/** The per-recipient end of a dedupe key: `user:<email>` or `contact:<email>`. */
export function recipientKey(email: string, usedPrimaryContact: boolean): string {
  return `${usedPrimaryContact ? 'contact' : 'user'}:${email}`;
}

export interface OutboxNoticeRow {
  dedupeKey: string;
  createdAt: Date;
}

/** The key without its recipient end (`:user:<email>` or `:contact:<email>`). An email never contains `:`. */
function batchOf(dedupeKey: string): string {
  return dedupeKey.split(':').slice(0, -2).join(':');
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
  const switchedOff = !enabled;
  const batches = new Map<string, { newest: Date; rows: OutboxNoticeRow[] }>();
  for (const row of rows) {
    const key = batchOf(row.dedupeKey);
    const batch = batches.get(key);
    if (batch === undefined) {
      batches.set(key, { newest: row.createdAt, rows: [row] });
    } else {
      batch.rows.push(row);
      if (row.createdAt.getTime() > batch.newest.getTime()) batch.newest = row.createdAt;
    }
  }
  let latest: { newest: Date; rows: OutboxNoticeRow[] } | undefined;
  for (const batch of batches.values()) {
    if (latest === undefined || batch.newest.getTime() > latest.newest.getTime()) latest = batch;
  }
  if (latest === undefined) {
    return { template, sentAt: null, recipientCount: 0, usedPrimaryContact: false, switchedOff };
  }
  return {
    template,
    sentAt: latest.newest.toISOString(),
    recipientCount: latest.rows.length,
    usedPrimaryContact: latest.rows.some((r) => r.dedupeKey.includes(':contact:')),
    switchedOff,
  };
}
