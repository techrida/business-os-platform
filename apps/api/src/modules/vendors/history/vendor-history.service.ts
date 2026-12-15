import {
  VendorHistoryRowSchema,
  VENDOR_HISTORY_PAGE_SIZE,
  type ListVendorHistoryQuery,
  type RecordActivityRow,
  type VendorHistoryRow,
} from '@bos/contracts';
import {
  purchaseOrders,
  purchaseRequests,
  receipts,
  rfqVendors,
  rfqs,
  vendorBills,
  vendorQuotations,
} from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { holdsPoRead, poReadWhere } from '../../procurement/orders/po-read-access';
import { VendorsCaller } from '../vendors.caller';
import { VendorsService } from '../vendors.service';
import { recordActivity } from './record-activity';

type RawHistoryRow = Record<string, unknown> & {
  kind: string;
  id: string;
  number: string | null;
  status: string;
  date: string;
  amount_npr: string | null;
};

@Injectable()
export class VendorHistoryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: VendorsCaller,
    private readonly vendors: VendorsService,
    private readonly audit: AuditService,
  ) {}

  async list(vendorId: string, query: ListVendorHistoryQuery): Promise<VendorHistoryRow[]> {
    const { scope, actor, principal } = this.caller.current();
    await this.vendors.get(vendorId);

    const branches: SQL[] = [];
    if (principal.grants.has('procurement.sourcing')) {
      branches.push(sql`
        SELECT 'rfq' AS kind, ${rfqs.id} AS id, ${rfqs.number} AS number, ${rfqs.status} AS status,
               (${rfqVendors.invitedAt} AT TIME ZONE 'Asia/Kathmandu')::date::text AS date,
               NULL::text AS amount_npr
          FROM ${rfqVendors}
          JOIN ${rfqs} ON ${rfqs.tenantId} = ${rfqVendors.tenantId} AND ${rfqs.id} = ${rfqVendors.rfqId}
         WHERE ${rfqVendors.tenantId} = ${scope.tenantId} AND ${rfqVendors.organizationId} = ${scope.organizationId}
           AND ${rfqVendors.vendorId} = ${vendorId}
      `);
      branches.push(sql`
        SELECT 'quotation' AS kind, ${vendorQuotations.id} AS id, ${vendorQuotations.vendorRef} AS number,
               CASE WHEN ${rfqs.recommendedQuotationId} = ${vendorQuotations.id} THEN 'recommended' ELSE 'recorded' END AS status,
               (${vendorQuotations.createdAt} AT TIME ZONE 'Asia/Kathmandu')::date::text AS date,
               ${vendorQuotations.totalNpr}::text AS amount_npr
          FROM ${vendorQuotations}
          JOIN ${rfqs} ON ${rfqs.tenantId} = ${vendorQuotations.tenantId} AND ${rfqs.id} = ${vendorQuotations.rfqId}
         WHERE ${vendorQuotations.tenantId} = ${scope.tenantId} AND ${vendorQuotations.organizationId} = ${scope.organizationId}
           AND ${vendorQuotations.vendorId} = ${vendorId}
      `);
    }

    if (holdsPoRead(principal)) {
      const poReach = poReadWhere(principal) ?? sql`true`;
      branches.push(sql`
        SELECT 'purchase_order' AS kind, ${purchaseOrders.id} AS id, ${purchaseOrders.number} AS number,
               ${purchaseOrders.status} AS status,
               (coalesce(${purchaseOrders.issuedAt}, ${purchaseOrders.createdAt}) AT TIME ZONE 'Asia/Kathmandu')::date::text AS date,
               ${purchaseOrders.approvedTotalNpr}::text AS amount_npr
          FROM ${purchaseOrders}
          JOIN ${purchaseRequests} ON ${purchaseRequests.tenantId} = ${purchaseOrders.tenantId}
                                AND ${purchaseRequests.organizationId} = ${purchaseOrders.organizationId}
                                AND ${purchaseRequests.id} = ${purchaseOrders.purchaseRequestId}
         WHERE ${purchaseOrders.tenantId} = ${scope.tenantId} AND ${purchaseOrders.organizationId} = ${scope.organizationId}
           AND ${purchaseOrders.vendorId} = ${vendorId} AND (${poReach})
      `);
      branches.push(sql`
        SELECT 'receipt' AS kind, ${receipts.id} AS id, ${receipts.number} AS number, ${receipts.status} AS status,
               ${receipts.receivedAt}::date::text AS date, NULL::text AS amount_npr
          FROM ${receipts}
          JOIN ${purchaseOrders} ON ${purchaseOrders.tenantId} = ${receipts.tenantId}
                                AND ${purchaseOrders.organizationId} = ${receipts.organizationId}
                                AND ${purchaseOrders.id} = ${receipts.purchaseOrderId}
          JOIN ${purchaseRequests} ON ${purchaseRequests.tenantId} = ${purchaseOrders.tenantId}
                                AND ${purchaseRequests.organizationId} = ${purchaseOrders.organizationId}
                                AND ${purchaseRequests.id} = ${purchaseOrders.purchaseRequestId}
         WHERE ${receipts.tenantId} = ${scope.tenantId} AND ${receipts.organizationId} = ${scope.organizationId}
           AND ${purchaseOrders.vendorId} = ${vendorId} AND (${poReach})
      `);
    }

    if (principal.grants.has('payables.bill.read')) {
      branches.push(sql`
        SELECT 'bill' AS kind, ${vendorBills.id} AS id, ${vendorBills.number} AS number,
               ${vendorBills.status} AS status, ${vendorBills.invoiceDate}::date::text AS date,
               ${vendorBills.payableTotalNpr}::text AS amount_npr
          FROM ${vendorBills}
         WHERE ${vendorBills.tenantId} = ${scope.tenantId} AND ${vendorBills.organizationId} = ${scope.organizationId}
           AND ${vendorBills.vendorId} = ${vendorId}
      `);
    }

    if (branches.length === 0) return [];

    const offset = (query.page - 1) * VENDOR_HISTORY_PAGE_SIZE;
    const result = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        tx.execute<RawHistoryRow>(sql`
          SELECT kind, id, number, status, date, amount_npr
            FROM (${sql.join(branches, sql` UNION ALL `)}) AS history
           ORDER BY date DESC, kind ASC, id ASC
           LIMIT ${VENDOR_HISTORY_PAGE_SIZE} OFFSET ${offset}
        `),
      READ_ONLY,
    );
    return result.rows.map((row) =>
      VendorHistoryRowSchema.parse({
        kind: row.kind,
        id: row.id,
        number: row.number,
        status: row.status,
        date: row.date,
        amountNpr: row.amount_npr,
      }),
    );
  }

  async activity(vendorId: string): Promise<RecordActivityRow[]> {
    const { scope } = this.caller.current();
    await this.vendors.get(vendorId);
    return recordActivity(this.audit, scope, 'vendor', vendorId);
  }
}
