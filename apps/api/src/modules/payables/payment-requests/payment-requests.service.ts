// PaymentRequestsService: requests to pay a vendor's approved bills, and their approval (P4 unit A2; AD1, AD4, AD5,
// AD8). No payout: an approved request is the end of the road in Stage 1. Serves the NFRs:
// - "a payment goes only to a verified account": the vendor's active verified bank account is snapshotted
//   (vendor_bank_account_id + bank_last4) when the draft is made, because both columns are NOT NULL, and read again
//   at submit (refreshed if the vendor's account changed); with none, 409 `no_verified_bank_account` (check 14);
// - "amounts are exact" and "never more than is owed": each line is one payable open item of the vendor's approved
//   bill, in the request's currency, for at most its derived open amount (LedgerService.openAmounts) less what the
//   other pending or approved requests already claim on it; more is 409 OVER_ALLOCATION;
// - "no double effects" and "no lost updates": every write runs in withIdempotency; submit locks the request, then
//   the vendor row, then the open items (LedgerService.lockForMoneyCommand), so two requests on one bill are
//   submitted one after the other and the second sees the first's claim;
// - "money moves only after the right people agree": the `payment_request` route is Finance only when every bill
//   was matched against its PO, else Finance plus the AD4 bands (AD8 for a Founder requester); sod_user_ids holds
//   the requester, the submitter, each bill's enterer and each person who approved one of the bills (check 4);
// - "one legal entity at a time": every read is scoped to the acting entity; a request or an open item of another
//   entity is a 404, never a 403;
// - "a saved reach is the reach enforced" (U20a phase 2): whoever asked for the payment owns the request and requests
//   carry no department, so an `own` or `department` grant of payables.payment.request reaches only the caller's
//   own requests (list, detail, submit, cancel); another person's is a 404, as outside the entity.
// What a decision does is the subject's (payment-request.subject.ts).
import { randomUUID } from 'node:crypto';

import {
  WorkflowSpecSchema,
  type CloseShortBody,
  type MoneyTotals,
  type PaymentRequestStatus,
  type RequestPaymentBody,
} from '@bos/contracts';
import {
  approvalActions,
  approvalRequests,
  openItems,
  paymentRequestLines,
  paymentRequests,
  payoutLines,
  payouts,
  purchaseOrders,
  scoped,
  vendorAccounts,
  vendorBankAccounts,
  vendorBills,
  vendors,
} from '@bos/db';
import { moneyToString, parseDecimal } from '@bos/money-rules';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, ne, or, type SQL, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { scopeWhereFor } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { withTx, type TxScope, READ_ONLY } from '../../../platform/db/tx';
import { searchPage, sumByCurrency } from '../../../platform/list';
import { ApprovalsService } from '../../approvals/requests.service';
import { CompanyAccountsLookup } from '../../company-accounts/company-accounts.lookup';
import { LedgerError, LedgerService } from '../../ledger/ledger.service';
import { VENDOR_BILL_DOCUMENT_TYPE } from '../bills/vendor-bill.rules';
import { VendorBankService } from '../../vendors/bank/bank.service';
import { vendorRef } from '../../vendors/vendors.service';
import {
  CLAIMING_REQUEST_STATUSES,
  PAYABLE_BILL_STATUSES,
  PAYMENT_REQUEST_AUDIT_ENTITY,
  PAYMENT_REQUEST_DOCUMENT_TYPE,
  allPoMatchedOf,
  amountNprOf,
  canCancel,
  canCloseShort,
  exceedsOpen,
  paymentRequestFactsOf,
  repeatedOpenItem,
  separatedUsers,
  totalOf,
  type CancelPaymentRequestBody,
  type ListPaymentRequestsQuery,
  type PaymentRequestItemsQuery,
} from './payment-request.rules';
import {
  ADVANCE_COUNTING_STATUSES,
  advanceRequestAmountNpr,
  checkAdvanceRequest,
} from './advance.rules';
import { PaymentRequestsCaller } from './payment-requests.caller';

/** Injection token for a test clock; production falls back to the system time. */
export const PAYMENT_REQUESTS_CLOCK = Symbol('PAYMENT_REQUESTS_CLOCK');

/**
 * The requests `p` may see and act on: every request of the acting entity on an `all` grant, only their own on an
 * `own` or `department` one. The request-write permission also covers the list; detail reads have a separate R-99 check.
 */
const visibleTo = (p: Principal): SQL =>
  scopeWhereFor(p, paymentRequests, 'payables.payment.request');

/** R-99: a payout recorder or confirmer may read the request they pay, without any request-write grant. */
const DETAIL_PERMISSIONS = [
  'payables.payment.request',
  'payables.payout.record',
  'payables.payout.confirm',
] as const;

type RequestRow = typeof paymentRequests.$inferSelect;
type LineRow = typeof paymentRequestLines.$inferSelect;
type BillRow = typeof vendorBills.$inferSelect;

export interface PaymentRequestLineDto {
  id: string;
  lineNo: number;
  openItemId: string;
  amount: string;
}

export interface PaymentRequestDto {
  id: string;
  number: string | null;
  vendorPartyId: string;
  paymentType: RequestRow['paymentType'];
  purchaseOrderId: string | null;
  currency: RequestRow['currency'];
  totalAmount: string;
  fromBankAccountId: string;
  vendorBankAccountId: string;
  bankLast4: string;
  status: PaymentRequestStatus;
  requestedBy: string;
  approvalRequestId: string | null;
  cancelReason: string | null;
  closedShortAmount: string | null;
  closedShortReason: string | null;
  version: number;
  lines: PaymentRequestLineDto[];
}

/**
 * One row of the list (U15b-Q4): the request without its lines, its vendor named under the request's own read, and
 * whether the caller may open that vendor's page (their live grants), so the row never links to a refused page.
 */
export interface PaymentRequestListRowDto extends Omit<PaymentRequestDto, 'lines'> {
  vendorName: string;
  can: { readVendor: boolean };
}

/** One request as its page reads it: the vendor named under the request's own read, and what the caller may open. */
export interface PaymentRequestDetailDto extends PaymentRequestDto {
  /** The vendor's legal name, and nothing else of the vendor record. */
  vendorName: string | null;
  /** Live record-level reach: reading through a payout grant does not confer request-write access. */
  can: { readVendor: boolean; manageRequest: boolean; closeShort: boolean };
}

export interface PaymentRequestItemDto {
  openItemId: string;
  vendorPartyId: string;
  vendorName: string;
  vendorBillId: string;
  billNumber: string | null;
  vendorInvoiceNo: string;
  currency: RequestRow['currency'];
  openAmount: string;
  claimedAmount: string;
  availableAmount: string;
}

/** A checked line: the item, the bill it pays and the amount asked for. */
interface CheckedLine {
  openItemId: string;
  amount: string;
  bill: BillRow;
}

const notFound = (what: string) =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const unprocessable = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });

/** Thrown inside the transaction so it rolls back (idempotency claim included). */
class NoEligibleApprover extends Error {
  constructor(readonly reason: string) {
    super('no eligible approver');
  }
}

function toDto(row: RequestRow, lines: readonly LineRow[]): PaymentRequestDto {
  return {
    id: row.id,
    number: row.number,
    vendorPartyId: row.vendorId,
    paymentType: row.paymentType,
    purchaseOrderId: row.purchaseOrderId,
    currency: row.currency,
    totalAmount: row.totalAmount,
    fromBankAccountId: row.fromBankAccountId,
    vendorBankAccountId: row.vendorBankAccountId,
    bankLast4: row.bankLast4,
    status: row.status,
    requestedBy: row.requestedBy,
    approvalRequestId: row.approvalRequestId,
    cancelReason: row.cancelReason,
    closedShortAmount: row.closedShortAmount,
    closedShortReason: row.closedShortReason,
    version: row.version,
    lines: lines.map((l) => ({
      id: l.id,
      lineNo: l.lineNo,
      openItemId: l.openItemId,
      amount: l.amount,
    })),
  };
}

@Injectable()
export class PaymentRequestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly bank: VendorBankService,
    private readonly caller: PaymentRequestsCaller,
    @Optional()
    @Inject(PAYMENT_REQUESTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
    // LedgerService holds no state, so the fallback is the same service (as in VendorBillsService).
    @Optional()
    private readonly ledger: LedgerService = new LedgerService(),
    // The paying bank account check (round 5, P1); CompanyAccountsModule provides it. It holds no state, so the
    // fallback is the same check for a test that builds the service by hand.
    @Optional()
    private readonly accounts: CompanyAccountsLookup = new CompanyAccountsLookup(),
  ) {}

  // ------------------------------------------------------------------------------------------------- reads

  /**
   * Approved bill credits with a balance left after pending and approved payment requests, of the bills the caller
   * may read (`payables.bill.read` scope, as the bills list), so a narrowed grant never lists another person's bill.
   * Only vendors with an active verified bank account: a request snapshots that account (check 14).
   */
  async listItems(query: PaymentRequestItemsQuery = {}): Promise<PaymentRequestItemDto[]> {
    return this.requestableItems('verified', query.billId);
  }

  /**
   * The items listItems leaves out for one reason only: the vendor has no active verified bank account, so a request
   * would be refused with `no_verified_bank_account`. Every other condition (status, balance, scope, entity account)
   * is the same, so the entry screen can say what to fix instead of blaming claimed balances (U15b-Q6).
   */
  async listItemsWithoutBankAccount(): Promise<PaymentRequestItemDto[]> {
    return this.requestableItems('missing');
  }

  private async requestableItems(
    bank: 'verified' | 'missing',
    billIds?: readonly string[],
  ): Promise<PaymentRequestItemDto[]> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        // The same account activeVerifiedAccount() snapshots at create and submit: the vendor's `active` one.
        const activeBank = and(
          eq(vendorBankAccounts.tenantId, vendorBills.tenantId),
          eq(vendorBankAccounts.vendorId, vendorBills.vendorId),
          eq(vendorBankAccounts.status, 'active'),
        );
        const base = tx
          .select({
            openItemId: openItems.id,
            vendorPartyId: vendorBills.vendorId,
            vendorName: vendors.legalName,
            vendorBillId: vendorBills.id,
            billNumber: vendorBills.number,
            vendorInvoiceNo: vendorBills.vendorInvoiceNo,
            currency: openItems.currency,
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
          .innerJoin(
            vendorAccounts,
            and(
              eq(vendorAccounts.tenantId, vendorBills.tenantId),
              eq(vendorAccounts.organizationId, vendorBills.organizationId),
              eq(vendorAccounts.vendorId, vendorBills.vendorId),
              eq(vendorAccounts.active, true),
            ),
          );
        // One active account per vendor at most (vendor_bank_accounts_tenant_vendor_active_unique), so the left join
        // never repeats a row.
        const joined =
          bank === 'verified'
            ? base.innerJoin(vendorBankAccounts, activeBank)
            : base.leftJoin(vendorBankAccounts, activeBank);
        const rows = await joined
          .where(
            scoped(scope).where(
              openItems,
              and(
                eq(openItems.side, 'payable'),
                eq(openItems.direction, 'credit'),
                eq(openItems.sourceType, 'vendor_bill'),
                eq(vendorBills.kind, 'bill'),
                inArray(vendorBills.status, [...PAYABLE_BILL_STATUSES]),
                billIds === undefined || billIds.length === 0
                  ? undefined
                  : inArray(vendorBills.id, [...billIds]),
                scopeWhereFor(principal, vendorBills, 'payables.bill.read'),
                bank === 'missing' ? isNull(vendorBankAccounts.id) : undefined,
              ),
            ),
          )
          .orderBy(asc(vendors.legalName), asc(vendorBills.invoiceDate), asc(openItems.id));
        if (rows.length === 0) return [];
        const ids = rows.map((row) => row.openItemId);
        const open = await this.ledger.openAmounts(tx, scope, ids);
        const claimed = await this.claims(tx, scope, ids, null);
        return rows.flatMap((row) => {
          const openAmount = parseDecimal(open.get(row.openItemId) ?? '0');
          const claimedAmount = parseDecimal(claimed.get(row.openItemId) ?? '0');
          const availableAmount = openAmount.minus(claimedAmount);
          if (availableAmount.lte(0)) return [];
          return [
            {
              ...row,
              openAmount: moneyToString(openAmount),
              claimedAmount: moneyToString(claimedAmount),
              availableAmount: moneyToString(availableAmount),
            },
          ];
        });
      },
      READ_ONLY,
    );
  }

  /**
   * One page of the entity's payment requests, newest first, optionally of some statuses and a search over the
   * request number and the vendor name, with the total of all matches and their amounts summed per currency
   * (U15b-Q4). The id closes the order so requests created in the same instant never swap between pages.
   */
  async list(
    query: ListPaymentRequestsQuery,
  ): Promise<{ rows: PaymentRequestListRowDto[]; total: number; totals: MoneyTotals }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        let totals: MoneyTotals = [];
        const vendorJoin = and(
          eq(vendors.tenantId, paymentRequests.tenantId),
          eq(vendors.id, paymentRequests.vendorId),
        );
        const page = await searchPage(tx, {
          q: query.q,
          columns: [paymentRequests.number, vendors.legalName],
          where: scoped(scope).where(
            paymentRequests,
            and(
              visibleTo(principal),
              query.status === undefined || query.status.length === 0
                ? undefined
                : inArray(paymentRequests.status, query.status),
            ),
          ),
          orderBy: [desc(paymentRequests.createdAt), desc(paymentRequests.id)],
          limit: query.limit,
          offset: query.offset,
          rows: (reader, p) =>
            reader
              .select({ request: paymentRequests, vendor: vendors })
              .from(paymentRequests)
              .innerJoin(vendors, vendorJoin)
              .where(p.where)
              .orderBy(...p.orderBy)
              .limit(p.limit)
              .offset(p.offset),
          // searchPage may count twice (exact, then close matches); the last call is the set the rows come from.
          count: async (reader, where) => {
            const groups = await reader
              .select({
                currency: paymentRequests.currency,
                n: sql<number>`count(*)::int`,
                // Money still asked for: rejected and cancelled requests add nothing.
                amount: sql<string>`sum(CASE WHEN ${paymentRequests.status} IN ('rejected', 'cancelled') THEN 0 ELSE ${paymentRequests.totalAmount} END)::text`,
              })
              .from(paymentRequests)
              .innerJoin(vendors, vendorJoin)
              .where(where)
              .groupBy(paymentRequests.currency);
            const summed = sumByCurrency(groups);
            totals = summed.totals;
            return summed.total;
          },
        });
        return {
          rows: page.rows.map(({ request, vendor }) => {
            const { lines: _lines, ...rest } = toDto(request, []);
            return {
              ...rest,
              vendorName: vendor.legalName,
              can: {
                readVendor:
                  principal.orgKind === 'staff' &&
                  can(principal, 'vendor.read', vendorRef(vendor, principal)).allowed,
              },
            };
          }),
          total: page.total,
          totals,
        };
      },
      READ_ONLY,
    );
  }

  /** 404 outside the acting entity or the caller's reach. */
  async get(id: string): Promise<PaymentRequestDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    if (
      principal.orgKind !== 'staff' ||
      !DETAIL_PERMISSIONS.some((permission) => can(principal, permission).allowed)
    ) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Your roles do not include payment requests.',
      });
    }
    // Only the detail read uses the union. Each branch retains its own grant scope and the query below also
    // checks the acting entity. List, create, submit and cancel still require payables.payment.request.
    const visible = or(
      ...DETAIL_PERMISSIONS.map((permission) =>
        scopeWhereFor(principal, paymentRequests, permission),
      ),
    )!;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.detailOn(tx, scope, principal, id, visible),
      READ_ONLY,
    );
  }

  /** The page's read of one request on `tx`; `get` and closeShort share it. */
  private async detailOn(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
    visible?: SQL,
  ): Promise<PaymentRequestDetailDto> {
    const dto = await this.dto(tx, scope, id, visible);
    const [vendor] = await tx
      .select()
      .from(vendors)
      .where(and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, dto.vendorPartyId)));
    return {
      ...dto,
      vendorName: vendor?.legalName ?? null,
      can: {
        readVendor:
          vendor !== undefined &&
          principal.orgKind === 'staff' &&
          can(principal, 'vendor.read', vendorRef(vendor, principal)).allowed,
        manageRequest: can(principal, 'payables.payment.request', {
          ...scope,
          ownerUserId: dto.requestedBy,
        }).allowed,
        closeShort: can(principal, 'payables.payout.confirm', {
          ...scope,
          ownerUserId: dto.requestedBy,
        }).allowed,
      },
    };
  }

  // ------------------------------------------------------------------------------------------------- create

  /**
   * A draft request to pay one vendor. 201 with the request. 404 for a vendor without an active account here or an
   * open item outside the acting entity; 409 `no_verified_bank_account` (check 14) or OVER_ALLOCATION (a line above
   * what is still open); 422 for an advance (no payout in Stage 1), an item named twice, an item that is not this
   * vendor's approved bill, another currency or a PO that is not the vendor's; 422 BANK_ACCOUNT_INVALID unless
   * fromBankAccountId is an active bank account of the acting entity, or BANK_ACCOUNT_CURRENCY_MISMATCH when it holds
   * another currency (round 5, P1), checked before the vendor or the lines are read, so a refusal writes nothing. A
   * currency the company switched off is still accepted (D56 U16-Q1): a bill already owed in it must stay payable,
   * so payment requests are exempt from the D44 rule that new documents follow, as payments are.
   */
  async create(input: RequestPaymentBody, idempotencyKey: string): Promise<PaymentRequestDto> {
    // Ids are compared with the stored (lowercase) uuids as text below, so an uppercase id is folded first.
    const body: RequestPaymentBody = {
      ...input,
      vendorPartyId: input.vendorPartyId.toLowerCase(),
      ...(input.purchaseOrderId === undefined
        ? {}
        : { purchaseOrderId: input.purchaseOrderId.toLowerCase() }),
      allocations: input.allocations.map((a) => ({
        openItemId: a.openItemId.toLowerCase(),
        amount: a.amount,
      })),
    };
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'payables.payment_request.create',
          key: idempotencyKey,
          // The entity is part of the request, so a retry made while acting in another entity is refused, not replayed.
          body: { ...body, organizationId: scope.organizationId },
        },
        async () => {
          const repeated = repeatedOpenItem(body.allocations);
          if (repeated !== undefined) {
            throw unprocessable('DUPLICATE_OPEN_ITEM', `Open item ${repeated} is named twice`);
          }
          await this.accounts.assertBankAccountUsable(
            tx,
            scope,
            body.fromBankAccountId,
            body.currency,
          );
          const vendorId = body.vendorPartyId;
          const [account] = await tx
            .select({ vendorId: vendorAccounts.vendorId })
            .from(vendorAccounts)
            .where(
              scoped(scope).where(
                vendorAccounts,
                and(eq(vendorAccounts.vendorId, vendorId), eq(vendorAccounts.active, true)),
              ),
            );
          if (account === undefined) throw notFound('Vendor');
          let advanceOrder:
            | Pick<
                typeof purchaseOrders.$inferSelect,
                | 'id'
                | 'number'
                | 'status'
                | 'currency'
                | 'approvedTotal'
                | 'advancePercent'
                | 'fxRate'
              >
            | undefined;
          if (body.paymentType === 'advance') {
            const [order] = body.purchaseOrderId
              ? await tx
                  .select({
                    id: purchaseOrders.id,
                    number: purchaseOrders.number,
                    status: purchaseOrders.status,
                    currency: purchaseOrders.currency,
                    approvedTotal: purchaseOrders.approvedTotal,
                    advancePercent: purchaseOrders.advancePercent,
                    fxRate: purchaseOrders.fxRate,
                  })
                  .from(purchaseOrders)
                  .where(
                    scoped(scope).where(
                      purchaseOrders,
                      and(
                        eq(purchaseOrders.id, body.purchaseOrderId),
                        eq(purchaseOrders.vendorId, vendorId),
                      ),
                    ),
                  )
              : [];
            if (order === undefined) {
              throw unprocessable(
                'PURCHASE_ORDER_NOT_FOUND',
                'Not a purchase order of this vendor',
              );
            }
            advanceOrder = order;
          } else if (body.purchaseOrderId !== undefined) {
            const [po] = await tx
              .select({ id: purchaseOrders.id })
              .from(purchaseOrders)
              .where(
                scoped(scope).where(
                  purchaseOrders,
                  and(
                    eq(purchaseOrders.id, body.purchaseOrderId),
                    eq(purchaseOrders.vendorId, vendorId),
                  ),
                ),
              );
            if (po === undefined) {
              throw unprocessable(
                'PURCHASE_ORDER_NOT_FOUND',
                'Not a purchase order of this vendor',
              );
            }
          }
          await this.lockVendor(tx, scope, vendorId);
          const snapshot = await this.bank.activeVerifiedAccount(scope, vendorId, tx);
          let totalAmount: string;
          if (body.paymentType === 'advance' && advanceOrder !== undefined) {
            const amount = body.advanceAmount!;
            const used = await this.advanceUsed(tx, scope, advanceOrder.id, null);
            checkAdvanceRequest({ order: advanceOrder, currency: body.currency, amount, used });
            totalAmount = amount;
          } else {
            await this.checkLines(tx, scope, vendorId, body.currency, body.allocations, null);
            totalAmount = totalOf(body.allocations);
          }

          const id = randomUUID();
          const [row] = await tx
            .insert(paymentRequests)
            .values({
              id,
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              vendorId,
              paymentType: body.paymentType,
              purchaseOrderId: body.purchaseOrderId ?? null,
              currency: body.currency,
              totalAmount,
              fromBankAccountId: body.fromBankAccountId,
              vendorBankAccountId: snapshot.id,
              bankLast4: snapshot.accountLast4,
              requestedBy: principal.userId,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          if (body.paymentType === 'settlement') {
            await tx.insert(paymentRequestLines).values(
              body.allocations.map((a, i) => ({
                tenantId: scope.tenantId,
                organizationId: scope.organizationId,
                paymentRequestId: id,
                lineNo: i + 1,
                openItemId: a.openItemId,
                amount: a.amount,
                createdAt: now,
              })),
            );
          }
          await this.audit.record(tx, {
            action: 'payables.payment_request.created',
            entityType: PAYMENT_REQUEST_AUDIT_ENTITY,
            entityId: id,
            after: {
              status: 'draft',
              vendorPartyId: vendorId,
              currency: body.currency,
              totalAmount: row!.totalAmount,
              vendorBankAccountId: snapshot.id,
              bankLast4: snapshot.accountLast4,
            },
          });
          return { status: 201, response: await this.dto(tx, scope, id) };
        },
      );
      return done.response;
    });
  }

  // ------------------------------------------------------------------------------------------------- submit

  /**
   * Sends a draft to the `payment_request` route. 200 with the request in pending_approval. 404 outside the acting
   * entity; 409 invalid_transition unless it is a draft, `no_verified_bank_account`, OVER_ALLOCATION when another
   * request claimed the balance first; 422 NO_ELIGIBLE_APPROVER (nothing written) when nobody outside the SoD set
   * can take a step; 422 BANK_ACCOUNT_INVALID (nothing written) when the paying bank account was retired after the
   * draft was made. A draft whose paying account id matches no row (made before the account list) still submits.
   */
  async submit(id: string, idempotencyKey: string): Promise<PaymentRequestDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          { command: 'payables.payment_request.submit', key: idempotencyKey, body: { id } },
          async () => {
            const request = await this.lockRequest(tx, scope, id, visibleTo(principal));
            if (request.status !== 'draft') {
              throw conflict(
                'invalid_transition',
                `A ${request.status} payment request cannot be submitted`,
              );
            }
            // Before the vendor lock, the same order create uses: a paying account retired since the draft
            // was made is refused here, before anything is written (round 5, P1).
            await this.accounts.assertBankAccountNotRetired(tx, scope, request.fromBankAccountId);
            const vendorName = await this.lockVendor(tx, scope, request.vendorId);
            const snapshot = await this.bank.activeVerifiedAccount(scope, request.vendorId, tx);
            let facts: ReturnType<typeof paymentRequestFactsOf>;
            let sodUserIds: string[];
            let approvalSnapshot: Record<string, unknown>;
            if (request.paymentType === 'advance') {
              const [order] = request.purchaseOrderId
                ? await tx
                    .select({
                      id: purchaseOrders.id,
                      number: purchaseOrders.number,
                      status: purchaseOrders.status,
                      currency: purchaseOrders.currency,
                      approvedTotal: purchaseOrders.approvedTotal,
                      advancePercent: purchaseOrders.advancePercent,
                      fxRate: purchaseOrders.fxRate,
                    })
                    .from(purchaseOrders)
                    .where(
                      scoped(scope).where(
                        purchaseOrders,
                        and(
                          eq(purchaseOrders.id, request.purchaseOrderId),
                          eq(purchaseOrders.vendorId, request.vendorId),
                        ),
                      ),
                    )
                : [];
              if (order === undefined) {
                throw unprocessable(
                  'PURCHASE_ORDER_NOT_FOUND',
                  'Not a purchase order of this vendor',
                );
              }
              const used = await this.advanceUsed(tx, scope, order.id, request.id);
              checkAdvanceRequest({
                order,
                currency: request.currency,
                amount: request.totalAmount,
                used,
              });
              facts = paymentRequestFactsOf({
                amountNpr: advanceRequestAmountNpr(request.totalAmount, order.fxRate),
                allPoMatched: false,
                requesterIsFounder: await this.holdsFounder(tx, scope, request.requestedBy),
              });
              sodUserIds = separatedUsers({
                requester: request.requestedBy,
                submitter: principal.userId,
                billEnterers: [],
                billApprovers: [],
              });
              approvalSnapshot = {
                vendorPartyId: request.vendorId,
                vendorName,
                currency: request.currency,
                totalAmount: request.totalAmount,
                vendorBankAccountId: snapshot.id,
                bankLast4: snapshot.accountLast4,
                paymentType: 'advance',
                purchaseOrderId: order.id,
                purchaseOrderNumber: order.number,
                lines: [],
              };
            } else {
              const lines = await this.linesOf(tx, scope, request.id);
              await this.ledger.lockForMoneyCommand(tx, scope, [
                { rank: 'open_item', ids: lines.map((l) => l.openItemId) },
              ]);
              const checked = await this.checkLines(
                tx,
                scope,
                request.vendorId,
                request.currency,
                lines,
                request.id,
              );
              const bills = [...new Map(checked.map((c) => [c.bill.id, c.bill])).values()];
              facts = paymentRequestFactsOf({
                amountNpr: amountNprOf(
                  checked.map((c) => ({ amount: c.amount, fxRate: c.bill.fxRate })),
                ),
                allPoMatched: allPoMatchedOf(bills),
                requesterIsFounder: await this.holdsFounder(tx, scope, request.requestedBy),
              });
              sodUserIds = separatedUsers({
                requester: request.requestedBy,
                submitter: principal.userId,
                billEnterers: bills.map((b) => b.enteredBy),
                billApprovers: await this.billApprovers(
                  tx,
                  scope,
                  bills.map((b) => b.id),
                ),
              });
              approvalSnapshot = {
                vendorPartyId: request.vendorId,
                vendorName,
                currency: request.currency,
                totalAmount: request.totalAmount,
                vendorBankAccountId: snapshot.id,
                bankLast4: snapshot.accountLast4,
                lines: checked.map((c) => ({
                  openItemId: c.openItemId,
                  vendorBillId: c.bill.id,
                  billNumber: c.bill.number,
                  vendorInvoiceNo: c.bill.vendorInvoiceNo,
                  amount: c.amount,
                })),
              };
            }
            const approval = await this.approvals.submit(tx, {
              documentType: PAYMENT_REQUEST_DOCUMENT_TYPE,
              documentId: request.id,
              ...(request.number === null ? {} : { documentNumber: request.number }),
              title: `Payment request ${request.currency} ${request.totalAmount}`,
              // The vendor's name and each bill's number are frozen with the ids, so the approver reads
              // them without a vendor or bill read of their own.
              snapshot: approvalSnapshot,
              facts,
              requesterUserId: request.requestedBy,
              submittedByUserId: principal.userId,
              sodUserIds,
            });
            if (approval.status === 'blocked') throw new NoEligibleApprover('No eligible approver');
            await tx
              .update(paymentRequests)
              .set({
                status: 'pending_approval',
                approvalRequestId: approval.requestId,
                vendorBankAccountId: snapshot.id,
                bankLast4: snapshot.accountLast4,
                version: sql`${paymentRequests.version} + 1`,
                updatedAt: now,
              })
              .where(
                scoped(scope).where(
                  paymentRequests,
                  and(eq(paymentRequests.id, request.id), eq(paymentRequests.status, 'draft')),
                ),
              );
            await this.audit.record(tx, {
              action: 'payables.payment_request.submitted',
              entityType: PAYMENT_REQUEST_AUDIT_ENTITY,
              entityId: request.id,
              before: {
                status: request.status,
                vendorBankAccountId: request.vendorBankAccountId,
              },
              after: {
                status: 'pending_approval',
                approvalRequestId: approval.requestId,
                vendorBankAccountId: snapshot.id,
                bankLast4: snapshot.accountLast4,
                ...facts,
              },
            });
            return { status: 200, response: await this.dto(tx, scope, request.id) };
          },
        );
        return done.response;
      });
    } catch (error) {
      if (!(error instanceof NoEligibleApprover)) throw error;
      throw unprocessable(
        'NO_ELIGIBLE_APPROVER',
        `This payment request cannot be submitted: ${error.reason}`,
      );
    }
  }

  // ------------------------------------------------------------------------------------------------- cancel

  /**
   * Cancels a draft. 200 with the request. 404 outside the acting entity or the caller's reach; 409
   * invalid_transition otherwise.
   */
  async cancel(
    id: string,
    body: CancelPaymentRequestBody,
    idempotencyKey: string,
  ): Promise<PaymentRequestDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'payables.payment_request.cancel', key: idempotencyKey, body: { id, ...body } },
        async () => {
          const request = await this.lockRequest(tx, scope, id, visibleTo(principal));
          if (!canCancel(request.status)) {
            throw conflict(
              'invalid_transition',
              `A ${request.status} payment request cannot be cancelled`,
            );
          }
          await tx
            .update(paymentRequests)
            .set({
              status: 'cancelled',
              cancelReason: body.reason,
              version: sql`${paymentRequests.version} + 1`,
              updatedAt: now,
            })
            .where(
              scoped(scope).where(
                paymentRequests,
                and(eq(paymentRequests.id, request.id), eq(paymentRequests.status, 'draft')),
              ),
            );
          await this.audit.record(tx, {
            action: 'payables.payment_request.cancelled',
            entityType: PAYMENT_REQUEST_AUDIT_ENTITY,
            entityId: request.id,
            before: { status: request.status },
            after: { status: 'cancelled', reason: body.reason },
          });
          return { status: 200, response: await this.dto(tx, scope, request.id) };
        },
      );
      return done.response;
    });
  }

  // -------------------------------------------------------------------------------------------- close short

  /**
   * Closes the unpaid remainder of a part-paid request (P7 F11): status `paid` with the remainder recorded. The bills
   * keep their open amounts. 404 outside the caller's `payables.payout.confirm` reach; 409 PAYMENT_REQUEST_NOT_PAYABLE,
   * PAYOUT_PENDING or conflict (stale version).
   */
  async closeShort(
    id: string,
    body: CloseShortBody,
    idempotencyKey: string,
  ): Promise<PaymentRequestDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'payables.payment_request.close_short',
          key: idempotencyKey,
          body: { id, ...body },
        },
        async () => {
          const request = await this.lockRequest(
            tx,
            scope,
            id,
            scopeWhereFor(principal, paymentRequests, 'payables.payout.confirm'),
          );
          if (!canCloseShort(request.status)) {
            throw new ConflictException({
              code: 'PAYMENT_REQUEST_NOT_PAYABLE',
              message: 'Only a part-paid request can be closed short',
            });
          }
          if (request.version !== body.expectedVersion) {
            throw conflict(
              'conflict',
              'This payment request was changed by someone else; reload it and try again',
            );
          }
          const [pending] = await tx
            .select({ id: payouts.id })
            .from(payouts)
            .where(
              scoped(scope).where(
                payouts,
                and(eq(payouts.paymentRequestId, request.id), eq(payouts.status, 'recorded')),
              ),
            )
            .limit(1);
          if (pending !== undefined) {
            throw conflict(
              'PAYOUT_PENDING',
              'Confirm, reject or withdraw the recorded payment first',
            );
          }
          const [paid] = await tx
            .select({ sum: sql<string>`coalesce(sum(${payouts.amount}), 0)::text` })
            .from(payouts)
            .where(
              scoped(scope).where(
                payouts,
                and(eq(payouts.paymentRequestId, request.id), eq(payouts.status, 'confirmed')),
              ),
            );
          const short = moneyToString(
            parseDecimal(request.totalAmount).minus(parseDecimal(paid?.sum ?? '0')),
          );
          await tx
            .update(paymentRequests)
            .set({
              status: 'paid',
              closedShortAmount: short,
              closedShortReason: body.reason,
              closedShortBy: principal.userId,
              closedShortAt: now,
              version: sql`${paymentRequests.version} + 1`,
              updatedAt: now,
            })
            .where(scoped(scope).where(paymentRequests, eq(paymentRequests.id, request.id)));
          await this.audit.record(tx, {
            action: 'payables.payment_request.closed_short',
            entityType: PAYMENT_REQUEST_AUDIT_ENTITY,
            entityId: request.id,
            before: { status: request.status },
            after: { status: 'paid', closedShortAmount: short, reason: body.reason },
          });
          return {
            status: 200,
            response: await this.detailOn(tx, scope, principal, request.id),
          };
        },
      );
      return done.response;
    });
  }

  // ------------------------------------------------------------------------------------------------- helpers

  private async advanceUsed(
    tx: DbTransaction,
    scope: TxScope,
    purchaseOrderId: string,
    excludeRequestId: string | null,
  ): Promise<string> {
    const filters = [
      eq(paymentRequests.paymentType, 'advance'),
      eq(paymentRequests.purchaseOrderId, purchaseOrderId),
      inArray(paymentRequests.status, [...ADVANCE_COUNTING_STATUSES]),
      ...(excludeRequestId === null ? [] : [ne(paymentRequests.id, excludeRequestId)]),
    ];
    const [row] = await tx
      .select({
        used: sql<string>`coalesce(sum(${paymentRequests.totalAmount} - coalesce(${paymentRequests.closedShortAmount}, 0)), 0)::numeric(18, 2)::text`,
      })
      .from(paymentRequests)
      .where(scoped(scope).where(paymentRequests, and(...filters)));
    return row?.used ?? '0.00';
  }

  /**
   * Checks every line against its open item: in this entity (404), a payable credit item of a bill of this vendor
   * in a payable status (422), in the request's currency (422), and at most the derived open amount less the other
   * live requests' claims (409 OVER_ALLOCATION). `requestId` is the request being checked, left out of the claims.
   */
  private async checkLines(
    tx: DbTransaction,
    scope: TxScope,
    vendorId: string,
    currency: string,
    lines: readonly { openItemId: string; amount: string }[],
    requestId: string | null,
  ): Promise<CheckedLine[]> {
    const ids = [...new Set(lines.map((l) => l.openItemId))];
    const items = await tx
      .select()
      .from(openItems)
      .where(scoped(scope).where(openItems, inArray(openItems.id, ids)));
    const itemById = new Map(items.map((i) => [i.id, i]));
    const billIds = [
      ...new Set(items.filter((i) => i.sourceType === 'vendor_bill').map((i) => i.sourceId)),
    ];
    const bills =
      billIds.length === 0
        ? []
        : await tx
            .select()
            .from(vendorBills)
            .where(scoped(scope).where(vendorBills, inArray(vendorBills.id, billIds)));
    const billById = new Map(bills.map((b) => [b.id, b]));
    const open = await this.ledger.openAmounts(tx, scope, ids);
    const claimed = await this.claims(tx, scope, ids, requestId);

    return lines.map((line) => {
      const item = itemById.get(line.openItemId);
      if (item === undefined) throw notFound('Open item');
      const bill = item.sourceType === 'vendor_bill' ? billById.get(item.sourceId) : undefined;
      if (
        item.side !== 'payable' ||
        item.direction !== 'credit' ||
        bill === undefined ||
        item.vendorPartyId !== vendorId ||
        bill.vendorId !== vendorId
      ) {
        throw unprocessable(
          'NOT_A_VENDOR_BILL_ITEM',
          `Open item ${item.id} is not a payable of this vendor's bill`,
        );
      }
      if (!(PAYABLE_BILL_STATUSES as readonly string[]).includes(bill.status)) {
        throw unprocessable('BILL_NOT_PAYABLE', `Bill ${bill.id} is ${bill.status}, not approved`);
      }
      if (item.currency !== currency) {
        throw unprocessable(
          'CURRENCY_MISMATCH',
          `Open item ${item.id} is in ${item.currency}, the request in ${currency}`,
        );
      }
      const openAmount = open.get(item.id) ?? '0';
      const other = claimed.get(item.id) ?? '0';
      if (exceedsOpen(line.amount, openAmount, other)) {
        throw new LedgerError(
          'OVER_ALLOCATION',
          `Open item ${item.id} has ${openAmount} open and ${other} already requested; ${line.amount} is too much`,
          { openItemId: item.id, openAmount, requested: other },
        );
      }
      return { openItemId: item.id, amount: line.amount, bill };
    });
  }

  /**
   * What the other pending, approved or part-paid requests of this entity still ask of each item: each line's amount
   * less what confirmed payouts paid on it.
   */
  private async claims(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
    requestId: string | null,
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
            requestId === null ? undefined : ne(paymentRequests.id, requestId),
          ),
        ),
      )
      .groupBy(paymentRequestLines.openItemId);
    return new Map(rows.map((r) => [r.openItemId, r.claimed]));
  }

  /**
   * Everyone who approved one of these bills, or on whose behalf a delegate approved, across every `vendor_bill`
   * request of the bill (a returned and resubmitted bill has more than one).
   */
  private async billApprovers(
    tx: DbTransaction,
    scope: TxScope,
    billIds: readonly string[],
  ): Promise<(string | null)[]> {
    if (billIds.length === 0) return [];
    const rows = await tx
      .select({
        actorUserId: approvalActions.actorUserId,
        onBehalfOfUserId: approvalActions.onBehalfOfUserId,
      })
      .from(approvalActions)
      .innerJoin(
        approvalRequests,
        and(
          eq(approvalRequests.tenantId, approvalActions.tenantId),
          eq(approvalRequests.organizationId, approvalActions.organizationId),
          eq(approvalRequests.id, approvalActions.requestId),
        ),
      )
      .where(
        scoped(scope).where(
          approvalActions,
          and(
            eq(approvalActions.action, 'approve'),
            eq(approvalRequests.documentType, VENDOR_BILL_DOCUMENT_TYPE),
            inArray(approvalRequests.documentId, [...billIds]),
          ),
        ),
      );
    return rows.flatMap((r) => [r.actorUserId, r.onBehalfOfUserId]);
  }

  /** AD8: whether the requester holds the Founder role in this entity, from the approvals directory. */
  private async holdsFounder(tx: DbTransaction, scope: TxScope, userId: string): Promise<boolean> {
    const probe = WorkflowSpecSchema.parse({
      documentType: PAYMENT_REQUEST_DOCUMENT_TYPE,
      steps: [{ id: 'probe', kind: 'role', role: 'founder', reason: 'role lookup' }],
    });
    const data = await this.approvals.loadDirectory(tx, scope, probe);
    return (data.roleMembers.get('founder') ?? []).includes(userId);
  }

  /**
   * The vendor row (tenant-level) FOR UPDATE, before its bank account is read (VendorBankService's order). Returns its
   * legal name.
   */
  private async lockVendor(tx: DbTransaction, scope: TxScope, vendorId: string): Promise<string> {
    const [row] = await tx
      .select({ id: vendors.id, legalName: vendors.legalName })
      .from(vendors)
      .where(and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, vendorId)))
      .for('update');
    if (row === undefined) throw notFound('Vendor');
    return row.legalName;
  }

  /** Locks a request the caller may act on (`visible`); any other is a 404. */
  private async lockRequest(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    visible: SQL,
  ): Promise<RequestRow> {
    const [row] = await tx
      .select()
      .from(paymentRequests)
      .where(scoped(scope).where(paymentRequests, and(visible, eq(paymentRequests.id, id))))
      .for('update');
    if (row === undefined) throw notFound('Payment request');
    return row;
  }

  private linesOf(tx: DbTransaction, scope: TxScope, requestId: string): Promise<LineRow[]> {
    return tx
      .select()
      .from(paymentRequestLines)
      .where(
        scoped(scope).where(
          paymentRequestLines,
          eq(paymentRequestLines.paymentRequestId, requestId),
        ),
      )
      .orderBy(asc(paymentRequestLines.lineNo));
  }

  /** `visible` narrows the read to the caller's reach (the detail page); a command passes none, having locked it. */
  private async dto(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    visible?: SQL,
  ): Promise<PaymentRequestDto> {
    const [row] = await tx
      .select()
      .from(paymentRequests)
      .where(scoped(scope).where(paymentRequests, and(visible, eq(paymentRequests.id, id))));
    if (row === undefined) throw notFound('Payment request');
    return toDto(row, await this.linesOf(tx, scope, id));
  }
}
