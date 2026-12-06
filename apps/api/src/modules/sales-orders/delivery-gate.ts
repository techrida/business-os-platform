// The delivery hold rule in one place (P7 C27, F1-Q32): the order detail, the manual release and Supply's dispatch all
// read it. An order's delivery is released by, in this order: a release row (someone let it go with a reason), an open
// order with no advance line to wait for, a paid advance (plan A14), or an open order agreed on credit terms whose
// customer is inside its credit limit now. Otherwise it is held. `DeliveryGate.assertReleasable` runs in the caller's
// transaction under the order lock `recordRelease` takes, and never retries.
import {
  billingScheduleLines,
  openItems,
  salesOrderDeliveryReleases,
  salesOrders,
  scoped,
  users,
} from '@bos/db';
import type { DeliveryGateStatus, SalesOrderStatus } from '@bos/contracts';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';

import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { LedgerService } from '../ledger/ledger.service';
import { creditPosition, type PendingOrder } from '../opportunities/credit-hold';

/** The release kinds of the order detail (`DELIVERY_RELEASE_KINDS`, packages/contracts/src/sales.ts). */
export type DeliveryReleaseState = {
  kind: 'advance_paid' | 'no_advance' | 'override' | 'credit_terms';
  releasedAt: string | null;
  releasedByName: string | null;
  /** Set for `override` only; the detail DTO does not carry it, the gate's status does. */
  releasedByUserId: string | null;
  reason: string | null;
};

/** What the rule reads of the order. */
export interface ReleaseOrder {
  id: string;
  status: SalesOrderStatus;
  customerPartyId: string | null;
  creditDays: number;
}

/** What the rule reads of each schedule line. */
export type ReleaseScheduleLine = Pick<
  typeof billingScheduleLines.$inferSelect,
  'trigger' | 'status' | 'invoiceId'
>;

/**
 * The order being released is confirmed, so creditPosition already counts it in `uninvoiced`; nothing is pending on top.
 */
export const NOTHING_PENDING: PendingOrder = {
  version: { currency: 'NPR', total: '0.00', amountNpr: '0.00' },
};

export async function deliveryReleaseOf(
  tx: DbTransaction,
  scope: TxScope,
  ledger: LedgerService,
  order: ReleaseOrder,
  schedule: readonly ReleaseScheduleLine[],
): Promise<DeliveryReleaseState | null> {
  throw new Error('not implemented');
}

export async function advancePaid(
  tx: DbTransaction,
  scope: TxScope,
  ledger: LedgerService,
  schedule: readonly ReleaseScheduleLine[],
): Promise<boolean> {
  throw new Error('not implemented');
}

export async function creditTermsCover(
  tx: DbTransaction,
  scope: TxScope,
  order: ReleaseOrder,
): Promise<boolean> {
  throw new Error('not implemented');
}

@Injectable()
export class DeliveryGate {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly ledger: LedgerService,
  ) {}

  assertReleasable(tx: DbTransaction, scope: TxScope, salesOrderId: string): Promise<void> {
    throw new Error('not implemented');
  }

  status(scope: TxScope, salesOrderId: string): Promise<DeliveryGateStatus> {
    throw new Error('not implemented');
  }
}
