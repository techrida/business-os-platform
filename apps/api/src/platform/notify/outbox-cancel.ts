// Cancelling a queued email (X-C13, notifications-email#4). The drainer re-reads every claimed row just before it sends, so a row cancelled after its claim is not sent.
import type { DbTransaction } from '../db/db.module';

/**
 * Cancels the email queued under `dedupeKey` in `tenantId` when it has not been sent: a `pending` row, or a `sending`
 * row a drainer claimed but has not finished. Runs in the caller's transaction, so the cancel commits with the
 * business change. Returns how many rows it cancelled (0 or 1). A `sent`, `dead` or already `cancelled` row is left
 * alone.
 * The cancelled row keeps its dedupe key: a later email queued under the same key is dropped by the unique key, so
 * use it only for an event that cannot happen again (a cancelled quotation version is never sent again).
 */
export async function cancelQueuedEmail(
  _tx: DbTransaction,
  _tenantId: string,
  _dedupeKey: string,
): Promise<number> {
  throw new Error('not implemented');
}
