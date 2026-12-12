// The nine procurement registers (S12). Every read is bound to the acting entity through scoped(), every join
// matches the tenant and the entity (vendors are tenant-level and join on the tenant alone), and money leaves as
// NPR decimal strings. One page costs a fixed number of queries: the page, its count and one grouped query per kind
// of extra data. Open commitments is the exception the lead ruled on: its remaining value is only known after
// remainingValue() runs, so it reads every matched order, filters positive remainders, and only then counts,
// totals and pages; limiting the candidate set first would hide later positive orders and understate the totals.
import type { BuyingDeskView, ProcurementReportName } from '@bos/contracts';
import {
  approvalRequests,
  purchaseOrderLines,
  purchaseOrders,
  purchaseRequestLines,
  purchaseRequests,
  projects,
  receiptLines,
  receipts,
  rfqVendors,
  rfqs,
  scoped,
  users,
  vendorBills,
  vendorQuotations,
  vendors,
} from '@bos/db';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import Decimal from 'decimal.js';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { remainingValue } from '../orders/purchase-order.rules';
import { purchaseRequestScopeWhere } from '../requests/purchase-requests.service';
import { EMERGENCY_REVIEW_DOCUMENT_TYPE } from '../receipts/emergency-review';
import {
  PROCUREMENT_EXPORT_MAX_ROWS,
  RFQ_CLOSING_DAYS,
  money2,
  percent1,
  statusText,
  type ReportFilter,
  type ReportPage,
  type ReportRead,
  type ReportRow,
} from './procurement-report.rules';

/** The three statuses in which an order still commits money; the status filter narrows within them. */
const OPEN_COMMITMENT_STATUSES = ['issued', 'partially_received', 'amendment_pending'] as const;

/** A page of one report, or every row when `page` is null. */
async function counted(query: PromiseLike<{ n: number }[]>): Promise<number> {
  const [row] = await query;
  return row?.n ?? 0;
}

/** The two slice bounds of a read: the requested page, or every row up to the export cap plus one. */
function windowOf(page: ReportPage | null): { limit: number; offset: number } {
  return page === null ? { limit: PROCUREMENT_EXPORT_MAX_ROWS + 1, offset: 0 } : page;
}

/** The Kathmandu calendar day of a timestamp column, as `YYYY-MM-DD`. */
function dayOf(column: AnyPgColumn): SQL<string> {
  return sql<string>`(${column} AT TIME ZONE 'Asia/Kathmandu')::date::text`;
}

function fromDay(column: AnyPgColumn, from: string | undefined): SQL | undefined {
  return from === undefined
    ? undefined
    : sql`(${column} AT TIME ZONE 'Asia/Kathmandu')::date >= ${from}::date`;
}

function toDay(column: AnyPgColumn, to: string | undefined): SQL | undefined {
  return to === undefined
    ? undefined
    : sql`(${column} AT TIME ZONE 'Asia/Kathmandu')::date <= ${to}::date`;
}

function fromDate(column: AnyPgColumn, from: string | undefined): SQL | undefined {
  return from === undefined ? undefined : sql`${column} >= ${from}::date`;
}

function toDate(column: AnyPgColumn, to: string | undefined): SQL | undefined {
  return to === undefined ? undefined : sql`${column} <= ${to}::date`;
}

/** The status filter; a value the column cannot hold simply matches nothing. */
function inStatus(column: AnyPgColumn, status: readonly string[] | undefined): SQL | undefined {
  if (status === undefined || status.length === 0) return undefined;
  return sql`${column} in (${sql.join(
    status.map((value) => sql`${value}`),
    sql`, `,
  )})`;
}

interface RemainingOrder {
  id: string;
  currency: string;
  fxRate: string;
}

interface LineRow {
  poId: string;
  lineId: string;
  orderedQuantity: string;
  cancelledQuantity: string;
  lineTotal: string;
}

interface NprRemaining {
  orderedNpr: string;
  receivedNpr: string;
  remainingNpr: string;
}

/** remainingValue() per order, converted to NPR at the order's snapshot rate; the one place the formula is called. */
function remainingByOrder(
  orders: readonly RemainingOrder[],
  lines: readonly LineRow[],
  received: ReadonlyMap<string, string>,
): Map<string, NprRemaining> {
  const linesBy = new Map<string, LineRow[]>();
  for (const line of lines) {
    const list = linesBy.get(line.poId);
    if (list === undefined) linesBy.set(line.poId, [line]);
    else list.push(line);
  }
  const out = new Map<string, NprRemaining>();
  for (const order of orders) {
    const value = remainingValue(
      order.currency,
      (linesBy.get(order.id) ?? []).map((line) => ({
        orderedQuantity: line.orderedQuantity,
        cancelledQuantity: line.cancelledQuantity,
        lineTotal: line.lineTotal,
        receivedQuantity: received.get(line.lineId) ?? '0',
      })),
    );
    const rate = new Decimal(order.fxRate);
    out.set(order.id, {
      orderedNpr: money2(new Decimal(value.orderedTotal).times(rate)),
      receivedNpr: money2(new Decimal(value.receivedValue).times(rate)),
      remainingNpr: money2(new Decimal(value.remainingValue).times(rate)),
    });
  }
  return out;
}

/**
 * The remaining value of the given orders: two queries for the whole set, never one per order. Each query binds
 * the order ids as one array parameter, so a large set stays one planner-visible value instead of thousands of
 * bind placeholders.
 */
async function remainingOf(
  tx: DbTransaction,
  scope: TxScope,
  orders: readonly RemainingOrder[],
): Promise<Map<string, NprRemaining>> {
  if (orders.length === 0) return new Map();
  const ids = orders.map((order) => order.id);
  const inOrders = sql`${purchaseOrderLines.purchaseOrderId} = ANY(${sql.param(ids)}::uuid[])`;
  const lines = await tx
    .select({
      poId: purchaseOrderLines.purchaseOrderId,
      lineId: purchaseOrderLines.id,
      orderedQuantity: purchaseOrderLines.orderedQuantity,
      cancelledQuantity: purchaseOrderLines.cancelledQuantity,
      lineTotal: purchaseOrderLines.lineTotal,
    })
    .from(purchaseOrderLines)
    .where(scoped(scope).where(purchaseOrderLines, inOrders));
  const received = await receivedOfOrders(
    tx,
    scope,
    sql`${receiptLines.purchaseOrderId} = ANY(${sql.param(ids)}::uuid[])`,
  );
  return remainingByOrder(orders, lines, received);
}

/** Confirmed receipt quantities per order line (the quantities receivedOf(...).confirmed counts). */
async function receivedOfOrders(
  tx: DbTransaction,
  scope: TxScope,
  orderCondition: SQL,
): Promise<Map<string, string>> {
  const rows = await tx
    .select({
      lineId: receiptLines.poLineId,
      quantity: sql<string>`sum(${receiptLines.quantity})`,
    })
    .from(receiptLines)
    .innerJoin(
      receipts,
      and(
        eq(receipts.tenantId, receiptLines.tenantId),
        eq(receipts.organizationId, receiptLines.organizationId),
        eq(receipts.id, receiptLines.receiptId),
      ),
    )
    .where(
      scoped(scope).where(
        receiptLines,
        and(orderCondition, notInArray(receipts.status, ['draft', 'discarded'])),
      ),
    )
    .groupBy(receiptLines.poLineId);
  return new Map(rows.map((row) => [row.lineId, row.quantity]));
}

/** 1. Every purchase request, newest first. */
async function readPurchaseRequests(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const where = and(
    scoped(scope).where(purchaseRequests),
    fromDay(purchaseRequests.createdAt, filter.from),
    toDay(purchaseRequests.createdAt, filter.to),
    filter.projectId === undefined ? undefined : eq(purchaseRequests.projectId, filter.projectId),
    inStatus(purchaseRequests.status, filter.status),
  );
  const total = await counted(
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(purchaseRequests)
      .where(where),
  );
  const window = windowOf(page);
  const rows = await tx
    .select({
      id: purchaseRequests.id,
      number: purchaseRequests.number,
      createdOn: dayOf(purchaseRequests.createdAt),
      requester: users.displayName,
      project: projects.name,
      requiredBy: purchaseRequests.requiredBy,
      status: purchaseRequests.status,
      estimatedTotalNpr: purchaseRequests.estimatedTotalNpr,
    })
    .from(purchaseRequests)
    .leftJoin(
      users,
      and(
        eq(users.tenantId, purchaseRequests.tenantId),
        eq(users.id, purchaseRequests.requesterUserId),
      ),
    )
    .leftJoin(
      projects,
      and(
        eq(projects.tenantId, purchaseRequests.tenantId),
        eq(projects.organizationId, purchaseRequests.organizationId),
        eq(projects.id, purchaseRequests.projectId),
      ),
    )
    .where(where)
    .orderBy(desc(purchaseRequests.createdAt), desc(purchaseRequests.id))
    .limit(window.limit)
    .offset(window.offset);
  return {
    rows: rows.map((row): ReportRow => ({
      number: row.number ?? 'Draft',
      numberHref: `/procurement/requests/${row.id}`,
      createdOn: row.createdOn,
      requester: row.requester,
      project: row.project,
      requiredBy: row.requiredBy,
      status: statusText(row.status),
      estimatedNpr: row.estimatedTotalNpr === null ? null : money2(row.estimatedTotalNpr),
    })),
    total,
    totals: null,
  };
}

/** 2. Every RFQ with its live quotation count and invited vendors, newest deadline first. */
async function readRfqs(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const where = and(
    scoped(scope).where(rfqs),
    fromDay(rfqs.createdAt, filter.from),
    toDay(rfqs.createdAt, filter.to),
    inStatus(rfqs.status, filter.status),
    filter.projectId === undefined ? undefined : eq(purchaseRequests.projectId, filter.projectId),
    filter.vendorId === undefined
      ? undefined
      : exists(
          tx
            .select({ one: sql`1` })
            .from(rfqVendors)
            .where(
              and(
                eq(rfqVendors.tenantId, rfqs.tenantId),
                eq(rfqVendors.organizationId, rfqs.organizationId),
                eq(rfqVendors.rfqId, rfqs.id),
                eq(rfqVendors.vendorId, filter.vendorId),
              ),
            ),
        ),
  );
  const requestJoin = and(
    eq(purchaseRequests.tenantId, rfqs.tenantId),
    eq(purchaseRequests.organizationId, rfqs.organizationId),
    eq(purchaseRequests.id, rfqs.purchaseRequestId),
  );
  const total = await counted(
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(rfqs)
      .innerJoin(purchaseRequests, requestJoin)
      .where(where),
  );
  const window = windowOf(page);
  const rows = await tx
    .select({
      id: rfqs.id,
      number: rfqs.number,
      request: purchaseRequests.number,
      deadline: dayOf(rfqs.deadline),
      status: rfqs.status,
    })
    .from(rfqs)
    .innerJoin(purchaseRequests, requestJoin)
    .where(where)
    .orderBy(desc(rfqs.deadline), desc(rfqs.id))
    .limit(window.limit)
    .offset(window.offset);
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return { rows: [], total, totals: null };
  const invited = await tx
    .select({ rfqId: rfqVendors.rfqId, n: sql<number>`count(*)::int` })
    .from(rfqVendors)
    .where(scoped(scope).where(rfqVendors, inArray(rfqVendors.rfqId, ids)))
    .groupBy(rfqVendors.rfqId);
  const quoted = await tx
    .select({ rfqId: vendorQuotations.rfqId, n: sql<number>`count(*)::int` })
    .from(vendorQuotations)
    .where(
      scoped(scope).where(
        vendorQuotations,
        and(inArray(vendorQuotations.rfqId, ids), isNull(vendorQuotations.supersededById)),
      ),
    )
    .groupBy(vendorQuotations.rfqId);
  const invitedBy = new Map(invited.map((row) => [row.rfqId, row.n]));
  const quotedBy = new Map(quoted.map((row) => [row.rfqId, row.n]));
  return {
    rows: rows.map((row): ReportRow => ({
      number: row.number,
      numberHref: `/procurement/rfqs/${row.id}`,
      request: row.request,
      deadline: row.deadline,
      status: statusText(row.status),
      invited: String(invitedBy.get(row.id) ?? 0),
      quotes: String(quotedBy.get(row.id) ?? 0),
    })),
    total,
    totals: null,
  };
}

/** 3. Each recommended RFQ against its live quotation range, newest first. */
async function readComparisons(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const where = and(
    scoped(scope).where(rfqs),
    isNotNull(rfqs.recommendedQuotationId),
    fromDay(rfqs.createdAt, filter.from),
    toDay(rfqs.createdAt, filter.to),
    inStatus(rfqs.status, filter.status),
    filter.projectId === undefined ? undefined : eq(purchaseRequests.projectId, filter.projectId),
    filter.vendorId === undefined ? undefined : eq(vendorQuotations.vendorId, filter.vendorId),
  );
  const requestJoin = and(
    eq(purchaseRequests.tenantId, rfqs.tenantId),
    eq(purchaseRequests.organizationId, rfqs.organizationId),
    eq(purchaseRequests.id, rfqs.purchaseRequestId),
  );
  const quotationJoin = and(
    eq(vendorQuotations.tenantId, rfqs.tenantId),
    eq(vendorQuotations.organizationId, rfqs.organizationId),
    eq(vendorQuotations.id, rfqs.recommendedQuotationId),
  );
  const total = await counted(
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(rfqs)
      .innerJoin(purchaseRequests, requestJoin)
      .innerJoin(vendorQuotations, quotationJoin)
      .where(where),
  );
  const window = windowOf(page);
  const rows = await tx
    .select({
      id: rfqs.id,
      number: rfqs.number,
      recommendedVendor: vendors.legalName,
      recommendedNpr: vendorQuotations.totalNpr,
    })
    .from(rfqs)
    .innerJoin(purchaseRequests, requestJoin)
    .innerJoin(vendorQuotations, quotationJoin)
    .innerJoin(
      vendors,
      and(
        eq(vendors.tenantId, vendorQuotations.tenantId),
        eq(vendors.id, vendorQuotations.vendorId),
      ),
    )
    .where(where)
    .orderBy(desc(rfqs.createdAt), desc(rfqs.id))
    .limit(window.limit)
    .offset(window.offset);
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return { rows: [], total, totals: null };
  const ranges = await tx
    .select({
      rfqId: vendorQuotations.rfqId,
      lowest: sql<string>`min(${vendorQuotations.totalNpr})`,
      highest: sql<string>`max(${vendorQuotations.totalNpr})`,
      quotes: sql<number>`count(*)::int`,
    })
    .from(vendorQuotations)
    .where(
      scoped(scope).where(
        vendorQuotations,
        and(inArray(vendorQuotations.rfqId, ids), isNull(vendorQuotations.supersededById)),
      ),
    )
    .groupBy(vendorQuotations.rfqId);
  const rangeBy = new Map(ranges.map((row) => [row.rfqId, row]));
  return {
    rows: rows.map((row): ReportRow => {
      const range = rangeBy.get(row.id);
      const recommended = new Decimal(row.recommendedNpr);
      const lowest = range?.lowest ?? null;
      return {
        number: row.number,
        numberHref: `/procurement/rfqs/${row.id}`,
        recommendedVendor: row.recommendedVendor,
        recommendedNpr: money2(recommended),
        lowestNpr: lowest === null ? null : money2(lowest),
        highestNpr:
          range?.highest === undefined || range.highest === null ? null : money2(range.highest),
        quotes: String(range?.quotes ?? 0),
        aboveLowest: lowest === null ? null : percent1(recommended.minus(lowest), lowest),
      };
    }),
    total,
    totals: null,
  };
}

/** 4. Every purchase order with its ordered, received and remaining value, newest issue first. */
async function readPurchaseOrders(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const where = and(
    scoped(scope).where(purchaseOrders),
    fromDay(purchaseOrders.issuedAt, filter.from),
    toDay(purchaseOrders.issuedAt, filter.to),
    inStatus(purchaseOrders.status, filter.status),
    filter.vendorId === undefined ? undefined : eq(purchaseOrders.vendorId, filter.vendorId),
    filter.projectId === undefined ? undefined : eq(purchaseRequests.projectId, filter.projectId),
  );
  const requestJoin = and(
    eq(purchaseRequests.tenantId, purchaseOrders.tenantId),
    eq(purchaseRequests.organizationId, purchaseOrders.organizationId),
    eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
  );
  const total = await counted(
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(purchaseOrders)
      .innerJoin(purchaseRequests, requestJoin)
      .where(where),
  );
  const window = windowOf(page);
  const rows = await tx
    .select({
      id: purchaseOrders.id,
      number: purchaseOrders.number,
      issuedOn: dayOf(purchaseOrders.issuedAt),
      vendor: vendors.legalName,
      status: purchaseOrders.status,
      currency: purchaseOrders.currency,
      fxRate: purchaseOrders.fxRate,
    })
    .from(purchaseOrders)
    .innerJoin(purchaseRequests, requestJoin)
    .innerJoin(
      vendors,
      and(eq(vendors.tenantId, purchaseOrders.tenantId), eq(vendors.id, purchaseOrders.vendorId)),
    )
    .where(where)
    .orderBy(
      sql`${purchaseOrders.issuedAt} desc nulls last`,
      desc(purchaseOrders.number),
      desc(purchaseOrders.id),
    )
    .limit(window.limit)
    .offset(window.offset);
  const values = await remainingOf(tx, scope, rows);
  return {
    rows: rows.map((row): ReportRow => {
      const value = values.get(row.id);
      return {
        number: row.number,
        numberHref: `/procurement/orders/${row.id}`,
        issuedOn: row.issuedOn ?? null,
        vendor: row.vendor,
        status: statusText(row.status),
        currency: row.currency,
        orderedNpr: value?.orderedNpr ?? null,
        receivedNpr: value?.receivedNpr ?? null,
        remainingNpr: value?.remainingNpr ?? null,
      };
    }),
    total,
    totals: null,
  };
}

/** 5. Every goods receipt with its order, vendor and line count, newest first. */
async function readReceipts(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const where = and(
    scoped(scope).where(receipts),
    fromDate(receipts.receivedAt, filter.from),
    toDate(receipts.receivedAt, filter.to),
    inStatus(receipts.status, filter.status),
    filter.vendorId === undefined ? undefined : eq(purchaseOrders.vendorId, filter.vendorId),
    filter.projectId === undefined ? undefined : eq(purchaseRequests.projectId, filter.projectId),
  );
  const orderJoin = and(
    eq(purchaseOrders.tenantId, receipts.tenantId),
    eq(purchaseOrders.organizationId, receipts.organizationId),
    eq(purchaseOrders.id, receipts.purchaseOrderId),
  );
  const requestJoin = and(
    eq(purchaseRequests.tenantId, purchaseOrders.tenantId),
    eq(purchaseRequests.organizationId, purchaseOrders.organizationId),
    eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
  );
  const total = await counted(
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(receipts)
      .innerJoin(purchaseOrders, orderJoin)
      .innerJoin(purchaseRequests, requestJoin)
      .where(where),
  );
  const window = windowOf(page);
  const rows = await tx
    .select({
      id: receipts.id,
      number: receipts.number,
      receivedOn: receipts.receivedAt,
      poId: purchaseOrders.id,
      poNumber: purchaseOrders.number,
      vendor: vendors.legalName,
      status: receipts.status,
    })
    .from(receipts)
    .innerJoin(purchaseOrders, orderJoin)
    .innerJoin(purchaseRequests, requestJoin)
    .innerJoin(
      vendors,
      and(eq(vendors.tenantId, purchaseOrders.tenantId), eq(vendors.id, purchaseOrders.vendorId)),
    )
    .where(where)
    .orderBy(desc(receipts.receivedAt), desc(receipts.number), desc(receipts.id))
    .limit(window.limit)
    .offset(window.offset);
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return { rows: [], total, totals: null };
  const lines = await tx
    .select({
      receiptId: receiptLines.receiptId,
      lines: sql<number>`count(*)::int`,
      quantity: sql<string>`sum(${receiptLines.quantity})`,
    })
    .from(receiptLines)
    .where(scoped(scope).where(receiptLines, inArray(receiptLines.receiptId, ids)))
    .groupBy(receiptLines.receiptId);
  const lineBy = new Map(lines.map((row) => [row.receiptId, row]));
  return {
    rows: rows.map((row): ReportRow => {
      const line = lineBy.get(row.id);
      return {
        number: row.number,
        numberHref: `/procurement/receipts/${row.id}`,
        receivedOn: row.receivedOn,
        po: row.poNumber,
        poHref: `/procurement/orders/${row.poId}`,
        vendor: row.vendor,
        status: statusText(row.status),
        lines: String(line?.lines ?? 0),
        quantity: new Decimal(line?.quantity ?? 0).toString(),
      };
    }),
    total,
    totals: null,
  };
}

/** 6. Every vendor bill with its match result, newest invoice first. */
async function readBills(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const where = and(
    scoped(scope).where(vendorBills),
    eq(vendorBills.kind, 'bill'),
    fromDate(vendorBills.invoiceDate, filter.from),
    toDate(vendorBills.invoiceDate, filter.to),
    inStatus(vendorBills.status, filter.status),
    filter.vendorId === undefined ? undefined : eq(vendorBills.vendorId, filter.vendorId),
    filter.projectId === undefined ? undefined : eq(purchaseRequests.projectId, filter.projectId),
  );
  const orderJoin = and(
    eq(purchaseOrders.tenantId, vendorBills.tenantId),
    eq(purchaseOrders.organizationId, vendorBills.organizationId),
    eq(purchaseOrders.id, vendorBills.purchaseOrderId),
  );
  const requestJoin = and(
    eq(purchaseRequests.tenantId, purchaseOrders.tenantId),
    eq(purchaseRequests.organizationId, purchaseOrders.organizationId),
    eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
  );
  const total = await counted(
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(vendorBills)
      .leftJoin(purchaseOrders, orderJoin)
      .leftJoin(purchaseRequests, requestJoin)
      .where(where),
  );
  const window = windowOf(page);
  const rows = await tx
    .select({
      id: vendorBills.id,
      number: vendorBills.number,
      invoiceNo: vendorBills.vendorInvoiceNo,
      invoiceDate: vendorBills.invoiceDate,
      vendor: vendors.legalName,
      po: purchaseOrders.number,
      match: vendorBills.matchStatus,
      status: vendorBills.status,
      payableTotalNpr: vendorBills.payableTotalNpr,
    })
    .from(vendorBills)
    .leftJoin(purchaseOrders, orderJoin)
    .leftJoin(purchaseRequests, requestJoin)
    .innerJoin(
      vendors,
      and(eq(vendors.tenantId, vendorBills.tenantId), eq(vendors.id, vendorBills.vendorId)),
    )
    .where(where)
    .orderBy(desc(vendorBills.invoiceDate), desc(vendorBills.id))
    .limit(window.limit)
    .offset(window.offset);
  return {
    rows: rows.map((row): ReportRow => ({
      number: row.number ?? 'Draft',
      numberHref: `/payables/bills/${row.id}`,
      invoiceNo: row.invoiceNo,
      invoiceDate: row.invoiceDate,
      vendor: row.vendor,
      po: row.po,
      match: statusText(row.match),
      status: statusText(row.status),
      payableNpr: money2(row.payableTotalNpr),
    })),
    total,
    totals: null,
  };
}

/**
 * 7. Open commitments: the value ordered on an issued order and not yet received. The remaining value only exists
 * after remainingValue() runs, so every matched order is read (no candidate limit), positive remainders are kept,
 * and the count, the totals and the page all come from that kept set. A cap here would drop later positive orders
 * and understate the total; the >10,000 refusal happens in the service on the exact positive count.
 */
async function readOpenCommitments(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const extra = and(
    inArray(purchaseOrders.status, [...OPEN_COMMITMENT_STATUSES]),
    inStatus(purchaseOrders.status, filter.status),
    fromDay(purchaseOrders.issuedAt, filter.from),
    toDay(purchaseOrders.issuedAt, filter.to),
    filter.vendorId === undefined ? undefined : eq(purchaseOrders.vendorId, filter.vendorId),
    filter.projectId === undefined ? undefined : eq(purchaseRequests.projectId, filter.projectId),
  );
  const requestJoin = and(
    eq(purchaseRequests.tenantId, purchaseOrders.tenantId),
    eq(purchaseRequests.organizationId, purchaseOrders.organizationId),
    eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
  );
  const candidates = await tx
    .select({
      id: purchaseOrders.id,
      number: purchaseOrders.number,
      issuedOn: dayOf(purchaseOrders.issuedAt),
      vendor: vendors.legalName,
      status: purchaseOrders.status,
      currency: purchaseOrders.currency,
      fxRate: purchaseOrders.fxRate,
    })
    .from(purchaseOrders)
    .innerJoin(purchaseRequests, requestJoin)
    .innerJoin(
      vendors,
      and(eq(vendors.tenantId, purchaseOrders.tenantId), eq(vendors.id, purchaseOrders.vendorId)),
    )
    .where(scoped(scope).where(purchaseOrders, extra))
    .orderBy(asc(purchaseOrders.issuedAt), asc(purchaseOrders.number), asc(purchaseOrders.id));
  if (candidates.length === 0) {
    return {
      rows: [],
      total: 0,
      totals: { orderedNpr: '0.00', receivedNpr: '0.00', remainingNpr: '0.00' },
    };
  }
  const values = await remainingOf(tx, scope, candidates);
  const rows: ReportRow[] = [];
  let ordered = new Decimal(0);
  let receivedTotal = new Decimal(0);
  let remaining = new Decimal(0);
  for (const candidate of candidates) {
    const value = values.get(candidate.id);
    if (value === undefined || !new Decimal(value.remainingNpr).gt(0)) continue;
    ordered = ordered.plus(value.orderedNpr);
    receivedTotal = receivedTotal.plus(value.receivedNpr);
    remaining = remaining.plus(value.remainingNpr);
    rows.push({
      number: candidate.number,
      numberHref: `/procurement/orders/${candidate.id}`,
      vendor: candidate.vendor,
      issuedOn: candidate.issuedOn ?? null,
      status: statusText(candidate.status),
      orderedNpr: value.orderedNpr,
      receivedNpr: value.receivedNpr,
      remainingNpr: value.remainingNpr,
    });
  }
  return {
    rows: page === null ? rows : rows.slice(page.offset, page.offset + page.limit),
    total: rows.length,
    totals: {
      orderedNpr: money2(ordered),
      receivedNpr: money2(receivedTotal),
      remainingNpr: money2(remaining),
    },
  };
}

/** 8. One row per vendor with orders in the period: counts, on-time share and price against the estimate. */
async function readVendorPerformance(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const where = and(
    scoped(scope).where(purchaseOrders),
    fromDay(purchaseOrders.issuedAt, filter.from),
    toDay(purchaseOrders.issuedAt, filter.to),
    notInArray(purchaseOrders.status, ['draft', 'cancelled']),
    filter.vendorId === undefined ? undefined : eq(purchaseOrders.vendorId, filter.vendorId),
  );
  const total = await counted(
    tx
      .select({ n: sql<number>`count(distinct ${purchaseOrders.vendorId})::int` })
      .from(purchaseOrders)
      .where(where),
  );
  const window = windowOf(page);
  const rows = await tx
    .selectDistinct({ id: vendors.id, legalName: vendors.legalName })
    .from(purchaseOrders)
    .innerJoin(
      vendors,
      and(eq(vendors.tenantId, purchaseOrders.tenantId), eq(vendors.id, purchaseOrders.vendorId)),
    )
    .where(where)
    .orderBy(asc(vendors.legalName), asc(vendors.id))
    .limit(window.limit)
    .offset(window.offset);
  const latestConfirmed = sql`(select max(r.received_at) from ${receipts} r where r.tenant_id = ${purchaseOrders.tenantId} and r.organization_id = ${purchaseOrders.organizationId} and r.purchase_order_id = ${purchaseOrders.id} and r.status = 'confirmed' and r.reverses_receipt_id is null)`;
  const counts = await tx
    .select({
      vendorId: purchaseOrders.vendorId,
      orders: sql<number>`count(*)::int`,
      measured: sql<number>`count(*) filter (where ${purchaseOrders.status} in ('fully_received', 'closed'))::int`,
      onTime: sql<number>`count(*) filter (where ${purchaseOrders.status} in ('fully_received', 'closed') and ${latestConfirmed} <= ${purchaseRequests.requiredBy})::int`,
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
    .where(where)
    .groupBy(purchaseOrders.vendorId);
  const requestRate = sql`coalesce(${purchaseRequests.fxRate}, case when ${purchaseRequests.currency} = 'NPR' then 1 end)`;
  const prices = await tx
    .select({
      vendorId: purchaseOrders.vendorId,
      estimate: sql<string>`sum(${purchaseOrderLines.orderedQuantity} * ${purchaseRequestLines.estimatedUnitPrice} * ${requestRate})`,
      ordered: sql<string>`sum(${purchaseOrderLines.orderedQuantity} * ${purchaseOrderLines.unitPrice} * ${purchaseOrders.fxRate})`,
    })
    .from(purchaseOrderLines)
    .innerJoin(
      purchaseOrders,
      and(
        eq(purchaseOrders.tenantId, purchaseOrderLines.tenantId),
        eq(purchaseOrders.organizationId, purchaseOrderLines.organizationId),
        eq(purchaseOrders.id, purchaseOrderLines.purchaseOrderId),
      ),
    )
    .innerJoin(
      purchaseRequests,
      and(
        eq(purchaseRequests.tenantId, purchaseOrders.tenantId),
        eq(purchaseRequests.organizationId, purchaseOrders.organizationId),
        eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
      ),
    )
    .innerJoin(
      purchaseRequestLines,
      and(
        eq(purchaseRequestLines.tenantId, purchaseOrderLines.tenantId),
        eq(purchaseRequestLines.organizationId, purchaseOrderLines.organizationId),
        eq(purchaseRequestLines.id, purchaseOrderLines.prLineId),
      ),
    )
    .where(and(where, isNotNull(purchaseOrderLines.prLineId), sql`${requestRate} is not null`))
    .groupBy(purchaseOrders.vendorId);
  const countBy = new Map(counts.map((row) => [row.vendorId, row]));
  const priceBy = new Map(prices.map((row) => [row.vendorId, row]));
  return {
    rows: rows.map((row): ReportRow => {
      const count = countBy.get(row.id);
      const orderCount = count?.orders ?? 0;
      const measured = count?.measured ?? 0;
      const onTime = count?.onTime ?? 0;
      const price = priceBy.get(row.id);
      const estimate = price?.estimate ?? '0';
      const ordered = price?.ordered ?? '0';
      return {
        vendor: row.legalName,
        orders: String(orderCount),
        measured: String(measured),
        onTime: String(onTime),
        onTimePercent: percent1(onTime, measured),
        estimateNpr: money2(estimate),
        orderedNpr: money2(ordered),
        priceDifference: percent1(new Decimal(ordered).minus(estimate), estimate),
      };
    }),
    total,
    totals: null,
  };
}

interface DatedRow {
  /** The Kathmandu day, `null` only for an order with no issue stamp. */
  date: string | null;
  /** The number shown in the row: a request's number, or `Draft` when it has none yet. */
  number: string;
  /** Internal only: the row's own id, used to order and never returned. */
  id: string;
  /** Internal only: `Purchase request` or `Purchase order`, the fixed tie-break. */
  kind: string;
  row: ReportRow;
}

/**
 * The one order shared by both SQL prefixes and the merge, so a page is the true slice of the whole list:
 * Kathmandu day desc (a null issue stamp last, matching `nulls last`), then the displayed number desc by code
 * unit (`collate "C"` in SQL), then the internal id desc. `kind` only breaks a tie the ids cannot.
 */
function projectOrder(day: SQL<string>, number: AnyPgColumn, id: AnyPgColumn): SQL[] {
  return [
    sql`${day} desc nulls last`,
    sql`coalesce(${number}, 'Draft') collate "C" desc`,
    sql`${id} desc`,
  ];
}

function compareDatedRows(a: DatedRow, b: DatedRow): number {
  if (a.date !== b.date) {
    if (a.date === null) return 1;
    if (b.date === null) return -1;
    return a.date > b.date ? -1 : 1;
  }
  if (a.number !== b.number) return a.number > b.number ? -1 : 1;
  if (a.id !== b.id) return a.id > b.id ? -1 : 1;
  if (a.kind === b.kind) return 0;
  return a.kind > b.kind ? -1 : 1;
}

/** 9. Purchase requests and orders linked to a project, merged newest first. */
async function readProjectPurchases(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const limit = page === null ? PROCUREMENT_EXPORT_MAX_ROWS + 1 : page.offset + page.limit;
  const projectFilter =
    filter.projectId === undefined ? undefined : eq(purchaseRequests.projectId, filter.projectId);
  const requestWhere = and(
    scoped(scope).where(purchaseRequests),
    isNotNull(purchaseRequests.projectId),
    fromDay(purchaseRequests.createdAt, filter.from),
    toDay(purchaseRequests.createdAt, filter.to),
    projectFilter,
  );
  const orderWhere = and(
    scoped(scope).where(purchaseOrders),
    isNotNull(purchaseRequests.projectId),
    ne(purchaseOrders.status, 'draft'),
    fromDay(purchaseOrders.issuedAt, filter.from),
    toDay(purchaseOrders.issuedAt, filter.to),
    projectFilter,
  );
  const requestJoin = and(
    eq(purchaseRequests.tenantId, purchaseOrders.tenantId),
    eq(purchaseRequests.organizationId, purchaseOrders.organizationId),
    eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
  );
  const requestProjectJoin = and(
    eq(projects.tenantId, purchaseRequests.tenantId),
    eq(projects.organizationId, purchaseRequests.organizationId),
    eq(projects.id, purchaseRequests.projectId),
  );
  const requestTotal = await counted(
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(purchaseRequests)
      .where(requestWhere),
  );
  const orderTotal = await counted(
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(purchaseOrders)
      .innerJoin(purchaseRequests, requestJoin)
      .where(orderWhere),
  );
  const requests = await tx
    .select({
      id: purchaseRequests.id,
      number: purchaseRequests.number,
      date: dayOf(purchaseRequests.createdAt),
      status: purchaseRequests.status,
      amountNpr: purchaseRequests.estimatedTotalNpr,
      project: projects.name,
    })
    .from(purchaseRequests)
    .innerJoin(projects, requestProjectJoin)
    .where(requestWhere)
    .orderBy(
      ...projectOrder(
        dayOf(purchaseRequests.createdAt),
        purchaseRequests.number,
        purchaseRequests.id,
      ),
    )
    .limit(limit);
  const orders = await tx
    .select({
      id: purchaseOrders.id,
      number: purchaseOrders.number,
      date: dayOf(purchaseOrders.issuedAt),
      status: purchaseOrders.status,
      amountNpr: purchaseOrders.approvedTotalNpr,
      project: projects.name,
    })
    .from(purchaseOrders)
    .innerJoin(purchaseRequests, requestJoin)
    .innerJoin(projects, requestProjectJoin)
    .where(orderWhere)
    .orderBy(
      ...projectOrder(dayOf(purchaseOrders.issuedAt), purchaseOrders.number, purchaseOrders.id),
    )
    .limit(limit);
  const merged: DatedRow[] = [
    ...requests.map((row): DatedRow => {
      const number = row.number ?? 'Draft';
      return {
        date: row.date,
        number,
        id: row.id,
        kind: 'Purchase request',
        row: {
          project: row.project,
          kind: 'Purchase request',
          number,
          numberHref: `/procurement/requests/${row.id}`,
          date: row.date,
          status: statusText(row.status),
          amountNpr: row.amountNpr === null ? null : money2(row.amountNpr),
        },
      };
    }),
    ...orders.map((row): DatedRow => ({
      date: row.date,
      number: row.number,
      id: row.id,
      kind: 'Purchase order',
      row: {
        project: row.project,
        kind: 'Purchase order',
        number: row.number,
        numberHref: `/procurement/orders/${row.id}`,
        date: row.date,
        status: statusText(row.status),
        amountNpr: money2(row.amountNpr),
      },
    })),
  ];
  merged.sort(compareDatedRows);
  const window = windowOf(page);
  return {
    rows: merged.slice(window.offset, window.offset + window.limit).map((entry) => entry.row),
    total: requestTotal + orderTotal,
    totals: null,
  };
}

/** One report: rows of the page (every row up to the cap when `page` is null), the count of all matches, the totals. */
export function readProcurementReport(
  tx: DbTransaction,
  scope: TxScope,
  name: ProcurementReportName,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  switch (name) {
    case 'purchase-requests':
      return readPurchaseRequests(tx, scope, filter, page);
    case 'rfqs':
      return readRfqs(tx, scope, filter, page);
    case 'comparisons':
      return readComparisons(tx, scope, filter, page);
    case 'purchase-orders':
      return readPurchaseOrders(tx, scope, filter, page);
    case 'receipts':
      return readReceipts(tx, scope, filter, page);
    case 'bills':
      return readBills(tx, scope, filter, page);
    case 'open-commitments':
      return readOpenCommitments(tx, scope, filter, page);
    case 'vendor-performance':
      return readVendorPerformance(tx, scope, filter, page);
    case 'project-purchases':
      return readProjectPurchases(tx, scope, filter, page);
  }
}

/** The Buying desk counts, each within the principal's own purchase request scope. */
export async function readBuyingDesk(
  tx: DbTransaction,
  scope: TxScope,
  principal: Principal,
  now: Date,
): Promise<BuyingDeskView> {
  const requestScope = purchaseRequestScopeWhere(principal, 'procurement.pr.read');
  const closingBy = new Date(now.getTime() + RFQ_CLOSING_DAYS * 86_400_000);
  const requestJoin = and(
    eq(purchaseRequests.tenantId, rfqs.tenantId),
    eq(purchaseRequests.organizationId, rfqs.organizationId),
    eq(purchaseRequests.id, rfqs.purchaseRequestId),
  );
  const orderJoin = and(
    eq(purchaseOrders.tenantId, purchaseRequests.tenantId),
    eq(purchaseOrders.organizationId, purchaseRequests.organizationId),
    eq(purchaseOrders.purchaseRequestId, purchaseRequests.id),
  );
  const [prsAwaitingSourcing, rfqsClosingSoon, posAwaitingReceipt, emergencyReviewsDue] =
    await Promise.all([
      tx.$count(
        purchaseRequests,
        and(
          scoped(scope).where(purchaseRequests),
          requestScope,
          eq(purchaseRequests.status, 'dept_approved'),
        ),
      ),
      counted(
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(rfqs)
          .innerJoin(purchaseRequests, requestJoin)
          .where(
            and(
              scoped(scope).where(rfqs),
              requestScope,
              eq(rfqs.status, 'open'),
              sql`${rfqs.deadline} >= ${now}`,
              sql`${rfqs.deadline} < ${closingBy}`,
            ),
          ),
      ),
      counted(
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(purchaseOrders)
          .innerJoin(purchaseRequests, orderJoin)
          .where(
            and(
              scoped(scope).where(purchaseOrders),
              requestScope,
              inArray(purchaseOrders.status, ['issued', 'partially_received']),
            ),
          ),
      ),
      counted(
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(approvalRequests)
          .innerJoin(
            purchaseOrders,
            and(
              eq(purchaseOrders.tenantId, approvalRequests.tenantId),
              eq(purchaseOrders.organizationId, approvalRequests.organizationId),
              eq(purchaseOrders.id, approvalRequests.documentId),
            ),
          )
          .innerJoin(purchaseRequests, orderJoin)
          .where(
            and(
              scoped(scope).where(approvalRequests),
              requestScope,
              eq(approvalRequests.documentType, EMERGENCY_REVIEW_DOCUMENT_TYPE),
              eq(approvalRequests.status, 'pending'),
            ),
          ),
      ),
    ]);
  return {
    prsAwaitingSourcing: Number(prsAwaitingSourcing),
    rfqsClosingSoon,
    posAwaitingReceipt,
    emergencyReviewsDue,
  };
}
