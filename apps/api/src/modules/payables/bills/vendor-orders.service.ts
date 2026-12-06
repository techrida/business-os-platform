// VendorOrdersService: the purchase order pickers of the payables screens (U18 #12 and #13). The bill entry form and
// the payment request form name a PO; without a picker the person had to paste a raw id, and the accountant and
// Finance hold no purchase order read. Each picker sits under the grant of the form it serves (payables.bill.enter,
// payables.payment.request), never procurement's, and returns only what the picker shows: id, number, status and
// the vendor it belongs to. Scoped in SQL to the acting entity (scoped()) and, when asked, to one vendor. The bill
// picker also applies the record check the order's progress read makes for payables.bill.enter (on the purchase
// request the order was raised from), so it never offers an order the bill form then cannot load.
import { searchParam, type PoStatus } from '@bos/contracts';
import { purchaseOrders, purchaseRequests, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DB, type Db } from '../../../platform/db/db.module';
import { withTx, READ_ONLY } from '../../../platform/db/tx';
import { exactMatch } from '../../../platform/list';
import { purchaseRequestScopeWhere } from '../../procurement/requests/purchase-requests.service';
import { BILLABLE_PO_STATUSES } from './vendor-bill.rules';
import { VendorBillsCaller } from './vendor-bills.caller';

/** Query of both pickers: one vendor's orders (optional), searched by order number (optional), newest issued first. */
export const ListVendorOrdersQuerySchema = z.strictObject({
  vendorId: z.guid().optional(),
  q: searchParam,
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type ListVendorOrdersQuery = z.infer<typeof ListVendorOrdersQuerySchema>;

/**
 * The PO statuses a payment request may name: any order that was issued and not cancelled. The payment request
 * service accepts any PO of the vendor; a draft or cancelled one is never something to pay against, so the picker
 * leaves those out.
 */
export const PAYMENT_REQUEST_PO_STATUSES = [
  'issued',
  'partially_received',
  'fully_received',
  'amendment_pending',
  'closed',
  'short_closed',
] as const satisfies readonly PoStatus[];

export interface VendorOrderOptionDto {
  id: string;
  number: string;
  status: PoStatus;
  vendorId: string;
}

@Injectable()
export class VendorOrdersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: VendorBillsCaller,
  ) {}

  /**
   * The entity's POs a bill can be entered against (BILLABLE_PO_STATUSES, the statuses create() accepts) whose
   * purchase request the caller's payables.bill.enter reaches: an `own` grant lists only orders raised from the
   * caller's own requests. The same predicate as the progress read, in SQL before the limit.
   */
  billable(query: ListVendorOrdersQuery): Promise<VendorOrderOptionDto[]> {
    const { principal } = this.caller.current();
    return this.options(
      query,
      BILLABLE_PO_STATUSES,
      purchaseRequestScopeWhere(principal, 'payables.bill.enter'),
    );
  }

  /** The entity's POs a payment request can name. */
  forPaymentRequest(query: ListVendorOrdersQuery): Promise<VendorOrderOptionDto[]> {
    return this.options(query, PAYMENT_REQUEST_PO_STATUSES);
  }

  /**
   * Every order has its purchase request (a NOT NULL foreign key), so the join drops no row; `requestWhere`, when
   * given, is a predicate on that request. Only the picker columns are selected.
   */
  private options(
    query: ListVendorOrdersQuery,
    statuses: readonly PoStatus[],
    requestWhere?: SQL,
  ): Promise<VendorOrderOptionDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      (tx) =>
        tx
          .select({
            id: purchaseOrders.id,
            number: purchaseOrders.number,
            status: purchaseOrders.status,
            vendorId: purchaseOrders.vendorId,
          })
          .from(purchaseOrders)
          .innerJoin(
            purchaseRequests,
            and(
              eq(purchaseRequests.tenantId, purchaseOrders.tenantId),
              eq(purchaseRequests.organizationId, purchaseOrders.organizationId),
              eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
            ),
          )
          .where(
            scoped(scope).where(
              purchaseOrders,
              and(
                inArray(purchaseOrders.status, [...statuses]),
                query.vendorId === undefined
                  ? undefined
                  : eq(purchaseOrders.vendorId, query.vendorId),
                requestWhere,
                query.q === undefined ? undefined : exactMatch(query.q, [purchaseOrders.number]),
              ),
            ),
          )
          .orderBy(desc(purchaseOrders.issuedAt), desc(purchaseOrders.number))
          .limit(query.limit),
      READ_ONLY,
    );
  }
}
