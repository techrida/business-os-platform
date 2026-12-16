import {
  bankMatchGroups,
  bankMatchItems,
  bankReconciliations,
  journalLines,
  journals,
  scoped,
} from '@bos/db';
import { and, eq, inArray } from 'drizzle-orm';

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
  _tx: DbTransaction,
  _scope: TxScope,
  _journalLineIds: readonly string[],
): Promise<Set<string>> {
  throw new Error('not implemented');
}

export function lastReconciledOn(
  _tx: DbTransaction,
  _scope: TxScope,
  _bankAccountIds: readonly string[],
): Promise<Map<string, string>> {
  throw new Error('not implemented');
}
