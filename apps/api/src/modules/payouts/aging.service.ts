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
  paymentRequestLines,
  paymentRequests,
  payoutLines,
  payouts,
  purchaseOrders,
  purchaseRequests,
  scoped,
  vendorAccounts,
  vendorBankAccounts,
  vendorBills,
  vendors,
} from '@bos/db';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { scopeWhereFor } from '../../platform/authz/authz.service';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import {
  CLAIMING_REQUEST_STATUSES,
  PAYABLE_BILL_STATUSES,
} from '../payables/payment-requests/payment-request.rules';
import { kathmanduDay } from '../receivables/receivables.rules';
import { PayablesAgingCaller } from './aging.caller';
import {
  dueRow,
  payablesAgingReport,
  vendorStatements,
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

  /** The aging per vendor and currency as of `asOf` (today by default). A GET: one read-only transaction. */
  async aging(query: PayablesAgingQuery): Promise<PayablesAgingDto> {
    const { scope, actor } = this.caller.current();
    const asOf = this.resolveAsOf(query);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.readAging(tx, scope, query, asOf),
      READ_ONLY,
    );
  }

  /**
   * The same report for a CSV, with its `payables.aging.exported` audit row in the same write transaction. A GET never
   * writes, so the CSV route is a POST (the F20 and GL export precedent).
   */
  async exportAging(query: PayablesAgingQuery): Promise<PayablesAgingDto> {
    const { scope, actor } = this.caller.current();
    const asOf = this.resolveAsOf(query);
    return withTx(this.db, scope, actor, async (tx) => {
      const report = await this.readAging(tx, scope, query, asOf);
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
    });
  }

  /** `asOf`, defaulting to the Kathmandu today; a later day is refused (the report never looks ahead). */
  private resolveAsOf(query: PayablesAgingQuery): string {
    const today = this.today();
    const asOf = query.asOf ?? today;
    // ISO dates compare as strings.
    if (asOf > today)
      throw new BadRequestException({
        code: 'bad_request',
        message: 'The aging date cannot be after today',
      });
    return asOf;
  }

  private async readAging(
    tx: DbTransaction,
    scope: TxScope,
    query: PayablesAgingQuery,
    asOf: string,
  ): Promise<PayablesAgingDto> {
    const filter = (direction: AsOfFilter['direction']): AsOfFilter => ({
      direction,
      ...(query.vendorId === undefined ? {} : { vendorId: query.vendorId }),
      ...(query.currency === undefined ? {} : { currency: query.currency }),
      ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
    });
    const credits = (await this.openItemsAsOf(tx, scope, filter('credit'), asOf)).filter(
      (item) => item.sourceType === 'vendor_bill',
    );
    const debits = await this.openItemsAsOf(tx, scope, filter('debit'), asOf);
    return payablesAgingReport(credits, debits, asOf);
  }

  /**
   * One page of approved bills with an open balance, due in the filters' range, with what live requests already claim
   * of each and whether its vendor can be paid at all. `ap.read` reads every bill of the entity; a caller who may
   * only request payments reads the bills its `payables.bill.read` scope reaches, as the request entry does.
   */
  async due(query: PayablesDueQuery): Promise<{ rows: PayablesDueRowDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    const wide = can(principal, 'ap.read').allowed;
    if (!wide && !can(principal, 'payables.payment.request').allowed)
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Your roles do not include payables',
        reason: 'no_permission',
      });
    if (query.dueFrom !== undefined && query.dueTo !== undefined && query.dueFrom > query.dueTo)
      throw new BadRequestException({
        code: 'bad_request',
        message: 'The end date must be on or after the start date',
      });
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const activeBank = and(
          eq(vendorBankAccounts.tenantId, vendorBills.tenantId),
          eq(vendorBankAccounts.vendorId, vendorBills.vendorId),
          eq(vendorBankAccounts.status, 'active'),
        );
        const billJoin = and(
          eq(vendorBills.tenantId, openItems.tenantId),
          eq(vendorBills.organizationId, openItems.organizationId),
          eq(vendorBills.id, openItems.sourceId),
          eq(vendorBills.vendorId, openItems.vendorPartyId),
          eq(vendorBills.currency, openItems.currency),
        );
        const vendorJoin = and(
          eq(vendors.tenantId, vendorBills.tenantId),
          eq(vendors.id, vendorBills.vendorId),
        );
        const orderJoin = and(
          eq(purchaseOrders.tenantId, openItems.tenantId),
          eq(purchaseOrders.organizationId, openItems.organizationId),
          eq(purchaseOrders.id, vendorBills.purchaseOrderId),
        );
        const requestJoin = and(
          eq(purchaseRequests.tenantId, openItems.tenantId),
          eq(purchaseRequests.organizationId, openItems.organizationId),
          eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
        );
        // Every allocation, no date cutoff: the due list reads the balance as it stands now.
        const allocated = () => sql<string>`sum(${openItemAllocations.amount})`.as('allocated');
        const sums = (
          itemColumn:
            typeof openItemAllocations.debitItemId | typeof openItemAllocations.creditItemId,
        ) =>
          tx
            .select({
              tenantId: openItemAllocations.tenantId,
              organizationId: openItemAllocations.organizationId,
              itemId: itemColumn,
              allocated: allocated(),
            })
            .from(openItemAllocations)
            .where(
              and(
                eq(openItemAllocations.tenantId, scope.tenantId),
                eq(openItemAllocations.organizationId, scope.organizationId),
              ),
            )
            .groupBy(openItemAllocations.tenantId, openItemAllocations.organizationId, itemColumn)
            .as(itemColumn === openItemAllocations.debitItemId ? 'd' : 'c');
        const d = sums(openItemAllocations.debitItemId);
        const c = sums(openItemAllocations.creditItemId);
        const open = sql<string>`(${openItems.amount} - coalesce(${sql.raw('"d"."allocated"')}, 0) - coalesce(${sql.raw('"c"."allocated"')}, 0))::numeric(18, 2)`;
        const dueDate = sql<string>`coalesce(${openItems.dueDate}, ${openItems.documentDate})`;
        const where = scoped(scope).where(
          openItems,
          and(
            eq(openItems.side, 'payable'),
            eq(openItems.direction, 'credit'),
            eq(openItems.sourceType, 'vendor_bill'),
            eq(vendorBills.kind, 'bill'),
            inArray(vendorBills.status, [...PAYABLE_BILL_STATUSES]),
            wide ? undefined : scopeWhereFor(principal, vendorBills, 'payables.bill.read'),
            query.currency === undefined ? undefined : eq(openItems.currency, query.currency),
            query.vendorId === undefined ? undefined : eq(openItems.vendorPartyId, query.vendorId),
            query.projectId === undefined
              ? undefined
              : eq(purchaseRequests.projectId, query.projectId),
            query.dueFrom === undefined ? undefined : gte(dueDate, query.dueFrom),
            query.dueTo === undefined ? undefined : lte(dueDate, query.dueTo),
            sql`${open} > 0`,
          ),
        );
        const [counted] = await tx
          .select({ total: sql<string>`count(*)` })
          .from(openItems)
          .innerJoin(vendorBills, billJoin)
          .leftJoin(vendorBankAccounts, activeBank)
          .leftJoin(purchaseOrders, orderJoin)
          .leftJoin(purchaseRequests, requestJoin)
          .leftJoin(
            d,
            and(
              eq(d.tenantId, openItems.tenantId),
              eq(d.organizationId, openItems.organizationId),
              eq(d.itemId, openItems.id),
            ),
          )
          .leftJoin(
            c,
            and(
              eq(c.tenantId, openItems.tenantId),
              eq(c.organizationId, openItems.organizationId),
              eq(c.itemId, openItems.id),
            ),
          )
          .where(where);
        const total = Number(counted?.total ?? '0');
        if (total === 0) return { rows: [], total };
        const page = await tx
          .select({
            openItemId: openItems.id,
            billId: vendorBills.id,
            billNumber: sql<string>`coalesce(${vendorBills.number}, ${vendorBills.vendorInvoiceNo})`,
            vendorId: vendors.id,
            vendorName: vendors.legalName,
            dueDate,
            currency: openItems.currency,
            open: sql<string>`${open}::text`,
            projectId: purchaseRequests.projectId,
            onHold: sql<boolean>`${vendorBankAccounts.id} is null`,
          })
          .from(openItems)
          .innerJoin(vendorBills, billJoin)
          .innerJoin(vendors, vendorJoin)
          .leftJoin(vendorBankAccounts, activeBank)
          .leftJoin(purchaseOrders, orderJoin)
          .leftJoin(purchaseRequests, requestJoin)
          .leftJoin(
            d,
            and(
              eq(d.tenantId, openItems.tenantId),
              eq(d.organizationId, openItems.organizationId),
              eq(d.itemId, openItems.id),
            ),
          )
          .leftJoin(
            c,
            and(
              eq(c.tenantId, openItems.tenantId),
              eq(c.organizationId, openItems.organizationId),
              eq(c.itemId, openItems.id),
            ),
          )
          .where(where)
          .orderBy(asc(dueDate), asc(vendors.legalName), asc(openItems.id))
          .limit(query.limit)
          .offset(query.offset);
        const claimed = await this.requestedAmounts(
          tx,
          scope,
          page.map((row) => row.openItemId),
        );
        return {
          rows: page.map((row) =>
            dueRow(
              {
                openItemId: row.openItemId,
                billId: row.billId,
                billNumber: row.billNumber,
                vendorId: row.vendorId,
                vendorName: row.vendorName,
                dueDate: row.dueDate,
                currency: row.currency,
                open: row.open,
                projectId: row.projectId,
                onHold: row.onHold,
              },
              claimed.get(row.openItemId) ?? '0',
            ),
          ),
          total,
        };
      },
      READ_ONLY,
    );
  }

  /**
   * What the pending, approved and part-paid requests of this entity still ask of each item: each line's amount less
   * what confirmed payouts paid on it (the F11 claim formula, with no request left out).
   */
  private async requestedAmounts(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const paid = tx
      .select({
        paymentRequestLineId: payoutLines.paymentRequestLineId,
        amount: sql<string>`sum(${payoutLines.amount})`.as('paid_amount'),
      })
      .from(payoutLines)
      .innerJoin(
        payouts,
        and(
          eq(payouts.tenantId, payoutLines.tenantId),
          eq(payouts.organizationId, payoutLines.organizationId),
          eq(payouts.id, payoutLines.payoutId),
        ),
      )
      .where(scoped(scope).where(payouts, eq(payouts.status, 'confirmed')))
      .groupBy(payoutLines.paymentRequestLineId)
      .as('paid');
    const rows = await tx
      .select({
        openItemId: paymentRequestLines.openItemId,
        claimed: sql<string>`sum(${paymentRequestLines.amount} - coalesce(${paid.amount}, 0))::text`,
      })
      .from(paymentRequestLines)
      .innerJoin(
        paymentRequests,
        and(
          eq(paymentRequests.tenantId, paymentRequestLines.tenantId),
          eq(paymentRequests.organizationId, paymentRequestLines.organizationId),
          eq(paymentRequests.id, paymentRequestLines.paymentRequestId),
        ),
      )
      .leftJoin(paid, eq(paid.paymentRequestLineId, paymentRequestLines.id))
      .where(
        scoped(scope).where(
          paymentRequestLines,
          and(
            inArray(paymentRequestLines.openItemId, [...ids]),
            inArray(paymentRequests.status, [...CLAIMING_REQUEST_STATUSES]),
          ),
        ),
      )
      .groupBy(paymentRequestLines.openItemId);
    return new Map(rows.map((row) => [row.openItemId, row.claimed]));
  }

  /**
   * One statement per currency for a vendor of the acting entity: its bills, debit notes, payments and advances with
   * a running balance, the opening balance before `from`, the closing balance and its open advances. 404 when the
   * vendor has no account in this entity. A GET: one read-only transaction.
   */
  async vendorStatement(
    vendorId: string,
    query: VendorStatementQuery,
  ): Promise<VendorStatementDto[]> {
    const { scope, actor } = this.caller.current();
    this.assertStatementPeriod(query);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.readStatement(tx, scope, vendorId, query),
      READ_ONLY,
    );
  }

  /**
   * The statement for a CSV, with its `payables.vendor_statement.exported` audit row in the same write transaction.
   * A GET never writes, so the CSV route is a POST (the F20 and GL export precedent).
   */
  async exportVendorStatement(
    vendorId: string,
    query: VendorStatementQuery,
  ): Promise<VendorStatementDto[]> {
    const { scope, actor } = this.caller.current();
    this.assertStatementPeriod(query);
    return withTx(this.db, scope, actor, async (tx) => {
      const statements = await this.readStatement(tx, scope, vendorId, query);
      await this.audit.record(tx, {
        action: 'payables.vendor_statement.exported',
        entityType: 'open_items',
        entityId: vendorId,
        meta: {
          from: query.from,
          to: query.to,
          currencies: statements.map((statement) => statement.currency),
        },
      });
      return statements;
    });
  }

  private assertStatementPeriod(query: VendorStatementQuery): void {
    if (query.from > query.to)
      throw new BadRequestException({
        code: 'bad_request',
        message: 'The end date must be on or after the start date',
      });
  }

  private async readStatement(
    tx: DbTransaction,
    scope: TxScope,
    vendorId: string,
    query: VendorStatementQuery,
  ): Promise<VendorStatementDto[]> {
    const [vendor] = await tx
      .select({ id: vendors.id, name: vendors.legalName })
      .from(vendors)
      .innerJoin(
        vendorAccounts,
        and(
          eq(vendorAccounts.tenantId, vendors.tenantId),
          eq(vendorAccounts.organizationId, scope.organizationId),
          eq(vendorAccounts.vendorId, vendors.id),
        ),
      )
      .where(and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, vendorId)))
      .limit(1);
    if (vendor === undefined)
      throw new NotFoundException({ code: 'not_found', message: 'Vendor not found' });
    // A debit note uses its bill's id as source_id too, so both kinds join the bill.
    const rows = await tx
      .select({
        openItemId: openItems.id,
        sourceType: openItems.sourceType,
        direction: openItems.direction,
        currency: openItems.currency,
        amount: openItems.amount,
        documentDate: openItems.documentDate,
        billNumber: sql<
          string | null
        >`coalesce(${vendorBills.number}, ${vendorBills.vendorInvoiceNo})`,
        payoutNumber: payouts.number,
        paymentType: paymentRequests.paymentType,
      })
      .from(openItems)
      .leftJoin(
        vendorBills,
        and(
          eq(vendorBills.tenantId, openItems.tenantId),
          eq(vendorBills.organizationId, openItems.organizationId),
          eq(vendorBills.id, openItems.sourceId),
          inArray(openItems.sourceType, ['vendor_bill', 'vendor_debit_note']),
        ),
      )
      .leftJoin(
        payouts,
        and(
          eq(payouts.tenantId, openItems.tenantId),
          eq(payouts.organizationId, openItems.organizationId),
          eq(payouts.id, openItems.sourceId),
          eq(openItems.sourceType, 'vendor_payment'),
        ),
      )
      .leftJoin(
        paymentRequests,
        and(
          eq(paymentRequests.tenantId, openItems.tenantId),
          eq(paymentRequests.organizationId, openItems.organizationId),
          eq(paymentRequests.id, payouts.paymentRequestId),
        ),
      )
      .where(
        scoped(scope).where(
          openItems,
          and(
            eq(openItems.side, 'payable'),
            eq(openItems.vendorPartyId, vendorId),
            lte(openItems.documentDate, query.to),
          ),
        ),
      )
      .orderBy(
        asc(openItems.currency),
        asc(openItems.documentDate),
        asc(openItems.createdAt),
        asc(openItems.id),
      );
    const advances = (
      await this.openItemsAsOf(tx, scope, { direction: 'debit', vendorId }, query.to)
    ).filter((item) => item.sourceType === 'vendor_payment');
    return vendorStatements(vendor, rows, advances, query.from, query.to);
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
    const allocated = () => sql<string>`sum(${openItemAllocations.amount})`.as('allocated');
    const d = tx
      .select({
        tenantId: openItemAllocations.tenantId,
        organizationId: openItemAllocations.organizationId,
        itemId: openItemAllocations.debitItemId,
        allocated: allocated(),
      })
      .from(openItemAllocations)
      .where(
        and(
          eq(openItemAllocations.tenantId, scope.tenantId),
          eq(openItemAllocations.organizationId, scope.organizationId),
          sql`${openItemAllocations.createdAt} < ${cutoff}`,
        ),
      )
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
      .where(
        and(
          eq(openItemAllocations.tenantId, scope.tenantId),
          eq(openItemAllocations.organizationId, scope.organizationId),
          sql`${openItemAllocations.createdAt} < ${cutoff}`,
        ),
      )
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
        and(
          eq(d.tenantId, openItems.tenantId),
          eq(d.organizationId, openItems.organizationId),
          eq(d.itemId, openItems.id),
        ),
      )
      .leftJoin(
        c,
        and(
          eq(c.tenantId, openItems.tenantId),
          eq(c.organizationId, openItems.organizationId),
          eq(c.itemId, openItems.id),
        ),
      )
      .where(
        scoped(scope).where(
          openItems,
          and(
            eq(openItems.side, 'payable'),
            eq(openItems.direction, filter.direction),
            lte(openItems.documentDate, asOf),
            filter.vendorId === undefined
              ? undefined
              : eq(openItems.vendorPartyId, filter.vendorId),
            filter.currency === undefined ? undefined : eq(openItems.currency, filter.currency),
            filter.projectId === undefined
              ? undefined
              : eq(purchaseRequests.projectId, filter.projectId),
            sql`${open} > 0`,
          ),
        ),
      )
      .$dynamic();
    // The project of a bill is its purchase order's request's project; an advance goes through its request's order.
    if (filter.projectId !== undefined) {
      const sameEntity = (
        table:
          | typeof vendorBills
          | typeof payouts
          | typeof paymentRequests
          | typeof purchaseOrders
          | typeof purchaseRequests,
      ) =>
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
        .leftJoin(
          paymentRequests,
          and(sameEntity(paymentRequests), eq(paymentRequests.id, payouts.paymentRequestId)),
        )
        .leftJoin(
          purchaseOrders,
          and(
            sameEntity(purchaseOrders),
            eq(
              purchaseOrders.id,
              sql`coalesce(${vendorBills.purchaseOrderId}, ${paymentRequests.purchaseOrderId})`,
            ),
          ),
        )
        .leftJoin(
          purchaseRequests,
          and(
            sameEntity(purchaseRequests),
            eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
          ),
        );
    }
    const rows = await query.orderBy(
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
