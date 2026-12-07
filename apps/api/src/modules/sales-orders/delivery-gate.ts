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
import { Dec } from '@bos/money-rules';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';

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

/**
 * How the order's delivery is released, or null while it is held. The order detail, the manual release and the gate
 * all read this rule. A release row comes first: it records who let the delivery go before anything else did.
 */
export async function deliveryReleaseOf(
  tx: DbTransaction,
  scope: TxScope,
  ledger: LedgerService,
  order: ReleaseOrder,
  schedule: readonly ReleaseScheduleLine[],
): Promise<DeliveryReleaseState | null> {
  const [release] = await tx
    .select({
      releasedAt: salesOrderDeliveryReleases.releasedAt,
      reason: salesOrderDeliveryReleases.reason,
      releasedByName: users.displayName,
      releasedByUserId: salesOrderDeliveryReleases.releasedByUserId,
    })
    .from(salesOrderDeliveryReleases)
    .leftJoin(
      users,
      and(
        eq(users.tenantId, salesOrderDeliveryReleases.tenantId),
        eq(users.id, salesOrderDeliveryReleases.releasedByUserId),
      ),
    )
    .where(
      scoped(scope).where(
        salesOrderDeliveryReleases,
        eq(salesOrderDeliveryReleases.salesOrderId, order.id),
      ),
    )
    .limit(1);
  if (release !== undefined) {
    return {
      kind: 'override',
      releasedAt: release.releasedAt.toISOString(),
      releasedByName: release.releasedByName,
      releasedByUserId: release.releasedByUserId,
      reason: release.reason,
    };
  }
  // A draft or cancelled order has no delivery to release, so it is not "released" either.
  const open = order.status === 'confirmed' || order.status === 'completed';
  const none = { releasedAt: null, releasedByName: null, releasedByUserId: null, reason: null };
  if (open && !schedule.some((l) => l.trigger === 'advance' && l.status !== 'cancelled')) {
    return { kind: 'no_advance', ...none };
  }
  if (await advancePaid(tx, scope, ledger, schedule)) return { kind: 'advance_paid', ...none };
  if (open && (await creditTermsCover(tx, scope, order))) return { kind: 'credit_terms', ...none };
  return null;
}

/**
 * Plan A14: the order's advance invoice has an open amount of 0. False while there is no advance line, a
 * line without an issued invoice, or an invoice with no open item yet. The open amount comes from the ledger
 * (never stored: A8).
 */
export async function advancePaid(
  tx: DbTransaction,
  scope: TxScope,
  ledger: LedgerService,
  schedule: readonly ReleaseScheduleLine[],
): Promise<boolean> {
  const advance = schedule.filter((l) => l.trigger === 'advance' && l.status !== 'cancelled');
  if (advance.length === 0) return false;
  const invoiceIds: string[] = [];
  for (const line of advance) {
    if (line.status !== 'invoiced' || line.invoiceId === null) return false;
    invoiceIds.push(line.invoiceId);
  }
  const items = await tx
    .select({ id: openItems.id })
    .from(openItems)
    .where(
      scoped(scope).where(
        openItems,
        and(eq(openItems.sourceType, 'tax_invoice'), inArray(openItems.sourceId, invoiceIds)),
      ),
    );
  if (items.length !== invoiceIds.length) return false;
  const open = await ledger.openAmounts(
    tx,
    scope,
    items.map((i) => i.id),
  );
  return items.every((i) => {
    const amount = open.get(i.id);
    return amount !== undefined && new Dec(amount).isZero();
  });
}

/**
 * The order was agreed on credit terms (credit days above 0) and its customer is inside the credit limit now. No limit
 * set is not inside it, and at the limit is inside it (creditPosition holds only above it). An override on the deal
 * does not count: it let an over-limit order be confirmed, it does not release its delivery.
 */
export async function creditTermsCover(
  tx: DbTransaction,
  scope: TxScope,
  order: ReleaseOrder,
): Promise<boolean> {
  if (order.creditDays <= 0 || order.customerPartyId === null) return false;
  const position = await creditPosition(tx, scope, order.customerPartyId, NOTHING_PENDING);
  return position.creditLimit !== null && !position.held;
}

const notFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Sales order not found' });

@Injectable()
export class DeliveryGate {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly ledger: LedgerService,
  ) {}

  /**
   * Refuses unless the order's goods may leave now: 404 outside the caller's entity, 409 `sales_order_not_open` for
   * an order that is not confirmed, 409 `delivery_hold` while nothing releases it. Runs in the caller's transaction
   * under the order lock `recordRelease` takes, so a release and a dispatch never pass each other.
   */
  async assertReleasable(tx: DbTransaction, scope: TxScope, salesOrderId: string): Promise<void> {
    const [peek] = await tx
      .select({ id: salesOrders.id })
      .from(salesOrders)
      .where(scoped(scope).where(salesOrders, eq(salesOrders.id, salesOrderId)));
    if (peek === undefined) throw notFound();
    await this.ledger.lockForMoneyCommand(tx, scope, [
      { rank: 'sales_order', ids: [salesOrderId], table: salesOrders },
    ]);
    const read = await readOrder(tx, scope, salesOrderId);
    if (read === null) throw notFound();
    const { order, schedule } = read;
    if (order.status !== 'confirmed') {
      throw new ConflictException({
        code: 'sales_order_not_open',
        message: `A ${order.status} sales order cannot be delivered`,
      });
    }
    if ((await deliveryReleaseOf(tx, scope, this.ledger, order, schedule)) === null) {
      throw new ConflictException({
        code: 'delivery_hold',
        message:
          'Delivery is on hold for this order: the advance is not paid and nobody released it',
      });
    }
  }

  /** What assertReleasable would answer now, and why. A read: the caller checked its own permission. */
  status(scope: TxScope, salesOrderId: string): Promise<DeliveryGateStatus> {
    return withTx(
      this.db,
      scope,
      systemActor('delivery-gate'),
      async (tx) => {
        const read = await readOrder(tx, scope, salesOrderId);
        if (read === null) throw notFound();
        const { order, schedule } = read;
        const held = { held: true, kind: null, releasedBy: null, releasedAt: null };
        if (order.status !== 'confirmed') {
          return { ...held, reason: `The sales order is ${order.status}` };
        }
        const state = await deliveryReleaseOf(tx, scope, this.ledger, order, schedule);
        if (state === null)
          return { ...held, reason: 'Waiting for the advance payment or a release' };
        const released = { held: false, reason: null, releasedBy: null, releasedAt: null };
        switch (state.kind) {
          case 'override':
            return {
              held: false,
              kind: 'manual',
              reason: state.reason,
              releasedBy: state.releasedByUserId,
              releasedAt: state.releasedAt,
            };
          case 'advance_paid':
          case 'credit_terms':
            return { ...released, kind: state.kind };
          case 'no_advance':
            return { ...released, kind: null };
        }
      },
      READ_ONLY,
    );
  }
}

/** The order row and its schedule lines as the rule reads them; null when the order is not in the caller's entity. */
async function readOrder(
  tx: DbTransaction,
  scope: TxScope,
  salesOrderId: string,
): Promise<{ order: ReleaseOrder; schedule: ReleaseScheduleLine[] } | null> {
  const [order] = await tx
    .select({
      id: salesOrders.id,
      status: salesOrders.status,
      customerPartyId: salesOrders.customerPartyId,
      creditDays: salesOrders.creditDays,
    })
    .from(salesOrders)
    .where(scoped(scope).where(salesOrders, eq(salesOrders.id, salesOrderId)));
  if (order === undefined) return null;
  const schedule = await tx
    .select({
      trigger: billingScheduleLines.trigger,
      status: billingScheduleLines.status,
      invoiceId: billingScheduleLines.invoiceId,
    })
    .from(billingScheduleLines)
    .where(
      scoped(scope).where(
        billingScheduleLines,
        eq(billingScheduleLines.salesOrderId, salesOrderId),
      ),
    );
  return { order, schedule };
}
