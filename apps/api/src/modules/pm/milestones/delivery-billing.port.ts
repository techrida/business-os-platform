// The seam customer sign-off of a billing milestone crosses into sales orders (D-P5-06). P5-U3 implements it on the
// locked SalesOrdersService.markBillableFromDelivery(); the lead binds the token in the wire PR. Until then nothing
// provides it, so PmMilestonesService injects it as optional and refuses a billing sign-off rather than accept a
// milestone whose schedule line nobody marked billable.
import type { MarkBillableFromDelivery } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/tx';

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
  ): Promise<void>;
}
