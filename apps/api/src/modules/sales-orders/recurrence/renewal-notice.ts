// Renewal notices of recurring orders (P7 C21, AC-8): thirty days (renewal_notice_days) before the last period of a
// term starts, Finance and the order's owner get a bell notice, once. Called by the billing-dates job per entity.
import { salesOrderRecurrences, salesOrders, scoped } from '@bos/db';
import { and, eq, isNull, ne } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { lastPeriodStartOf, renewalDueOn } from './recurrence-lines';

/** Sends the due notices of `scope`'s entity and marks each recurrence notified; returns how many it sent. */
export async function sendRenewalNotices(
  tx: DbTransaction,
  scope: TxScope,
  notify: Pick<NotifyService, 'notifyRole' | 'notifyUser'>,
  today: string,
): Promise<number> {
  const rows = await tx
    .select({
      rec: salesOrderRecurrences,
      orderId: salesOrders.id,
      number: salesOrders.number,
      createdBy: salesOrders.createdBy,
    })
    .from(salesOrderRecurrences)
    .innerJoin(
      salesOrders,
      and(
        eq(salesOrders.tenantId, salesOrderRecurrences.tenantId),
        eq(salesOrders.organizationId, salesOrderRecurrences.organizationId),
        eq(salesOrders.id, salesOrderRecurrences.salesOrderId),
      ),
    )
    .where(
      scoped(scope).where(
        salesOrderRecurrences,
        and(
          eq(salesOrderRecurrences.status, 'active'),
          ne(salesOrderRecurrences.renewalMode, 'none'),
          isNull(salesOrderRecurrences.renewalNotifiedAt),
          eq(salesOrders.status, 'confirmed'),
        ),
      ),
    );
  let sent = 0;
  for (const { rec, orderId, number, createdBy } of rows) {
    const due = renewalDueOn(rec);
    if (due === null || due > today) continue;
    const lps = lastPeriodStartOf(rec);
    const title = `Recurring order ${number ?? 'a sales order'} ends soon`;
    const body =
      rec.renewalMode === 'extend'
        ? `The last period starts on ${lps}. This order is set to renew: open it and press Renew.`
        : `The last period starts on ${lps}. Renew it or let it end.`;
    const link = `/sales-orders/${orderId}`;
    await notify.notifyRole(tx, 'finance', {
      title,
      body,
      link,
      dedupeKey: `recurrence.renewal_due:${rec.id}:${lps}:finance`,
    });
    if (createdBy !== null) {
      await notify.notifyUser(tx, {
        userId: createdBy,
        title,
        body,
        link,
        dedupeKey: `recurrence.renewal_due:${rec.id}:${lps}:${createdBy}`,
      });
    }
    // A job field, like C20's marks: no version bump and updatedAt stays.
    await tx
      .update(salesOrderRecurrences)
      .set({ renewalNotifiedAt: new Date() })
      .where(scoped(scope).where(salesOrderRecurrences, eq(salesOrderRecurrences.id, rec.id)));
    sent += 1;
  }
  return sent;
}
