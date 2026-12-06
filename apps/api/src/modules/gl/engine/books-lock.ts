// The entity's books row lock (P7 unit F06, plan 5e): posters share it, F08's generation switch takes it exclusively,
// so the generation a poster reads cannot change under it. Take it only after the tenant audit chain lock (eager
// withTx, R-77 amendment); a transaction that takes it first can deadlock against a poster.
import { glBooks } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

/** Locks the entity's gl_books row: 'share' for posters, 'exclusive' (FOR UPDATE) for F08's generation switch. No row: no lock. */
export async function lockBooks(
  tx: DbTransaction,
  scope: TxScope,
  mode: 'share' | 'exclusive',
): Promise<void> {
  await tx
    .select({ state: glBooks.state })
    .from(glBooks)
    .where(
      and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
    )
    .for(mode === 'share' ? 'share' : 'update');
}
