// Vendor advance reads and their application to later vendor bills.
import type {
  ApplyVendorAdvanceBody,
  AdvanceOrderOptionDto,
  VendorAdvanceDto,
  VendorAdvanceListQuery,
} from '@bos/contracts';
import { CurrencySchema } from '@bos/contracts';
import {
  openItemBalances,
  openItems,
  paymentRequestLines,
  paymentRequests,
  payoutLines,
  payouts,
  purchaseOrders,
  scoped,
  vendorBills,
  vendors,
} from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, count, desc, eq, gt, inArray, sql, type SQL } from 'drizzle-orm';
import { moneyToString, parseDecimal } from '@bos/money-rules';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { withTx, type TxScope, READ_ONLY } from '../../platform/db/tx';
import { LedgerError, LedgerService } from '../ledger/ledger.service';
import { CLAIMING_REQUEST_STATUSES } from '../payables/payment-requests/payment-request.rules';
import {
  ADVANCE_COUNTING_STATUSES,
  ADVANCE_PO_STATUSES,
  advanceLeft,
  advanceLimit,
} from '../payables/payment-requests/advance.rules';
import { PAYABLE_BILL_STATUSES } from '../payables/payment-requests/payment-request.rules';
import { billStatusAfter, kathmanduDay } from './payout.rules';
import { PayoutAdvanceCaller } from './advance.caller';

export const PAYOUT_ADVANCE_CLOCK = Symbol('PAYOUT_ADVANCE_CLOCK');
export const VENDOR_ADVANCE_AUDIT_ENTITY = 'open_items';

const ADVANCE_BASE_FILTER = and(
  eq(openItems.side, 'payable'),
  eq(openItems.direction, 'debit'),
  eq(openItems.sourceType, 'vendor_payment'),
  eq(payouts.status, 'confirmed'),
  eq(payoutLines.sourceKind, 'advance'),
  eq(payoutLines.lineNo, 1),
);

const notFound = (what: string) =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });

@Injectable()
export class PayoutAdvanceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: PayoutAdvanceCaller,
    @Optional() private readonly ledger: LedgerService = new LedgerService(),
    @Optional() @Inject(PAYOUT_ADVANCE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  list(query: VendorAdvanceListQuery): Promise<{ rows: VendorAdvanceDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    if (!can(principal, 'payables.payout.record').allowed && !can(principal, 'ap.read').allowed) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Your roles do not include vendor advances',
      });
    }
    const where = and(
      query.vendorId === undefined ? undefined : eq(openItems.vendorPartyId, query.vendorId),
      query.openOnly === 'false' ? undefined : gt(openItemBalances.openAmount, '0'),
    );
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [result] = await tx
          .select({ total: count() })
          .from(openItems)
          .innerJoin(
            payouts,
            and(
              eq(payouts.tenantId, openItems.tenantId),
              eq(payouts.organizationId, openItems.organizationId),
              eq(payouts.id, openItems.sourceId),
            ),
          )
          .innerJoin(
            payoutLines,
            and(
              eq(payoutLines.tenantId, payouts.tenantId),
              eq(payoutLines.organizationId, payouts.organizationId),
              eq(payoutLines.payoutId, payouts.id),
            ),
          )
          .leftJoin(
            openItemBalances,
            and(
              eq(openItemBalances.tenantId, openItems.tenantId),
              eq(openItemBalances.organizationId, openItems.organizationId),
              eq(openItemBalances.openItemId, openItems.id),
            ),
          )
          .where(scoped(scope).where(openItems, and(ADVANCE_BASE_FILTER, where)));
        const rows = await this.advanceRows(tx, scope, where, query.limit, query.offset);
        return { rows, total: result?.total ?? 0 };
      },
      READ_ONLY,
    );
  }

  orders(query: { vendorId?: string | undefined }): Promise<AdvanceOrderOptionDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const orders = await tx
          .select({
            id: purchaseOrders.id,
            number: purchaseOrders.number,
            vendorId: purchaseOrders.vendorId,
            vendorName: vendors.legalName,
            currency: purchaseOrders.currency,
            approvedTotal: purchaseOrders.approvedTotal,
            advancePercent: purchaseOrders.advancePercent,
          })
          .from(purchaseOrders)
          .innerJoin(
            vendors,
            and(
              eq(vendors.tenantId, purchaseOrders.tenantId),
              eq(vendors.id, purchaseOrders.vendorId),
            ),
          )
          .where(
            scoped(scope).where(
              purchaseOrders,
              and(
                inArray(purchaseOrders.status, [...ADVANCE_PO_STATUSES]),
                gt(purchaseOrders.advancePercent, '0'),
                query.vendorId === undefined
                  ? undefined
                  : eq(purchaseOrders.vendorId, query.vendorId),
              ),
            ),
          )
          .orderBy(desc(purchaseOrders.issuedAt), desc(purchaseOrders.number))
          .limit(200);
        if (orders.length === 0) return [];
        const ids = orders.map((order) => order.id);
        const usedRows = await tx
          .select({
            purchaseOrderId: paymentRequests.purchaseOrderId,
            used: sql<string>`coalesce(sum(${paymentRequests.totalAmount} - coalesce(${paymentRequests.closedShortAmount}, 0)), 0)::numeric(18, 2)::text`,
          })
          .from(paymentRequests)
          .where(
            scoped(scope).where(
              paymentRequests,
              and(
                eq(paymentRequests.paymentType, 'advance'),
                inArray(paymentRequests.status, [...ADVANCE_COUNTING_STATUSES]),
                inArray(paymentRequests.purchaseOrderId, ids),
              ),
            ),
          )
          .groupBy(paymentRequests.purchaseOrderId);
        const usedByOrder = new Map(
          usedRows.flatMap((row) =>
            row.purchaseOrderId === null ? [] : [[row.purchaseOrderId, row.used] as const],
          ),
        );
        return orders.map((order) => {
          const limit = advanceLimit(order);
          return {
            ...order,
            currency: CurrencySchema.parse(order.currency),
            advanceLimit: limit,
            advanceLeft: advanceLeft({ limit, used: usedByOrder.get(order.id) ?? '0.00' }),
          };
        });
      },
      READ_ONLY,
    );
  }

  apply(
    advanceItemId: string,
    body: ApplyVendorAdvanceBody,
    idempotencyKey: string,
  ): Promise<VendorAdvanceDto> {
    const { scope, actor } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'payables.vendor_advance.apply',
          key: idempotencyKey,
          body: { advanceItemId, ...body, organizationId: scope.organizationId },
        },
        async () => {
          const [advance] = await tx
            .select({
              id: openItems.id,
              vendorId: openItems.vendorPartyId,
              currency: openItems.currency,
              payoutId: payouts.id,
            })
            .from(openItems)
            .innerJoin(
              payouts,
              and(
                eq(payouts.tenantId, openItems.tenantId),
                eq(payouts.organizationId, openItems.organizationId),
                eq(payouts.id, openItems.sourceId),
              ),
            )
            .innerJoin(
              payoutLines,
              and(
                eq(payoutLines.tenantId, payouts.tenantId),
                eq(payoutLines.organizationId, payouts.organizationId),
                eq(payoutLines.payoutId, payouts.id),
              ),
            )
            .where(
              scoped(scope).where(
                openItems,
                and(ADVANCE_BASE_FILTER, eq(openItems.id, advanceItemId.toLowerCase())),
              ),
            );
          if (advance === undefined || advance.vendorId === null) throw notFound('Advance');

          const [billItem] = await tx
            .select()
            .from(openItems)
            .where(
              scoped(scope).where(openItems, eq(openItems.id, body.billOpenItemId.toLowerCase())),
            );
          if (
            billItem === undefined ||
            billItem.side !== 'payable' ||
            billItem.direction !== 'credit' ||
            billItem.sourceType !== 'vendor_bill' ||
            billItem.vendorPartyId !== advance.vendorId
          ) {
            throw notFound('Bill');
          }
          if (billItem.currency !== advance.currency) {
            throw new ConflictException({
              code: 'ADVANCE_CURRENCY_MISMATCH',
              message: 'The advance and the bill are in different currencies',
            });
          }

          const [bill] = await tx
            .select({
              id: vendorBills.id,
              status: vendorBills.status,
              payableTotal: vendorBills.payableTotal,
            })
            .from(vendorBills)
            .where(scoped(scope).where(vendorBills, eq(vendorBills.id, billItem.sourceId)))
            .for('update');
          if (bill === undefined) throw notFound('Bill');
          if (!(PAYABLE_BILL_STATUSES as readonly string[]).includes(bill.status)) {
            throw new UnprocessableEntityException({
              code: 'BILL_NOT_PAYABLE',
              message: `Bill ${bill.id} is ${bill.status}, not approved`,
            });
          }

          await this.ledger.lockForMoneyCommand(tx, scope, [
            { rank: 'open_item', ids: [advance.id, billItem.id] },
          ]);
          const open = await this.ledger.openAmounts(tx, scope, [advance.id, billItem.id]);
          const claimed = await this.claims(tx, scope, billItem.id);
          const advanceOpen = parseDecimal(open.get(advance.id) ?? '0.00');
          const billAvailable = parseDecimal(open.get(billItem.id) ?? '0.00').minus(
            parseDecimal(claimed),
          );
          if (
            parseDecimal(body.amount).gt(advanceOpen) ||
            parseDecimal(body.amount).gt(billAvailable)
          ) {
            throw new ConflictException({
              code: 'ADVANCE_OVER_ALLOCATION',
              message: 'The amount is more than the advance still open',
              details: {
                advanceOpen: moneyToString(advanceOpen),
                billAvailable: moneyToString(billAvailable),
              },
            });
          }

          let allocation;
          try {
            allocation = await this.ledger.allocate(tx, scope, actor, {
              debitItemId: advance.id,
              creditItemId: billItem.id,
              amount: body.amount,
              accountingDate: kathmanduDay(now),
            });
          } catch (error) {
            if (error instanceof LedgerError && error.code === 'OVER_ALLOCATION') {
              throw new ConflictException({
                code: 'ADVANCE_OVER_ALLOCATION',
                message: 'The amount is more than the advance still open',
                details: {
                  advanceOpen: moneyToString(advanceOpen),
                  billAvailable: moneyToString(billAvailable),
                },
              });
            }
            throw error;
          }
          const newOpen = (await this.ledger.openAmounts(tx, scope, [billItem.id])).get(
            billItem.id,
          );
          const next = billStatusAfter({
            payableTotal: bill.payableTotal,
            open: newOpen ?? '0.00',
          });
          if (next !== bill.status) {
            await tx
              .update(vendorBills)
              .set({ status: next, version: sql`${vendorBills.version} + 1`, updatedAt: now })
              .where(scoped(scope).where(vendorBills, eq(vendorBills.id, bill.id)));
          }
          await this.audit.record(tx, {
            action: 'payables.vendor_advance.applied',
            entityType: VENDOR_ADVANCE_AUDIT_ENTITY,
            entityId: advance.id,
            after: {
              billOpenItemId: billItem.id,
              amount: body.amount,
              allocationId: allocation.id,
            },
          });
          const [updated] = await this.advanceRows(tx, scope, eq(openItems.id, advance.id), 1, 0);
          return { status: 200, response: updated! };
        },
      );
      return done.response;
    });
  }

  private advanceRows(
    tx: DbTransaction,
    scope: TxScope,
    where: SQL | undefined,
    limit = 100,
    offset = 0,
  ): Promise<VendorAdvanceDto[]> {
    return tx
      .select({
        openItemId: openItems.id,
        payoutId: payouts.id,
        payoutNumber: payouts.number,
        paidOn: payouts.paidOn,
        currency: openItems.currency,
        amount: openItems.amount,
        outstanding: openItemBalances.openAmount,
        purchaseOrderId: paymentRequests.purchaseOrderId,
        purchaseOrderNumber: purchaseOrders.number,
      })
      .from(openItems)
      .innerJoin(
        payouts,
        and(
          eq(payouts.tenantId, openItems.tenantId),
          eq(payouts.organizationId, openItems.organizationId),
          eq(payouts.id, openItems.sourceId),
        ),
      )
      .innerJoin(
        payoutLines,
        and(
          eq(payoutLines.tenantId, payouts.tenantId),
          eq(payoutLines.organizationId, payouts.organizationId),
          eq(payoutLines.payoutId, payouts.id),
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
          eq(purchaseOrders.tenantId, paymentRequests.tenantId),
          eq(purchaseOrders.organizationId, paymentRequests.organizationId),
          eq(purchaseOrders.id, paymentRequests.purchaseOrderId),
        ),
      )
      .innerJoin(
        openItemBalances,
        and(
          eq(openItemBalances.tenantId, openItems.tenantId),
          eq(openItemBalances.organizationId, openItems.organizationId),
          eq(openItemBalances.openItemId, openItems.id),
        ),
      )
      .where(scoped(scope).where(openItems, and(ADVANCE_BASE_FILTER, where)))
      .orderBy(desc(payouts.paidOn), asc(openItems.id))
      .limit(limit)
      .offset(offset)
      .then((rows) =>
        rows.map((row) => {
          if (row.payoutNumber === null) {
            throw new Error(`confirmed advance payout ${row.payoutId} has no number`);
          }
          return { ...row, payoutNumber: row.payoutNumber };
        }),
      );
  }

  private async claims(tx: DbTransaction, scope: TxScope, itemId: string): Promise<string> {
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
    const [row] = await tx
      .select({
        claimed: sql<string>`coalesce(sum(${paymentRequestLines.amount} - coalesce(${paid.amount}, 0)), 0)::numeric(18, 2)::text`,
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
            eq(paymentRequestLines.openItemId, itemId),
            inArray(paymentRequests.status, [...CLAIMING_REQUEST_STATUSES]),
          ),
        ),
      );
    return row?.claimed ?? '0.00';
  }
}
