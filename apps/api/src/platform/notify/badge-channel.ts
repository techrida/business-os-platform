import { sql } from 'drizzle-orm';

import type { DbTransaction } from '../db/db.module';

/** The Postgres channel a committed change to someone's badge counts is announced on (X-C17). */
export const BADGE_CHANNEL = 'bos_badge';

/** The payload for one person: `<tenant id>:<app user id>`. */
export function badgeKey(tenantId: string, userId: string): string {
  return `${tenantId}:${userId}`;
}

/**
 * Announces that `userId`'s badge counts may have changed. Runs inside the caller's transaction: Postgres delivers it
 * only if that transaction commits, so a listener never re-reads before the change is visible.
 */
export async function announceBadge(
  tx: DbTransaction,
  tenantId: string,
  userId: string,
): Promise<void> {
  await tx.execute(sql`select pg_notify(${BADGE_CHANNEL}, ${badgeKey(tenantId, userId)})`);
}
