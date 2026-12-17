import { paymentRequestLines, paymentRequests, payoutLines, payouts, scoped } from '@bos/db';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { CLAIMING_REQUEST_STATUSES } from './payment-request.rules';

/**
 * Amounts still claimed on each open item by pending, approved, or part-paid payment requests
 * (each request line's amount less what confirmed payouts have already paid on it).
 */
export async function claimedOpenItemAmounts(
  tx: DbTransaction,
  scope: TxScope,
  ids: readonly string[],
  excludeRequestId?: string | null,
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const paid = tx
    .select({
      paymentRequestLineId: payoutLines.paymentRequestLineId,
      amount: sql<string>`sum(${payoutLines.amount})`.as('paid_amount'),
    })
    .from(payoutLines)
    .innerJoin(
      payouts,
      and(
        eq(payouts.tenantId, payoutLines.tenantId),
        eq(payouts.organizationId, payoutLines.organizationId),
        eq(payouts.id, payoutLines.payoutId),
      ),
    )
    .where(scoped(scope).where(payouts, eq(payouts.status, 'confirmed')))
    .groupBy(payoutLines.paymentRequestLineId)
    .as('paid');
  const rows = await tx
    .select({
      openItemId: paymentRequestLines.openItemId,
      claimed: sql<string>`sum(${paymentRequestLines.amount} - coalesce(${paid.amount}, 0))::text`,
    })
    .from(paymentRequestLines)
    .innerJoin(
      paymentRequests,
      and(
        eq(paymentRequests.tenantId, paymentRequestLines.tenantId),
        eq(paymentRequests.organizationId, paymentRequestLines.organizationId),
        eq(paymentRequests.id, paymentRequestLines.paymentRequestId),
      ),
    )
    .leftJoin(paid, eq(paid.paymentRequestLineId, paymentRequestLines.id))
    .where(
      scoped(scope).where(
        paymentRequestLines,
        and(
          inArray(paymentRequestLines.openItemId, [...ids]),
          inArray(paymentRequests.status, [...CLAIMING_REQUEST_STATUSES]),
          excludeRequestId == null ? undefined : ne(paymentRequests.id, excludeRequestId),
        ),
      ),
    )
    .groupBy(paymentRequestLines.openItemId);
  return new Map(rows.map((r) => [r.openItemId, r.claimed]));
}
