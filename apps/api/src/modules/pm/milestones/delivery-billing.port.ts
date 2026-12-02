// The seam customer sign-off of a billing milestone crosses into sales orders (D-P5-06). P5-U3 implements it on the
// locked SalesOrdersService.markBillableFromDelivery(); the milestone module binds that service to this port.
import type { MarkBillableFromDelivery } from '@bos/contracts';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export const DELIVERY_BILLING_PORT = Symbol('PM_DELIVERY_BILLING_PORT');

export interface DeliveryBillingPort {
  /**
   * Runs in the caller's transaction, so the milestone's acceptance and the line's billable mark commit or roll back
   * together. Idempotent on `input.idempotencyKey`.
   */
  markBillableFromDelivery(
    tx: DbTransaction,
    input: MarkBillableFromDelivery,
    actorUserId: string,
    scope: TxScope,
  ): Promise<void>;
}
