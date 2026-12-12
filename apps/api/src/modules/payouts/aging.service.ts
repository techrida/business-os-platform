import {
  VendorStatementQuerySchema,
  type PayablesAgingDto,
  type PayablesAgingQuery,
  type PayablesDueQuery,
  type PayablesDueRowDto,
  type VendorStatementDto,
} from '@bos/contracts';
import {
  openItems,
  openItemAllocations,
  paymentRequests,
  paymentRequestLines,
  payouts,
  payoutLines,
  purchaseOrders,
  purchaseRequests,
  scoped,
  vendorBills,
  vendors,
  vendorAccounts,
  vendorBankAccounts,
} from '@bos/db';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { scopeWhereFor } from '../../platform/authz/authz.service';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import { parseOr400 } from '../approvals/approvals.controller';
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

export const PAYABLES_AGING_CLOCK = Symbol('PAYABLES_AGING_CLOCK');
const badRange = () =>
  new BadRequestException({
    code: 'bad_request',
    message: 'The end date must be on or after the start date',
  });

@Injectable()
export class PayablesAgingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: PayablesAgingCaller,
    @Optional() @Inject(PAYABLES_AGING_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}
  private today(): string {
    return kathmanduDay(this.clock());
  }

  async aging(query: PayablesAgingQuery): Promise<PayablesAgingDto> {
    const { scope, actor } = this.caller.current();
    const today = this.today(),
      asOf = query.asOf ?? today;
    if (asOf > today)
      throw new BadRequestException({
        code: 'bad_request',
        message: 'The aging date cannot be after today',
      });
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const filter = {
          ...(query.vendorId ? { vendorId: query.vendorId } : {}),
          ...(query.currency ? { currency: query.currency } : {}),
          ...(query.projectId ? { projectId: query.projectId } : {}),
        };
        const credits = (
          await this.openItemsAsOf(tx, scope, { ...filter, direction: 'credit' }, asOf)
        ).filter((r) => r.sourceType === 'vendor_bill');
        const debits = await this.openItemsAsOf(tx, scope, { ...filter, direction: 'debit' }, asOf);
        const dto = payablesAgingReport(credits, debits, asOf);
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
              rows: dto.rows.length,
            },
          });
        return dto;
        // READ_ONLY is lazy audit locking, not SQL READ ONLY. An export only appends its audit event; the append
        // takes the chain lock. Business rows are never written or locked on this GET (F12 coordinator ruling).
      },
      READ_ONLY,
    );
  }

  /** Both signed allocation sides, scoped independently; an as-of cutoff is the next Kathmandu midnight. */
  private allocations(tx: DbTransaction, scope: TxScope, asOf?: string) {
    const before =
      asOf === undefined
        ? undefined
        : sql`${openItemAllocations.createdAt} < ((${asOf}::date + 1)::timestamp AT TIME ZONE 'Asia/Kathmandu')`;
    const d = tx
      .select({
        itemId: openItemAllocations.debitItemId,
        allocated: sql<string>`sum(${openItemAllocations.amount})`.as('debit_allocated'),
      })
      .from(openItemAllocations)
      .where(scoped(scope).where(openItemAllocations, before))
      .groupBy(openItemAllocations.debitItemId)
      .as('d');
    const c = tx
      .select({
        itemId: openItemAllocations.creditItemId,
        allocated: sql<string>`sum(${openItemAllocations.amount})`.as('credit_allocated'),
      })
      .from(openItemAllocations)
      .where(scoped(scope).where(openItemAllocations, before))
      .groupBy(openItemAllocations.creditItemId)
      .as('c');
    const open = sql<string>`(${openItems.amount} - coalesce(${d.allocated},0) - coalesce(${c.allocated},0))::numeric(18,2)::text`;
    return { d, c, open };
  }

  private async openItemsAsOf(
    tx: DbTransaction,
    scope: TxScope,
    filter: AsOfFilter,
    asOf: string,
  ): Promise<AsOfItem[]> {
    const { d, c, open } = this.allocations(tx, scope, asOf);
    let read = tx
      .select({
        openItemId: openItems.id,
        vendorId: vendors.id,
        vendorName: vendors.legalName,
        sourceType: openItems.sourceType,
        currency: openItems.currency,
        amount: openItems.amount,
        amountNpr: openItems.amountNpr,
        open,
        documentDate: openItems.documentDate,
        dueDate: sql<string>`coalesce(${openItems.dueDate},${openItems.documentDate})`,
      })
      .from(openItems)
      .innerJoin(
        vendors,
        and(eq(vendors.tenantId, openItems.tenantId), eq(vendors.id, openItems.vendorPartyId)),
      )
      .leftJoin(d, eq(d.itemId, openItems.id))
      .leftJoin(c, eq(c.itemId, openItems.id))
      .where(
        scoped(scope).where(
          openItems,
          and(
            eq(openItems.side, 'payable'),
            eq(openItems.direction, filter.direction),
            lte(openItems.documentDate, asOf),
            filter.vendorId ? eq(openItems.vendorPartyId, filter.vendorId) : undefined,
            filter.currency ? eq(openItems.currency, filter.currency) : undefined,
            filter.projectId ? eq(purchaseRequests.projectId, filter.projectId) : undefined,
            sql`(${open})::numeric > 0`,
          ),
        ),
      )
      .$dynamic();
    if (filter.projectId) {
      read = read
        .leftJoin(
          vendorBills,
          and(
            eq(vendorBills.tenantId, openItems.tenantId),
            eq(vendorBills.organizationId, openItems.organizationId),
            eq(vendorBills.id, openItems.sourceId),
            eq(openItems.sourceType, 'vendor_bill'),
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
            eq(paymentRequests.tenantId, payouts.tenantId),
            eq(paymentRequests.organizationId, payouts.organizationId),
            eq(paymentRequests.id, payouts.paymentRequestId),
          ),
        )
        .leftJoin(
          purchaseOrders,
          and(
            eq(purchaseOrders.tenantId, openItems.tenantId),
            eq(purchaseOrders.organizationId, openItems.organizationId),
            eq(
              purchaseOrders.id,
              sql`coalesce(${vendorBills.purchaseOrderId},${paymentRequests.purchaseOrderId})`,
            ),
          ),
        )
        .leftJoin(
          purchaseRequests,
          and(
            eq(purchaseRequests.tenantId, purchaseOrders.tenantId),
            eq(purchaseRequests.organizationId, purchaseOrders.organizationId),
            eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
          ),
        );
    }
    const rows = await read.orderBy(
      asc(vendors.legalName),
      asc(openItems.vendorPartyId),
      asc(openItems.currency),
      asc(openItems.documentDate),
      asc(openItems.id),
    );
    // The schema's source-side CHECK limits payable rows to these three sources.
    return rows.map((r) => ({ ...r, sourceType: r.sourceType as AsOfItem['sourceType'] }));
  }

  async due(query: PayablesDueQuery): Promise<{ rows: PayablesDueRowDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    const wide = can(principal, 'ap.read').allowed;
    if (!wide && !can(principal, 'payables.payment.request').allowed)
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Your roles do not include payables',
        reason: 'no_permission',
      });
    if (query.dueFrom && query.dueTo && query.dueFrom > query.dueTo) throw badRange();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { d, c, open } = this.allocations(tx, scope);
        const dueDate = sql<string>`coalesce(${openItems.dueDate},${openItems.documentDate})`;
        const base = tx
          .select({
            openItemId: sql<string>`${openItems.id}`.as('open_item_id'),
            billId: sql<string>`${vendorBills.id}`.as('bill_id'),
            billNumber:
              sql<string>`coalesce(${vendorBills.number},${vendorBills.vendorInvoiceNo})`.as(
                'bill_number',
              ),
            vendorId: sql<string>`${vendors.id}`.as('vendor_id'),
            vendorName: vendors.legalName,
            dueDate: dueDate.as('due_date'),
            currency: openItems.currency,
            open: open.as('open_amount'),
            projectId: purchaseRequests.projectId,
            onHold:
              sql<boolean>`${vendorBankAccounts.id} IS NULL OR ${vendorAccounts.id} IS NULL OR NOT ${vendorAccounts.active}`.as(
                'on_hold',
              ),
          })
          .from(openItems)
          .innerJoin(
            vendorBills,
            and(
              eq(vendorBills.tenantId, openItems.tenantId),
              eq(vendorBills.organizationId, openItems.organizationId),
              eq(vendorBills.id, openItems.sourceId),
              eq(vendorBills.vendorId, openItems.vendorPartyId),
              eq(vendorBills.currency, openItems.currency),
            ),
          )
          .innerJoin(
            vendors,
            and(eq(vendors.tenantId, vendorBills.tenantId), eq(vendors.id, vendorBills.vendorId)),
          )
          .leftJoin(
            vendorAccounts,
            and(
              eq(vendorAccounts.tenantId, vendorBills.tenantId),
              eq(vendorAccounts.organizationId, vendorBills.organizationId),
              eq(vendorAccounts.vendorId, vendorBills.vendorId),
            ),
          )
          .leftJoin(
            vendorBankAccounts,
            and(
              eq(vendorBankAccounts.tenantId, vendorBills.tenantId),
              eq(vendorBankAccounts.vendorId, vendorBills.vendorId),
              eq(vendorBankAccounts.status, 'active'),
            ),
          )
          .leftJoin(
            purchaseOrders,
            and(
              eq(purchaseOrders.tenantId, vendorBills.tenantId),
              eq(purchaseOrders.organizationId, vendorBills.organizationId),
              eq(purchaseOrders.id, vendorBills.purchaseOrderId),
            ),
          )
          .leftJoin(
            purchaseRequests,
            and(
              eq(purchaseRequests.tenantId, purchaseOrders.tenantId),
              eq(purchaseRequests.organizationId, purchaseOrders.organizationId),
              eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
            ),
          )
          .leftJoin(d, eq(d.itemId, openItems.id))
          .leftJoin(c, eq(c.itemId, openItems.id))
          .where(
            scoped(scope).where(
              openItems,
              and(
                eq(openItems.side, 'payable'),
                eq(openItems.direction, 'credit'),
                eq(openItems.sourceType, 'vendor_bill'),
                eq(vendorBills.kind, 'bill'),
                inArray(vendorBills.status, [...PAYABLE_BILL_STATUSES]),
                wide ? undefined : scopeWhereFor(principal, vendorBills, 'payables.bill.read'),
                query.currency ? eq(openItems.currency, query.currency) : undefined,
                query.vendorId ? eq(openItems.vendorPartyId, query.vendorId) : undefined,
                query.projectId ? eq(purchaseRequests.projectId, query.projectId) : undefined,
                query.dueFrom ? sql`${dueDate} >= ${query.dueFrom}::date` : undefined,
                query.dueTo ? sql`${dueDate} <= ${query.dueTo}::date` : undefined,
                sql`(${open})::numeric > 0`,
              ),
            ),
          )
          .as('due_items');
        const [count] = await tx.select({ total: sql<number>`count(*)::integer` }).from(base);
        const page = await tx
          .select()
          .from(base)
          .orderBy(asc(base.dueDate), asc(base.vendorName), asc(base.openItemId))
          .limit(query.limit)
          .offset(query.offset);
        const claimed = await this.requestedAmounts(
          tx,
          scope,
          page.map((r) => r.openItemId),
        );
        return {
          rows: page.map((r) => dueRow(r, claimed.get(r.openItemId) ?? '0')),
          total: count?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  /** Look up the scoped vendor before parsing the query, so malformed foreign requests still answer 404. */
  async vendorStatement(vendorId: string, raw: unknown): Promise<VendorStatementDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [vendor] = await tx
          .select({ id: vendors.id, name: vendors.legalName })
          .from(vendors)
          .innerJoin(
            vendorAccounts,
            and(
              eq(vendorAccounts.tenantId, vendors.tenantId),
              eq(vendorAccounts.vendorId, vendors.id),
              eq(vendorAccounts.organizationId, scope.organizationId),
            ),
          )
          .where(and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, vendorId)))
          .limit(1);
        if (!vendor)
          throw new NotFoundException({ code: 'not_found', message: 'Vendor not found' });
        const query = parseOr400(VendorStatementQuerySchema, raw);
        if (query.from > query.to) throw badRange();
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
            >`coalesce(${vendorBills.number},${vendorBills.vendorInvoiceNo})`,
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
              eq(paymentRequests.tenantId, payouts.tenantId),
              eq(paymentRequests.organizationId, payouts.organizationId),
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
        ).filter((r) => r.sourceType === 'vendor_payment');
        const statements = vendorStatements(vendor, rows, advances, query.from, query.to);
        if (query.export === '1')
          await this.audit.record(tx, {
            action: 'payables.vendor_statement.exported',
            entityType: 'open_items',
            entityId: vendorId,
            meta: { from: query.from, to: query.to, currencies: statements.map((s) => s.currency) },
          });
        return statements;
      },
      READ_ONLY,
    );
  }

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
    return new Map(rows.map((r) => [r.openItemId, r.claimed]));
  }
}
