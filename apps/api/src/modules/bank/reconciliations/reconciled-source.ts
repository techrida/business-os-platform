import {
  bankMatchGroups,
  bankMatchItems,
  bankReconciliations,
  journalLines,
  journals,
  scoped,
} from '@bos/db';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

/** Journal source type of each payee kind's payout (names/finance/keys.md 7b). */
export const PAYOUT_SOURCE_TYPES: Readonly<Record<string, string>> = {
  vendor: 'vendor_payment',
  employee: 'employee_payout',
  tax_authority: 'tax_payout',
};

export function isSourceReconciled(
  tx: DbTransaction,
  scope: TxScope,
  source: { sourceType: string; sourceId: string },
): Promise<boolean> {
  return tx
    .select({ id: bankMatchItems.id })
    .from(bankMatchItems)
    .innerJoin(
      bankMatchGroups,
      scoped(scope).where(bankMatchGroups, eq(bankMatchGroups.id, bankMatchItems.groupId)),
    )
    .innerJoin(
      bankReconciliations,
      scoped(scope).where(
        bankReconciliations,
        eq(bankReconciliations.id, bankMatchGroups.reconciliationId),
      ),
    )
    .innerJoin(
      journalLines,
      scoped(scope).where(journalLines, eq(journalLines.id, bankMatchItems.journalLineId)),
    )
    .innerJoin(
      journals,
      scoped(scope).where(
        journals,
        and(
          eq(journals.id, journalLines.journalId),
          eq(journals.sourceType, source.sourceType),
          eq(journals.sourceId, source.sourceId),
        ),
      ),
    )
    .where(
      and(
        scoped(scope).where(bankMatchItems),
        eq(bankMatchGroups.status, 'matched'),
        inArray(bankReconciliations.status, ['pending_approval', 'approved']),
      ),
    )
    .limit(1)
    .then((rows) => rows.length > 0);
}

export function reconciledJournalLineIds(
  tx: DbTransaction,
  scope: TxScope,
  journalLineIds: readonly string[],
): Promise<Set<string>> {
  if (journalLineIds.length === 0) return Promise.resolve(new Set<string>());

  return tx
    .select({ journalLineId: bankMatchItems.journalLineId })
    .from(bankMatchItems)
    .innerJoin(
      bankMatchGroups,
      scoped(scope).where(bankMatchGroups, eq(bankMatchGroups.id, bankMatchItems.groupId)),
    )
    .innerJoin(
      bankReconciliations,
      scoped(scope).where(
        bankReconciliations,
        eq(bankReconciliations.id, bankMatchGroups.reconciliationId),
      ),
    )
    .where(
      and(
        scoped(scope).where(bankMatchItems),
        inArray(bankMatchItems.journalLineId, [...journalLineIds]),
        eq(bankMatchGroups.status, 'matched'),
        eq(bankReconciliations.status, 'approved'),
      ),
    )
    .then(
      (rows) =>
        new Set(rows.flatMap((row) => (row.journalLineId === null ? [] : [row.journalLineId]))),
    );
}

export function lastReconciledOn(
  tx: DbTransaction,
  scope: TxScope,
  bankAccountIds: readonly string[],
): Promise<Map<string, string>> {
  if (bankAccountIds.length === 0) return Promise.resolve(new Map<string, string>());

  return tx
    .select({
      bankAccountId: bankReconciliations.bankAccountId,
      asOfDate: sql<string>`max(${bankReconciliations.asOfDate})`,
    })
    .from(bankReconciliations)
    .where(
      and(
        scoped(scope).where(bankReconciliations),
        inArray(bankReconciliations.bankAccountId, [...bankAccountIds]),
        eq(bankReconciliations.status, 'approved'),
      ),
    )
    .groupBy(bankReconciliations.bankAccountId)
    .then((rows) => {
      const lastDates = new Map<string, string>();
      for (const row of rows) lastDates.set(row.bankAccountId, row.asOfDate);
      return lastDates;
    });
}
