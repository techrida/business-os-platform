import { advanceLedgerEntries, travelAdvances } from '@bos/db';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';

import type { TxScope } from '../../../platform/db/tx';
import type { DbTransaction } from '../../../platform/db/db.module';

/** Outstanding per advance: advances with no ledger entry are absent. */
export async function outstandingByAdvance(
  tx: DbTransaction,
  scope: TxScope,
  filter: { advanceIds?: readonly string[]; asOf?: string; employeeId?: string },
): Promise<Map<string, string>> {
  if (filter.advanceIds !== undefined && filter.advanceIds.length === 0) return new Map();
  const [tenantId, organizationId] = [scope.tenantId, scope.organizationId];
  const conditions = [
    eq(advanceLedgerEntries.tenantId, tenantId),
    eq(advanceLedgerEntries.organizationId, organizationId),
    eq(travelAdvances.tenantId, tenantId),
    eq(travelAdvances.organizationId, organizationId),
    filter.asOf === undefined ? undefined : lte(advanceLedgerEntries.entryDate, filter.asOf),
    filter.employeeId === undefined ? undefined : eq(travelAdvances.employeeId, filter.employeeId),
    filter.advanceIds === undefined
      ? undefined
      : inArray(advanceLedgerEntries.advanceId, [...filter.advanceIds]),
  ];
  const rows = await tx
    .select({
      advanceId: advanceLedgerEntries.advanceId,
      amount: sql<string>`sum(${advanceLedgerEntries.amountNpr})::numeric(18, 2)::text`,
    })
    .from(advanceLedgerEntries)
    .innerJoin(
      travelAdvances,
      and(
        eq(travelAdvances.id, advanceLedgerEntries.advanceId),
        eq(travelAdvances.tenantId, advanceLedgerEntries.tenantId),
        eq(travelAdvances.organizationId, advanceLedgerEntries.organizationId),
      ),
    )
    .where(and(...conditions))
    .groupBy(advanceLedgerEntries.advanceId);
  return new Map(rows.map((row) => [row.advanceId, row.amount]));
}
