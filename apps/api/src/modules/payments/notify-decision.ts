// Tells the right person about a payment decision (C18, US-306). A staff-recorded payment that is rejected tells its
// staff submitter in the app. A portal payment emails the customer only while the per-company switch
// outbound.payment_notices is on, and a rejection's reason only when the reject stamped rejection_reason_shared.
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import { readSetting } from '../../platform/settings/settings.service';

/** Sends the notices for a decision just written in `tx`; answers whether the rejection reason was shared. */
export async function notifyPaymentDecision(
  _tx: DbTransaction,
  _scope: TxScope,
  _notify: NotifyService,
  _input: { paymentId: string; decision: 'rejected' | 'verified' },
): Promise<{ reasonShared: boolean }> {
  throw new Error('not implemented');
}

/** Switch outbound.payment_notices, read now (never cached). */
export async function paymentNoticesOn(q: Db | DbTransaction, scope: TxScope): Promise<boolean> {
  return (await readSetting(q, scope, 'outbound.payment_notices')).value === true;
}
