import type { DbTransaction } from '../db/db.module';

/** The Postgres channel a committed change to someone's badge counts is announced on (X-C17). */
export const BADGE_CHANNEL = 'bos_badge';

/** The payload for one person: `<tenant id>:<app user id>`. */
export function badgeKey(_tenantId: string, _userId: string): string {
  throw new Error('not implemented');
}

/**
 * Announces that `userId`'s badge counts may have changed. Runs inside the caller's transaction: Postgres delivers it
 * only if that transaction commits, so a listener never re-reads before the change is visible.
 */
export function announceBadge(
  _tx: DbTransaction,
  _tenantId: string,
  _userId: string,
): Promise<void> {
  return Promise.reject(new Error('not implemented'));
}
