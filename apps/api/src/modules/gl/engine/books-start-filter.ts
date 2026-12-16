// The books start date filter of the poster, unpostedCount, the sweeper and T1 (P7 unit F33): events dated before the
// start are left out, except opening events dated the day before it.
import { OPENING_JOURNAL_EVENT_TYPE, OPENING_POSTING_EVENT_TYPES, dayBefore } from '@bos/contracts';
import { manualJournals } from '@bos/db';
import { and, eq, sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/tx';
import type { TxScope } from '../../../platform/db/tx';

/** Columns of the posting_events row the filter reads, as SQL (for example sql`pe.event`). */
export interface StartFilterColumns {
  event: SQLWrapper;
  sourceId: SQLWrapper;
  tenantId: SQLWrapper;
  organizationId: SQLWrapper;
}

/** dayExpr: the event's day, coalesce(pe.accounting_date, (pe.created_at AT TIME ZONE 'Asia/Kathmandu')::date). */
export function booksStartFilter(
  pe: StartFilterColumns,
  dayExpr: SQL,
  booksStartDate: string | null,
): SQL {
  if (booksStartDate === null) return sql`true`;

  const openingEvents = sql.join(
    OPENING_POSTING_EVENT_TYPES.map((eventType) => sql`${eventType}`),
    sql`, `,
  );
  return sql`(${dayExpr} >= ${booksStartDate}::date OR (
    ${dayExpr} = ${dayBefore(booksStartDate)}::date AND (
      ${pe.event} IN (${openingEvents}) OR (
        ${pe.event} = ${OPENING_JOURNAL_EVENT_TYPE} AND EXISTS (
          SELECT 1 FROM app.manual_journals mj
          WHERE mj.tenant_id = ${pe.tenantId}
            AND mj.organization_id = ${pe.organizationId}
            AND mj.id = ${pe.sourceId}
            AND mj.kind = 'opening'
        )
      )
    )
  ))`;
}

/** The kind of manual journal id in scope, or null when there is none. */
export async function manualJournalKind(
  tx: DbTransaction,
  scope: TxScope,
  id: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ kind: manualJournals.kind })
    .from(manualJournals)
    .where(
      and(
        eq(manualJournals.tenantId, scope.tenantId),
        eq(manualJournals.organizationId, scope.organizationId),
        eq(manualJournals.id, id),
      ),
    )
    .limit(1);
  return row?.kind ?? null;
}
