// The aging reads (C19): open receivable debits as of a Kathmandu day, with the project of their invoice, and the
// promises to pay on still-open invoices. One statement each, scoped to the acting entity.
import type { Currency } from '@bos/contracts';
import { invoices, openItemBalances, paymentPromises } from '@bos/db';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { escapeLike } from '../../parties/parties.normalize';
import type { AgingItem, AgingPromise } from '../receivables.rules';

export interface AgingRead {
  /** The as-of day, `YYYY-MM-DD`. */
  asOf: string;
  /** True when `asOf` is the Kathmandu today: the read then equals open_item_balances exactly. */
  isToday: boolean;
  customerId?: string;
  currency?: Currency;
  /** Already trimmed and at least MIN_SEARCH_LENGTH long. */
  search?: string;
}

interface ItemRow extends Record<string, unknown> {
  customerId: string;
  customerName: string;
  currency: Currency;
  openAmount: string;
  dueDate: string;
  projectId: string | null;
  projectName: string | null;
  hasOpenHold: boolean;
}

/**
 * The open receivable debits of the entity as of `read.asOf`. On the Kathmandu today every allocation counts, as
 * open_item_balances counts them, whatever the database clock says. For a past day only allocations made on or
 * before it count, and documents dated after it are left out. The project is the earliest non-cancelled project
 * on the invoice's sales order; an item without one is "No project".
 */
export async function readAgingItems(
  tx: DbTransaction,
  scope: TxScope,
  read: AgingRead,
): Promise<AgingItem[]> {
  const asOfAllocations = read.isToday
    ? sql``
    : sql`AND (a.created_at AT TIME ZONE 'Asia/Kathmandu')::date <= ${read.asOf}::date`;
  const pattern = read.search === undefined ? undefined : `%${escapeLike(read.search)}%`;
  const filters = [
    ...(read.isToday ? [] : [sql`AND oi.document_date <= ${read.asOf}::date`]),
    ...(read.customerId === undefined ? [] : [sql`AND oi.customer_party_id = ${read.customerId}`]),
    ...(read.currency === undefined ? [] : [sql`AND oi.currency = ${read.currency}`]),
    ...(pattern === undefined
      ? []
      : [sql`AND (pa.legal_name ILIKE ${pattern} OR pr.name ILIKE ${pattern})`]),
  ];
  const { rows } = await tx.execute<ItemRow>(sql`
    SELECT oi.customer_party_id AS "customerId",
           pa.legal_name AS "customerName",
           oi.currency AS "currency",
           (oi.amount - COALESCE(al.allocated, 0))::numeric(18, 2)::text AS "openAmount",
           COALESCE(oi.due_date, oi.document_date)::text AS "dueDate",
           pr.id AS "projectId",
           pr.name AS "projectName",
           EXISTS (SELECT 1 FROM app.invoice_holds h
                    WHERE h.tenant_id = oi.tenant_id AND h.organization_id = oi.organization_id
                      AND h.invoice_id = inv.id AND h.status = 'open') AS "hasOpenHold"
      FROM app.open_items oi
      JOIN app.parties pa ON pa.tenant_id = oi.tenant_id AND pa.id = oi.customer_party_id
      LEFT JOIN app.invoices inv
             ON inv.tenant_id = oi.tenant_id AND inv.organization_id = oi.organization_id
            AND inv.id = oi.source_id AND oi.source_type IN ('tax_invoice', 'debit_note')
      LEFT JOIN LATERAL (
             SELECT p.id, p.name FROM app.projects p
              WHERE p.tenant_id = inv.tenant_id AND p.organization_id = inv.organization_id
                AND p.sales_order_id = inv.sales_order_id AND p.status <> 'cancelled'
              ORDER BY p.created_at, p.id
              LIMIT 1) pr ON true
      LEFT JOIN LATERAL (
             SELECT sum(a.amount) AS allocated FROM app.open_item_allocations a
              WHERE a.tenant_id = oi.tenant_id AND a.organization_id = oi.organization_id
                AND a.debit_item_id = oi.id
                ${asOfAllocations}) al ON true
     WHERE oi.tenant_id = ${scope.tenantId} AND oi.organization_id = ${scope.organizationId}
       AND oi.side = 'receivable' AND oi.direction = 'debit'
       AND oi.amount - COALESCE(al.allocated, 0) > 0
       ${sql.join(filters, sql` `)}`);
  return rows.map((r) => ({
    customerId: r.customerId,
    customerName: r.customerName,
    currency: r.currency,
    openAmount: r.openAmount,
    dueDate: r.dueDate,
    projectId: r.projectId,
    projectName: r.projectName,
    hasOpenHold: r.hasOpenHold,
  }));
}

/**
 * F1-Q33: the open and missed promises to pay on invoices that still have an open amount today, in one read for the
 * whole report (no per-row query), with the project of each invoice. Paying the invoice (or crediting it to zero)
 * drops its promises from the next read: nothing is stored. The status list is explicit so a replaced (or any later)
 * status never shows here.
 */
export async function readAgingPromises(
  tx: DbTransaction,
  scope: TxScope,
): Promise<AgingPromise[]> {
  const rows = await tx
    .select({
      customerId: invoices.customerPartyId,
      currency: invoices.currency,
      status: paymentPromises.status,
      promisedDate: paymentPromises.promisedDate,
      invoiceId: invoices.id,
      invoiceNumber: invoices.number,
      projectId: sql<string | null>`(
        SELECT p."id" FROM "app"."projects" p
         WHERE p."tenant_id" = ${invoices.tenantId} AND p."organization_id" = ${invoices.organizationId}
           AND p."sales_order_id" = ${invoices.salesOrderId} AND p."status" <> 'cancelled'
         ORDER BY p."created_at", p."id" LIMIT 1)`,
    })
    .from(paymentPromises)
    .innerJoin(
      invoices,
      and(
        eq(invoices.tenantId, paymentPromises.tenantId),
        eq(invoices.organizationId, paymentPromises.organizationId),
        eq(invoices.id, paymentPromises.invoiceId),
      ),
    )
    .innerJoin(
      openItemBalances,
      and(
        eq(openItemBalances.tenantId, invoices.tenantId),
        eq(openItemBalances.organizationId, invoices.organizationId),
        eq(openItemBalances.sourceId, invoices.id),
        sql`${openItemBalances.sourceType} = ${invoices.kind}`,
        eq(openItemBalances.side, 'receivable'),
        eq(openItemBalances.direction, 'debit'),
      ),
    )
    .where(
      and(
        eq(paymentPromises.tenantId, scope.tenantId),
        eq(paymentPromises.organizationId, scope.organizationId),
        inArray(paymentPromises.status, ['open', 'missed']),
        gt(openItemBalances.openAmount, '0'),
      ),
    );
  // An issued invoice always has a customer and a number; a row without either has nothing to link to.
  return rows.flatMap((r) =>
    r.customerId === null || r.invoiceNumber === null
      ? []
      : [
          {
            customerId: r.customerId,
            currency: r.currency,
            projectId: r.projectId,
            status: r.status === 'open' ? ('open' as const) : ('missed' as const),
            promisedDate: r.promisedDate,
            invoiceId: r.invoiceId,
            invoiceNumber: r.invoiceNumber,
          },
        ],
  );
}
