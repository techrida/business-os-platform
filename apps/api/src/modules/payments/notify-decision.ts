// Tells the right person about a payment decision (C18, US-306). A staff-recorded payment that is rejected tells its
// staff submitter in the app. A portal payment emails the customer only while the per-company switch
// outbound.payment_notices is on, and a rejection's reason only when the reject stamped rejection_reason_shared. That
// column is frozen once the payment leaves `submitted` (payments_guard), so a rejection made while the switch was off
// never shows its reason, even when this runs again after the switch is on.
import { payments } from '@bos/db';
import { and, eq, sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import { readSetting } from '../../platform/settings/settings.service';

/** The customer's emails link to the portal payments list: the portal has no page for one payment. */
const PORTAL_PAYMENTS_PATH = '/payments/';

/** Sends the notices for a decision just written in `tx`; answers whether the rejection reason was shared. */
export async function notifyPaymentDecision(
  tx: DbTransaction,
  scope: TxScope,
  notify: NotifyService,
  input: { paymentId: string; decision: 'rejected' | 'verified' },
): Promise<{ reasonShared: boolean }> {
  const [row] = await tx
    .select({
      id: payments.id,
      channel: payments.channel,
      submittedBy: payments.submittedBy,
      number: payments.number,
      bankReference: payments.bankReference,
      receivedOn: payments.receivedOn,
      currency: payments.currency,
      amount: payments.amount,
      rejectionReason: payments.rejectionReason,
      rejectionReasonShared: payments.rejectionReasonShared,
    })
    .from(payments)
    .where(
      and(
        eq(payments.tenantId, scope.tenantId),
        eq(payments.organizationId, scope.organizationId),
        eq(payments.id, input.paymentId),
      ),
    );
  if (row === undefined) throw new Error('payment not found');
  const reference = row.number ?? row.bankReference ?? row.receivedOn;
  const amountText = `${row.currency} ${row.amount}`;
  const on = await paymentNoticesOn(tx, scope);

  if (input.decision === 'rejected') {
    if (row.channel === 'staff') {
      await notify.notifyUser(tx, {
        userId: row.submittedBy,
        title: `Payment ${reference} was rejected`,
        body: row.rejectionReason ?? '',
        link: `/payments/${row.id}`,
        dedupeKey: `payment.rejected:${row.id}`,
      });
    }
    if (row.channel === 'portal' && on && row.rejectionReasonShared) {
      const toEmail = await activeEmailOf(tx, scope, row.submittedBy);
      if (toEmail !== null) {
        await notify.notifyEmail(tx, {
          toEmail,
          template: 'payment.rejected',
          data: {
            paymentReference: reference,
            amount: amountText,
            reason: row.rejectionReason ?? '',
            linkPath: PORTAL_PAYMENTS_PATH,
          },
          dedupeKey: `payment.rejected.email:${row.id}`,
        });
        await recordNotice(tx, 'payment.rejection_notified', row.id, {
          template: 'payment.rejected',
          toUserId: row.submittedBy,
        });
      }
    }
    return { reasonShared: row.rejectionReasonShared };
  }

  if (row.channel === 'portal' && on) {
    const toEmail = await activeEmailOf(tx, scope, row.submittedBy);
    if (toEmail !== null) {
      await notify.notifyEmail(tx, {
        toEmail,
        template: 'payment.received',
        data: { paymentReference: reference, amount: amountText, linkPath: PORTAL_PAYMENTS_PATH },
        dedupeKey: `payment.received.email:${row.id}`,
      });
      await recordNotice(tx, 'payment.received_notified', row.id, {
        template: 'payment.received',
        toUserId: row.submittedBy,
      });
    }
  }
  return { reasonShared: false };
}

/** Switch outbound.payment_notices, read now (never cached). */
export async function paymentNoticesOn(q: Db | DbTransaction, scope: TxScope): Promise<boolean> {
  return (await readSetting(q, scope, 'outbound.payment_notices')).value === true;
}

/** The submitter's address when the user is active and has one; null sends nothing. */
async function activeEmailOf(
  tx: DbTransaction,
  scope: TxScope,
  userId: string,
): Promise<string | null> {
  const { rows } = await tx.execute<{ email: string | null }>(
    sql`SELECT email FROM app.users
         WHERE tenant_id = ${scope.tenantId} AND id = ${userId} AND status = 'active'`,
  );
  const email = rows[0]?.email ?? null;
  return email === null || email.trim() === '' ? null : email;
}

/** The audit row of a sent notice: the template and the user, never the address or the reason. */
async function recordNotice(
  tx: DbTransaction,
  action: 'payment.rejection_notified' | 'payment.received_notified',
  paymentId: string,
  after: { template: string; toUserId: string },
): Promise<void> {
  await tx.execute(
    sql`SELECT audit.record(${action}, 'payments', ${paymentId}, NULL::jsonb, ${JSON.stringify(after)}::jsonb, NULL::jsonb)`,
  );
}
