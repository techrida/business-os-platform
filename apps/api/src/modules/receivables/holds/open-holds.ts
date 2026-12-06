// Which invoices have an open hold (unit C24, US-310). No Nest dependency, so the portal invoice reads and the reminder
// job (C25) can import it without importing ReceivablesModule. invoice_holds has the tenant row rule, so the caller's
// transaction must have set the tenant (withTx).
import { invoiceHolds } from '@bos/db';
import { and, eq, inArray } from 'drizzle-orm';

import { type DbTransaction } from '../../../platform/db/db.module';
import { type TxScope } from '../../../platform/db/tx';

/** The ids among `invoiceIds` that have an open hold in the scope's entity. Runs in the caller's transaction. */
export async function readOpenHoldInvoiceIds(
  tx: DbTransaction,
  scope: TxScope,
  invoiceIds: readonly string[],
): Promise<Set<string>> {
  if (invoiceIds.length === 0) return new Set();
  const rows = await tx
    .select({ invoiceId: invoiceHolds.invoiceId })
    .from(invoiceHolds)
    .where(
      and(
        eq(invoiceHolds.tenantId, scope.tenantId),
        eq(invoiceHolds.organizationId, scope.organizationId),
        eq(invoiceHolds.status, 'open'),
        inArray(invoiceHolds.invoiceId, [...invoiceIds]),
      ),
    );
  return new Set(rows.map((r) => r.invoiceId));
}
