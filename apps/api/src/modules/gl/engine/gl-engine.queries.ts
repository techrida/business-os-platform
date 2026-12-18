import { fiscalPeriods, glBooks, journals, postingExceptions, postingRuns, scoped } from '@bos/db';
import { and, eq, gte, lte, ne } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { BuiltLine } from './journal-builder';

export async function findRunningPostingRunId(
  tx: DbTransaction,
  scope: TxScope,
  excludeRunId?: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ id: postingRuns.id })
    .from(postingRuns)
    .where(
      and(
        scoped(scope).where(postingRuns),
        eq(postingRuns.status, 'running'),
        ...(excludeRunId ? [ne(postingRuns.id, excludeRunId)] : []),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

export async function hasRunningPostingRun(
  tx: DbTransaction,
  scope: TxScope,
  excludeRunId?: string,
): Promise<boolean> {
  return (await findRunningPostingRunId(tx, scope, excludeRunId)) !== null;
}

export async function ensureAndLockGlBooks(
  tx: DbTransaction,
  scope: TxScope,
): Promise<typeof glBooks.$inferSelect> {
  await tx
    .insert(glBooks)
    .values({ ...scope })
    .onConflictDoNothing();
  const [row] = await tx.select().from(glBooks).where(scoped(scope).where(glBooks)).for('update');
  if (row === undefined) throw new Error('books row disappeared while it was locked');
  return row;
}

export async function findAlreadyPostedOrIgnored(
  tx: DbTransaction,
  scope: TxScope,
  postingEventId: string,
  generation: number,
): Promise<boolean> {
  const [posted] = await tx
    .select({ id: journals.id })
    .from(journals)
    .where(
      scoped(scope).where(
        journals,
        and(eq(journals.postingEventId, postingEventId), eq(journals.generation, generation)),
      ),
    )
    .limit(1);
  if (posted !== undefined) return true;

  const [ignored] = await tx
    .select({ id: postingExceptions.id })
    .from(postingExceptions)
    .where(
      scoped(scope).where(
        postingExceptions,
        and(
          eq(postingExceptions.postingEventId, postingEventId),
          eq(postingExceptions.generation, generation),
          eq(postingExceptions.status, 'ignored_with_reason'),
        ),
      ),
    )
    .limit(1);
  return ignored !== undefined;
}

export async function findCoveringPeriodForShare(
  tx: DbTransaction,
  scope: TxScope,
  accountingDate: string,
) {
  const [period] = await tx
    .select({ id: fiscalPeriods.id, name: fiscalPeriods.name, status: fiscalPeriods.status })
    .from(fiscalPeriods)
    .where(
      scoped(scope).where(
        fiscalPeriods,
        and(
          lte(fiscalPeriods.startDate, accountingDate),
          gte(fiscalPeriods.endDate, accountingDate),
        ),
      ),
    )
    .limit(1)
    .for('share');
  return period;
}

export function toJournalLineInserts(
  scope: TxScope,
  journalId: string,
  accountingDate: string,
  generation: number,
  event: { currency: string; fxRate: string },
  lines: readonly BuiltLine[],
) {
  return lines.map((line, i) => ({
    ...scope,
    journalId,
    lineNo: i + 1,
    glAccountId: line.glAccountId,
    debitNpr: line.side === 'debit' ? line.amountNpr : '0',
    creditNpr: line.side === 'credit' ? line.amountNpr : '0',
    currency: line.currency ?? event.currency,
    amount: line.amount,
    fxRate: line.fxRate ?? event.fxRate,
    componentKey: line.componentKey,
    accountingDate,
    generation,
    ...line.dims,
    memo: line.memo,
  }));
}
