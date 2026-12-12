// PayablesAgingService: the read side of payables (P7 unit F12): the aging as of a day, the due list of approved
// bills with a balance left, and one vendor statement per currency. Every figure is computed on read from
// `open_items` and `open_item_allocations`; nothing is stored. "Today" is the Kathmandu calendar day of the clock.
// Reads only: the acting entity scopes every query, so another entity's rows never appear.
import {
  type PayablesAgingDto,
  type PayablesAgingQuery,
  type PayablesDueQuery,
  type PayablesDueRowDto,
  type VendorStatementDto,
  type VendorStatementQuery,
} from '@bos/contracts';
import {
  openItemAllocations,
  openItems,
  paymentRequests,
  payouts,
  purchaseOrders,
  purchaseRequests,
  scoped,
  vendorBills,
  vendors,
} from '@bos/db';
import { Inject, Injectable, Optional, BadRequestException } from '@nestjs/common';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import { kathmanduDay } from '../receivables/receivables.rules';
import { PayablesAgingCaller } from './aging.caller';
import {
  payablesAgingReport,
  type AsOfFilter,
  type AsOfItem,
} from './aging.rules';

/** Injection token for a test clock; production falls back to the system time. */
export const PAYABLES_AGING_CLOCK = Symbol('PAYABLES_AGING_CLOCK');

@Injectable()
export class PayablesAgingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: PayablesAgingCaller,
    @Optional()
    @Inject(PAYABLES_AGING_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The aging per vendor and currency as of `asOf` (today by default); `export` also writes its audit row. */
  async aging(query: PayablesAgingQuery): Promise<PayablesAgingDto> {
    const { scope, actor } = this.caller.current();
    const today = this.today();
    const asOf = query.asOf ?? today;
    // ISO dates compare as strings, and today is the Kathmandu day (the report never looks ahead).
    if (asOf > today)
      throw new BadRequestException({
        code: 'bad_request',
        message: 'The aging date cannot be after today',
      });
    const filter = (direction: AsOfFilter['direction']): AsOfFilter => ({
      direction,
      ...(query.vendorId === undefined ? {} : { vendorId: query.vendorId }),
      ...(query.currency === undefined ? {} : { currency: query.currency }),
      ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
    });
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const credits = (
          await this.openItemsAsOf(tx, scope, filter('credit'), asOf)
        ).filter((item) => item.sourceType === 'vendor_bill');
        const debits = await this.openItemsAsOf(tx, scope, filter('debit'), asOf);
        const report = payablesAgingReport(credits, debits, asOf);
        if (query.export === '1')
          await this.audit.record(tx, {
            action: 'payables.aging.exported',
            entityType: 'open_items',
            entityId: scope.organizationId,
            meta: {
              asOf,
              vendorId: query.vendorId ?? null,
              currency: query.currency ?? null,
              projectId: query.projectId ?? null,
              rows: report.rows.length,
            },
          });
        return report;
      },
      query.export === '1' ? {} : READ_ONLY,
    );
  }

  due(_query: PayablesDueQuery): Promise<{ rows: PayablesDueRowDto[]; total: number }> {
    throw new Error('not implemented');
  }

  vendorStatement(_vendorId: string, _query: VendorStatementQuery): Promise<VendorStatementDto[]> {
    throw new Error('not implemented');
  }

  private today(): string {
    return kathmanduDay(this.clock());
  }

  /**
   * The payable items of the caller's entity that have an open amount on `asOf`, of one direction. Open means the
   * item's amount less every allocation keyed in before the end of that Kathmandu day: the view has no date, so the
   * two allocation sums are computed here with the cutoff filter (`0019_open_items.sql:204-215`).
   */
  private async openItemsAsOf(
    tx: DbTransaction,
    scope: TxScope,
    filter: AsOfFilter,
    asOf: string,
  ): Promise<AsOfItem[]> {
    // The first instant of the Kathmandu day after `asOf`, not UTC midnight.
    const cutoff = sql`((${asOf}::date + 1)::timestamp AT TIME ZONE 'Asia/Kathmandu')`;
    const allocated = () =>
      sql<string>`sum(${openItemAllocations.amount})`.as('allocated');
    const d = tx
      .select({
        tenantId: openItemAllocations.tenantId,
        organizationId: openItemAllocations.organizationId,
        itemId: openItemAllocations.debitItemId,
        allocated: allocated(),
      })
      .from(openItemAllocations)
      .where(sql`${openItemAllocations.createdAt} < ${cutoff}`)
      .groupBy(
        openItemAllocations.tenantId,
        openItemAllocations.organizationId,
        openItemAllocations.debitItemId,
      )
      .as('d');
    const c = tx
      .select({
        tenantId: openItemAllocations.tenantId,
        organizationId: openItemAllocations.organizationId,
        itemId: openItemAllocations.creditItemId,
        allocated: allocated(),
      })
      .from(openItemAllocations)
      .where(sql`${openItemAllocations.createdAt} < ${cutoff}`)
      .groupBy(
        openItemAllocations.tenantId,
        openItemAllocations.organizationId,
        openItemAllocations.creditItemId,
      )
      .as('c');
    // The subquery columns are named with their alias: a bare "allocated" would read as ambiguous.
    const open = sql<string>`(${openItems.amount} - coalesce(${sql.raw('"d"."allocated"')}, 0) - coalesce(${sql.raw('"c"."allocated"')}, 0))::numeric(18, 2)`;
    const query = tx
      .select({
        openItemId: openItems.id,
        vendorId: openItems.vendorPartyId,
        vendorName: vendors.legalName,
        sourceType: openItems.sourceType,
        currency: openItems.currency,
        amount: openItems.amount,
        amountNpr: openItems.amountNpr,
        open: sql<string>`${open}::text`,
        documentDate: openItems.documentDate,
        dueDate: sql<string>`coalesce(${openItems.dueDate}, ${openItems.documentDate})`,
      })
      .from(openItems)
      .innerJoin(
        vendors,
        and(eq(vendors.tenantId, openItems.tenantId), eq(vendors.id, openItems.vendorPartyId)),
      )
      .leftJoin(
        d,
        and(eq(d.tenantId, openItems.tenantId), eq(d.organizationId, openItems.organizationId), eq(d.itemId, openItems.id)),
      )
      .leftJoin(
        c,
        and(eq(c.tenantId, openItems.tenantId), eq(c.organizationId, openItems.organizationId), eq(c.itemId, openItems.id)),
      )
      .$dynamic();
    // The project of a bill is its purchase order's request's project; an advance goes through its request's order.
    if (filter.projectId !== undefined) {
      const sameEntity = (table: typeof vendorBills | typeof payouts | typeof paymentRequests | typeof purchaseOrders | typeof purchaseRequests) =>
        and(
          eq(table.tenantId, openItems.tenantId),
          eq(table.organizationId, openItems.organizationId),
        );
      query
        .leftJoin(
          vendorBills,
          and(
            sameEntity(vendorBills),
            eq(vendorBills.id, openItems.sourceId),
            eq(openItems.sourceType, 'vendor_bill'),
          ),
        )
        .leftJoin(
          payouts,
          and(
            sameEntity(payouts),
            eq(payouts.id, openItems.sourceId),
            eq(openItems.sourceType, 'vendor_payment'),
          ),
        )
        .leftJoin(paymentRequests, and(sameEntity(paymentRequests), eq(paymentRequests.id, payouts.paymentRequestId)))
        .leftJoin(
          purchaseOrders,
          and(
            sameEntity(purchaseOrders),
            eq(purchaseOrders.id, sql`coalesce(${vendorBills.purchaseOrderId}, ${paymentRequests.purchaseOrderId})`),
          ),
        )
        .leftJoin(
          purchaseRequests,
          and(sameEntity(purchaseRequests), eq(purchaseRequests.id, purchaseOrders.purchaseRequestId)),
        );
    }
    const rows = await query
      .where(
        scoped(scope).where(
          openItems,
          and(
            eq(openItems.side, 'payable'),
            eq(openItems.direction, filter.direction),
            lte(openItems.documentDate, asOf),
            filter.vendorId === undefined ? undefined : eq(openItems.vendorPartyId, filter.vendorId),
            filter.currency === undefined ? undefined : eq(openItems.currency, filter.currency),
            filter.projectId === undefined ? undefined : eq(purchaseRequests.projectId, filter.projectId),
            sql`${open} > 0`,
          ),
        ),
      )
      .orderBy(
        asc(vendors.legalName),
        asc(openItems.vendorPartyId),
        asc(openItems.currency),
        asc(openItems.documentDate),
        asc(openItems.id),
      );
    return rows.map((row) => ({
      openItemId: row.openItemId,
      vendorId: row.vendorId ?? '',
      vendorName: row.vendorName,
      sourceType: row.sourceType as AsOfItem['sourceType'],
      currency: row.currency,
      amount: row.amount,
      amountNpr: row.amountNpr,
      open: row.open,
      documentDate: row.documentDate,
      dueDate: row.dueDate,
    }));
  }
}
