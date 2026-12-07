// The time annex of a T&M invoice (P7 C23): the hours behind it, never a cost.
import type { InvoiceTimeAnnexRow } from '@bos/contracts';
import { invoiceTimeEntries, timesheetEntries } from '@bos/db';
import { and, asc, eq, isNull } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';

/**
 * The annex rows of one invoice: its unreleased links joined to their entries, oldest first. Empty when none.
 * `includeReleased` also reads links a full credit note released: the issued PDF and the portal invoice keep their
 * annex after the invoice is credited.
 */
export async function timeAnnexOf(
  tx: DbTransaction,
  scope: TxScope,
  invoiceId: string,
  includeReleased = false,
): Promise<InvoiceTimeAnnexRow[]> {
  const rows = await tx
    .select({
      workDate: timesheetEntries.workDate,
      personName: invoiceTimeEntries.personName,
      hours: invoiceTimeEntries.hours,
      description: timesheetEntries.description,
    })
    .from(invoiceTimeEntries)
    .innerJoin(
      timesheetEntries,
      and(
        eq(timesheetEntries.tenantId, invoiceTimeEntries.tenantId),
        eq(timesheetEntries.organizationId, invoiceTimeEntries.organizationId),
        eq(timesheetEntries.id, invoiceTimeEntries.timesheetEntryId),
      ),
    )
    .where(
      and(
        eq(invoiceTimeEntries.tenantId, scope.tenantId),
        eq(invoiceTimeEntries.organizationId, scope.organizationId),
        eq(invoiceTimeEntries.invoiceId, invoiceId),
        includeReleased ? undefined : isNull(invoiceTimeEntries.releasedAt),
      ),
    )
    .orderBy(asc(timesheetEntries.workDate), asc(timesheetEntries.id));
  return rows.map((r) => ({
    workDate: r.workDate,
    personName: r.personName,
    hours: r.hours,
    description: r.description.trim() === '' ? null : r.description,
  }));
}
