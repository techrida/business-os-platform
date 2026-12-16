import {
  adviserSignoffs,
  glAccounts,
  journalLines,
  postingExceptions,
  postingRuleSets,
  postingRuns,
  scoped,
} from '@bos/db';
import { and, asc, count, desc, eq, ne, sql } from 'drizzle-orm';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { BooksView } from '../engine/journal-builder';
import type { GlBooksErrorCode } from './gl-books.errors';

export interface OpenRefusal {
  code: GlBooksErrorCode;
  message: string;
  details?: Record<string, string>;
}

export async function openRefusal(
  tx: DbTransaction,
  scope: TxScope,
  books: BooksView,
  goLiveRunId?: string,
): Promise<OpenRefusal | null> {
  if (books.state !== 'trial') {
    return { code: 'books_not_trial', message: 'The books are not in trial' };
  }
  const running = await tx
    .select({ id: postingRuns.id })
    .from(postingRuns)
    .where(
      and(
        scoped(scope).where(postingRuns),
        eq(postingRuns.status, 'running'),
        ...(goLiveRunId ? [ne(postingRuns.id, goLiveRunId)] : []),
      ),
    )
    .limit(1);
  if (running.length > 0) {
    return { code: 'rebuild_running', message: 'A rebuild of the books is already running' };
  }
  if (books.booksStartDate === null) {
    return { code: 'books_start_date_missing', message: 'Set the books start date first' };
  }

  const [latestFinished] = await tx
    .select({ status: postingRuns.status })
    .from(postingRuns)
    .where(and(scoped(scope).where(postingRuns), ne(postingRuns.status, 'running')))
    .orderBy(desc(postingRuns.startedAt))
    .limit(1);
  if (!latestFinished || latestFinished.status !== 'clean') {
    return { code: 'books_not_clean', message: 'The last rebuild did not finish clean' };
  }
  const [open] = await tx
    .select({ total: count(postingExceptions.id) })
    .from(postingExceptions)
    .where(
      and(
        scoped(scope).where(postingExceptions),
        eq(postingExceptions.generation, books.generation),
        eq(postingExceptions.status, 'open'),
      ),
    );
  if ((open?.total ?? 0) > 0) {
    return {
      code: 'books_not_clean',
      message: `There are ${open!.total} open posting exceptions`,
    };
  }

  const signoffRows = await tx
    .select({ area: adviserSignoffs.area })
    .from(adviserSignoffs)
    .where(scoped(scope).where(adviserSignoffs));
  const signed = new Set(signoffRows.map(({ area }) => area));
  const missingSignoffs = (['chart', 'posting_rules'] as const).filter((area) => !signed.has(area));
  const exampleRows = await tx
    .select({
      code: glAccounts.code,
      net: sql<string>`coalesce(sum(${journalLines.debitNpr} - ${journalLines.creditNpr}), 0)::text`,
    })
    .from(glAccounts)
    .innerJoin(
      journalLines,
      and(
        eq(journalLines.tenantId, glAccounts.tenantId),
        eq(journalLines.organizationId, glAccounts.organizationId),
        eq(journalLines.glAccountId, glAccounts.id),
        eq(journalLines.generation, books.generation),
      ),
    )
    .where(and(scoped(scope).where(glAccounts), eq(glAccounts.isExample, true)))
    .groupBy(glAccounts.id)
    .having(sql`sum(${journalLines.debitNpr} - ${journalLines.creditNpr}) <> 0`)
    .orderBy(asc(glAccounts.code))
    .limit(20);
  const [activeRuleSet] = await tx
    .select({ isExample: postingRuleSets.isExample })
    .from(postingRuleSets)
    .where(and(scoped(scope).where(postingRuleSets), eq(postingRuleSets.status, 'active')))
    .orderBy(desc(postingRuleSets.effectiveFrom))
    .limit(1);
  const details: Record<string, string> = {};
  if (missingSignoffs.length > 0) details.missingSignoffs = missingSignoffs.join(',');
  if (exampleRows.length > 0)
    details.exampleAccounts = exampleRows.map(({ code }) => code).join(',');
  if (activeRuleSet?.isExample) details.exampleRuleSet = 'true';
  if (Object.keys(details).length > 0) {
    return {
      code: 'books_example_config',
      message: 'Some settings are still examples that an accountant has not signed off',
      details,
    };
  }
  return null;
}
