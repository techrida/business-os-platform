// PurchaseOrdersService: list, detail and versions of purchase orders, and issue, amend, short-close and cancel
// (P4 unit P3; AD4, AD7, done checks 2 and 15). Serves the NFRs:
// - "only vetted vendors": issuing needs an `approved` vendor with an active account in the acting entity (409);
// - "money moves only after the right people agree": an amendment that raises the order's total or changes its
//   payment terms goes to the `po_amendment` route and is written only on approval (F1-Q40, replacing AD7's band
//   rule); any other amendment is written at once with an audit row;
// - "history is never rewritten": every issued state is an immutable version row (trigger + revoked privileges);
// - "no double effects" and "no lost updates": every write runs in withIdempotency and locks PO → lines FOR UPDATE,
//   then a conditional UPDATE on the status it read;
// - "one legal entity at a time": every read and write is scoped(); another entity's PO is a 404;
// - "deny by default": the reads are open to issuers and, read-only, to bill and receipt roles on the orders their
//   grant reaches (F1-Q52, po-read-access.ts), and the detail to an approver of an approval about the order
//   (R4f Q1 b); the writes need procurement.po.issue at route level.
// A change of vendor is not an amendment (the body has no vendor field): a draft changes vendor through
// changeVendor() (F1-Q40 a); an issued order is cancelled and raised again (cancelAndRecreate(), one transaction).
import {
  WorkflowSpecSchema,
  canTransitionPo,
  type RecordActivityRow,
  type PoRemainingValue,
  type PoStatus,
  type VendorEmailNotice,
} from '@bos/contracts';
import {
  parties,
  purchaseOrderLines,
  purchaseOrderVersions,
  purchaseOrders,
  purchaseRequests,
  scoped,
  taxCodes,
  vendorAccounts,
  vendorBills,
  vendors,
} from '@bos/db';
import { Inject, Injectable, Optional, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { withTx, type TxScope, READ_ONLY } from '../../../platform/db/tx';
import { searchPage } from '../../../platform/list';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsNotify } from '../../approvals/ports';
import { ApprovalsService } from '../../approvals/requests.service';
import { BILLABLE_PO_STATUSES } from '../../payables/bills/vendor-bill.rules';
import { recordActivity } from '../../vendors/history/record-activity';
import { itemCodesOf, resolveLineItems } from '../line-items';
import { emergencyReviewDue, requestEmergencyReview } from '../receipts/emergency-review';
import { purchaseRequestRef } from '../requests/purchase-requests.service';
import { VendorNoticesService } from '../vendor-notices.service';
import {
  approvesPo,
  assertHoldsPoRead,
  holdsPoRead,
  mayReadPo,
  mayReceivePo,
  poReadWhere,
  requestFactsColumns,
  requestOf,
  type PoRequestFacts,
} from './po-read-access';
import { PO_VENDOR_CHANGE_DOCUMENT_TYPE } from './po-vendor-change.rules';
import {
  applyVendorChange,
  assertNoPendingVendorChange,
  pendingVendorChangeOf,
  proposalOf,
  quotationLinesOf,
  sameApprovedTotal,
  vatWarningFor,
  vendorChangeQuotation,
} from './po-vendor-change.writes';
import { PurchaseOrdersCaller } from './purchase-orders.caller';
import { PurchaseOrderRenderNudge } from './render/purchase-order-render.nudge';
import {
  PO_AMENDMENT_DOCUMENT_TYPE,
  PO_AUDIT_ENTITY,
  amendLines,
  amendmentApprovalReasons,
  remainingValue,
  shortCloseCancelled,
  termsOrNull,
  vendorChangeRefusal,
  versionTotals,
  type AmendPurchaseOrderBody,
  type AmendmentFacts,
  type CancelAndRecreatePurchaseOrderBody,
  type CancelPurchaseOrderBody,
  type ChangePurchaseOrderVendorBody,
  type IssuePurchaseOrderBody,
  type ListPurchaseOrdersQuery,
  type ShortClosePurchaseOrderBody,
} from './purchase-order.rules';
import {
  applyAmendment,
  assertPoNotReferenced,
  assertVerifiedBankAccount,
  conflict,
  insertRecreatedDraft,
  insertVersion,
  linesOf,
  lockPo,
  notFound,
  receivedOf,
  type AmendmentProposal,
  type PoLineRow,
  type PoRow,
} from './purchase-order.writes';

/** Injection token for a test clock; production falls back to the system time. */
export const PURCHASE_ORDERS_CLOCK = Symbol('PURCHASE_ORDERS_CLOCK');

/** Thrown inside the amendment transaction so it rolls back (idempotency claim included). */
class NoEligibleApprover extends Error {
  constructor(readonly reason: string) {
    super('no eligible approver');
  }
}

export interface PurchaseOrderLineDto {
  id: string;
  lineNo: number;
  prLineId: string | null;
  kind: string;
  description: string;
  uom: string;
  orderedQuantity: string;
  cancelledQuantity: string;
  unitPrice: string;
  taxCodeId: string;
  gross: string;
  taxAmount: string;
  lineTotal: string;
  requiresSerials: boolean;
  /** S25: the catalogue item, or null for a free-text line. */
  itemId: string | null;
  /** The item's code. Set by the detail read on a linked line only; absent otherwise. */
  itemCode?: string;
}

export interface PurchaseOrderDto {
  id: string;
  number: string;
  status: PoStatus;
  purchaseRequestId: string;
  rfqId: string | null;
  vendorQuotationId: string | null;
  vendorId: string;
  /** `vendors.legalName`. Set by the list and get routes; the write routes leave it out. */
  vendorName?: string;
  currency: string;
  paymentTermsDays: number;
  advancePercent: string;
  approvedTotal: string;
  fxRate: string;
  approvedTotalNpr: string;
  approvedBand: string;
  currentVersion: number;
  issuedAt: string | null;
  closedReason: string | null;
  /** Terms and conditions; for a draft with none, the default setting it would be issued with. */
  termsText: string | null;
  /** The cancelled order this one replaces (cancel-and-recreate); null otherwise. */
  replacesPoId: string | null;
  /** Detail only: the number of the order it replaces. */
  replacesPoNumber?: string | null;
  /** Detail only: the order that replaced this one, newest first if several. */
  replacedByPoId?: string | null;
  replacedByPoNumber?: string | null;
  /** Detail only: what is still to be received. */
  remaining?: PoRemainingValue;
  version: number;
  /** Set on a draft whose change of vendor waits for approval: it cannot be issued until that is decided. */
  pendingVendorChange?: { approvalRequestId: string; vendorId: string; total: string } | null;
  lines: PurchaseOrderLineDto[];
  /**
   * Detail of a draft with no lines yet: the lines issue will copy from the approved quotation (ids are the
   * quotation's line ids). Read-only; absent otherwise.
   */
  proposedLines?: PurchaseOrderLineDto[];
  /**
   * What the caller may do from this order outside the PO routes, from the caller's live grants (detail only):
   * `enterBill` is payables.bill.enter on the order's purchase request (the check the order's progress read makes
   * for the bill form) on an order a bill can be entered against (BILLABLE_PO_STATUSES); `receive` is the receipts
   * unit's rule (mayReceivePo) on an order that still takes receipts. A read-only reader (F1-Q52) gets false for both
   * unless their own grants allow it.
   */
  can?: { enterBill: boolean; receive: boolean };
  /** The vendor email of the current version (detail only); null for a draft or without vendor notices. */
  emailNotice?: VendorEmailNotice | null;
}

/** A row of the list: the detail without its lines, and always with the vendor's name. */
export type PurchaseOrderListItemDto = Omit<
  PurchaseOrderDto,
  'lines' | 'vendorName' | 'termsText'
> & {
  vendorName: string;
};

export interface PurchaseOrderVersionDto {
  id: string;
  version: number;
  reason: string | null;
  total: string;
  totalNpr: string;
  band: string;
  approvalRequestId: string | null;
  createdBy: string;
  createdAt: string;
  snapshot: unknown;
}

export interface AmendResultDto {
  /** `applied`: version N+1 is written. `pending_approval`: the PO waits in amendment_pending. */
  outcome: 'applied' | 'pending_approval';
  approvalRequestId: string | null;
  purchaseOrder: PurchaseOrderDto;
}

const toLineDto = (l: PoLineRow): PurchaseOrderLineDto => ({
  id: l.id,
  lineNo: l.lineNo,
  prLineId: l.prLineId,
  kind: l.kind,
  description: l.description,
  uom: l.uom,
  orderedQuantity: l.orderedQuantity,
  cancelledQuantity: l.cancelledQuantity,
  unitPrice: l.unitPrice,
  taxCodeId: l.taxCodeId,
  gross: l.gross,
  taxAmount: l.taxAmount,
  lineTotal: l.lineTotal,
  requiresSerials: l.requiresSerials,
  itemId: l.itemId,
});

const toDto = (po: PoRow, lines: readonly PoLineRow[]): PurchaseOrderDto => ({
  id: po.id,
  number: po.number,
  status: po.status,
  purchaseRequestId: po.purchaseRequestId,
  rfqId: po.rfqId,
  vendorQuotationId: po.vendorQuotationId,
  vendorId: po.vendorId,
  currency: po.currency,
  paymentTermsDays: po.paymentTermsDays,
  advancePercent: po.advancePercent,
  approvedTotal: po.approvedTotal,
  fxRate: po.fxRate,
  approvedTotalNpr: po.approvedTotalNpr,
  approvedBand: po.approvedBand,
  currentVersion: po.currentVersion,
  issuedAt: po.issuedAt?.toISOString() ?? null,
  closedReason: po.closedReason,
  termsText: po.termsText,
  replacesPoId: po.replacesPoId,
  version: po.version,
  lines: lines.map(toLineDto),
});

/**
 * May `p` enter a bill against an order in `status` raised from `request`? payables.bill.enter on the purchase
 * request, the record check the order's progress read (the bill form's source) and the bill picker make, so an `own`
 * grant offers Enter bill only on orders from the caller's own requests.
 */
export function mayEnterBill(
  p: Principal,
  status: PoStatus,
  request: Parameters<typeof purchaseRequestRef>[0],
): boolean {
  return (
    p.orgKind === 'staff' &&
    can(p, 'payables.bill.enter', purchaseRequestRef(request)).allowed &&
    (BILLABLE_PO_STATUSES as readonly string[]).includes(status)
  );
}

/** Joins a PO to its party; parties are tenant level, so the join is on (tenantId, id) only. */
const partyOf = (po: typeof purchaseOrders) =>
  and(eq(parties.tenantId, po.tenantId), eq(parties.id, po.vendorId));

/**
 * 409 PO_HAS_BILLS while any vendor bill that is not voided names the order (K3 Q3): cancelling, or cancelling and
 * raising again, would leave a bill pointing at a dead order. The message names the bills so the person can void them.
 */
async function assertNoLiveBills(tx: DbTransaction, scope: TxScope, poId: string): Promise<void> {
  const bills = await tx
    .select({ id: vendorBills.id, number: vendorBills.number })
    .from(vendorBills)
    .where(
      scoped(scope).where(
        vendorBills,
        and(eq(vendorBills.purchaseOrderId, poId), ne(vendorBills.status, 'voided')),
      ),
    )
    .orderBy(asc(vendorBills.number), asc(vendorBills.id));
  if (bills.length === 0) return;
  const names = bills.map((b) => b.number ?? 'an unnumbered draft bill').join(', ');
  throw conflict(
    `Vendor bills still refer to this order (${names}); void them before cancelling it`,
    'PO_HAS_BILLS',
  );
}

@Injectable()
export class PurchaseOrdersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly caller: PurchaseOrdersCaller,
    @Optional()
    @Inject(PURCHASE_ORDERS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
    /** Tells the requester their order was issued (in-app only); absent in tests that do not look. */
    @Optional() private readonly notify?: ApprovalsNotify,
    /** Renders a new version's PDF once its command commits; absent in tests that build the service by hand. */
    @Optional() private readonly renderNudge?: PurchaseOrderRenderNudge,
    // Numbers the draft of cancel-and-recreate. Optional and defaulted so callers that build the service by hand
    // keep working and the module needs no SettingsModule: NumberingService holds no state (as in VendorBillsService).
    @Optional()
    private readonly numbering: NumberingService = new NumberingService(),
    // Last and optional: a hand-built service (the tests) emails no vendor.
    @Optional() private readonly vendorNotices?: VendorNoticesService,
    /** Reads the default terms of a new order; absent (hand-built tests), a draft has no default terms. */
    @Optional() private readonly settings?: SettingsService,
  ) {}

  /** procurement.po_default_terms as stored terms (null when empty or when the service has no settings). */
  private async defaultTerms(scope: TxScope): Promise<string | null> {
    if (this.settings === undefined) return null;
    const value = await this.settings.get(scope, 'procurement.po_default_terms');
    return termsOrNull(typeof value === 'string' ? value : null);
  }

  // ------------------------------------------------------------------------------------------------- reads

  /**
   * One page of the entity's purchase orders, newest first, optionally of some statuses and a search over the number
   * and the vendor name, with the total of all matches. Lines are left to the detail. The id closes the order so
   * two orders created in the same instant never swap between pages.
   */
  async list(
    query: ListPurchaseOrdersQuery,
  ): Promise<{ rows: PurchaseOrderListItemDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    assertHoldsPoRead(principal);
    // A read-only reader (F1-Q52) sees the orders their grant reaches through the purchase request.
    const reach = poReadWhere(principal);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const page = await searchPage(tx, {
          q: query.q,
          columns: [purchaseOrders.number, parties.legalName],
          where: scoped(scope).where(
            purchaseOrders,
            and(
              query.status === undefined || query.status.length === 0
                ? undefined
                : inArray(purchaseOrders.status, query.status),
              reach,
            ),
          ),
          orderBy: [
            desc(purchaseOrders.createdAt),
            desc(purchaseOrders.number),
            desc(purchaseOrders.id),
          ],
          limit: query.limit,
          offset: query.offset,
          rows: (reader, p) =>
            reader
              .select({ po: purchaseOrders, vendorName: parties.legalName })
              .from(purchaseOrders)
              .innerJoin(parties, partyOf(purchaseOrders))
              .innerJoin(purchaseRequests, requestOf(purchaseOrders))
              .where(p.where)
              .orderBy(...p.orderBy)
              .limit(p.limit)
              .offset(p.offset),
          count: async (reader, where) => {
            const [row] = await reader
              .select({ n: sql<number>`count(*)::int` })
              .from(purchaseOrders)
              .innerJoin(parties, partyOf(purchaseOrders))
              .innerJoin(purchaseRequests, requestOf(purchaseOrders))
              .where(where);
            return row?.n ?? 0;
          },
        });
        return {
          rows: page.rows.map((r) => {
            const { lines: _lines, termsText: _terms, ...dto } = toDto(r.po, []);
            return { ...dto, vendorName: r.vendorName };
          }),
          total: page.total,
        };
      },
      READ_ONLY,
    );
  }

  /**
   * 404 outside the acting entity, and for staff whose grant does not reach the order (F1-Q52) unless they approve
   * an approval about it (approvesPo, R4f Q1 b): that opens this detail only, with the `can` flags of their own
   * grants. Staff with no grant and no such approval get a 404 here too, so the answer never says whether the order
   * exists; a portal or inactive caller is still a 403.
   */
  async get(id: string): Promise<PurchaseOrderDto> {
    const { scope, principal } = this.caller.current();
    if (holdsPoRead(principal)) {
      const dto = await this.detail(id, (request) => mayReadPo(principal, request));
      if (dto !== undefined) return dto;
    } else if (principal.status !== 'active' || principal.orgKind !== 'staff') {
      assertHoldsPoRead(principal);
    }
    if (await approvesPo(this.db, scope, principal, id, () => this.approvals.inbox())) {
      const dto = await this.detail(id, () => true);
      if (dto !== undefined) return dto;
    }
    throw notFound();
  }

  async activity(id: string): Promise<RecordActivityRow[]> {
    await this.get(id);
    const { scope } = this.caller.current();
    return recordActivity(this.audit, scope, PO_AUDIT_ENTITY, id);
  }

  /** The detail of order `id` in the acting entity, or undefined when it is not there or `reads` refuses its request. */
  private async detail(
    id: string,
    reads: (request: PoRequestFacts) => boolean,
  ): Promise<PurchaseOrderDto | undefined> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        // The request's owner and department decide who reads the order and the `can` flags; neither is returned.
        const [row] = await tx
          .select({
            po: purchaseOrders,
            vendorName: parties.legalName,
            request: requestFactsColumns,
          })
          .from(purchaseOrders)
          .innerJoin(parties, partyOf(purchaseOrders))
          .innerJoin(purchaseRequests, requestOf(purchaseOrders))
          .where(scoped(scope).where(purchaseOrders, eq(purchaseOrders.id, id)));
        if (row === undefined || !reads(row.request)) return undefined;
        const lines = await linesOf(tx, scope, id, false);
        // A draft from the commitment route has no lines until issue copies them from the approved quotation:
        // show those as the lines it will be issued with, from the same source issue() reads.
        const proposed =
          row.po.status === 'draft' && lines.length === 0
            ? (await quotationLinesOf(tx, scope, row.po)).map(
                ({ quotationLineId, ...l }): PurchaseOrderLineDto => ({
                  ...l,
                  id: quotationLineId,
                  cancelledQuantity: '0.0000',
                }),
              )
            : undefined;
        // Item codes are read here, in the same transaction: catalog_items has the tenant row rule.
        const codes = await itemCodesOf(
          tx,
          scope.tenantId,
          [...lines, ...(proposed ?? [])].flatMap((l) => (l.itemId ? [l.itemId] : [])),
        );
        const withCode = (l: PurchaseOrderLineDto): PurchaseOrderLineDto => {
          const code = l.itemId === null ? undefined : codes.get(l.itemId);
          return code === undefined ? l : { ...l, itemCode: code };
        };
        const received = await receivedOf(tx, scope, id);
        const source = proposed !== undefined ? proposed : lines;
        const remaining = remainingValue(
          row.po.currency,
          source.map((l) => ({
            orderedQuantity: l.orderedQuantity,
            cancelledQuantity: l.cancelledQuantity,
            lineTotal: l.lineTotal,
            receivedQuantity: received.confirmed.get(l.id) ?? '0',
          })),
        );
        const replacesPoId = row.po.replacesPoId;
        const replaces =
          replacesPoId === null
            ? undefined
            : (
                await tx
                  .select({ number: purchaseOrders.number })
                  .from(purchaseOrders)
                  .where(scoped(scope).where(purchaseOrders, eq(purchaseOrders.id, replacesPoId)))
              )[0];
        const [replacedBy] = await tx
          .select({ id: purchaseOrders.id, number: purchaseOrders.number })
          .from(purchaseOrders)
          .where(scoped(scope).where(purchaseOrders, eq(purchaseOrders.replacesPoId, id)))
          .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrders.id))
          .limit(1);
        const termsText =
          row.po.status === 'draft' && row.po.termsText === null
            ? await this.defaultTerms(scope)
            : row.po.termsText;
        const base = toDto(row.po, lines);
        return {
          ...base,
          lines: base.lines.map(withCode),
          termsText,
          replacesPoNumber: replaces?.number ?? null,
          replacedByPoId: replacedBy?.id ?? null,
          replacedByPoNumber: replacedBy?.number ?? null,
          remaining,
          vendorName: row.vendorName,
          ...(proposed !== undefined ? { proposedLines: proposed.map(withCode) } : {}),
          ...(row.po.status === 'draft'
            ? { pendingVendorChange: await pendingVendorChangeOf(tx, scope, id) }
            : {}),
          can: {
            enterBill: mayEnterBill(principal, row.po.status, row.request),
            receive: mayReceivePo(
              principal,
              row.po.status,
              row.request,
              lines.some((l) => l.kind === 'service'),
            ),
          },
          emailNotice:
            row.po.status === 'draft' || this.vendorNotices === undefined
              ? null
              : await this.vendorNotices.purchaseOrderNotice(tx, scope, id, row.po.currentVersion),
        };
      },
      READ_ONLY,
    );
  }

  /** Every issued version, oldest first. 404 outside the acting entity, and where get() is a 404. */
  async versions(id: string): Promise<PurchaseOrderVersionDto[]> {
    const { scope, actor, principal } = this.caller.current();
    assertHoldsPoRead(principal);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [po] = await tx
          .select({ id: purchaseOrders.id, request: requestFactsColumns })
          .from(purchaseOrders)
          .innerJoin(purchaseRequests, requestOf(purchaseOrders))
          .where(scoped(scope).where(purchaseOrders, eq(purchaseOrders.id, id)));
        if (po === undefined || !mayReadPo(principal, po.request)) throw notFound();
        const rows = await tx
          .select()
          .from(purchaseOrderVersions)
          .where(
            scoped(scope).where(
              purchaseOrderVersions,
              eq(purchaseOrderVersions.purchaseOrderId, id),
            ),
          )
          .orderBy(asc(purchaseOrderVersions.version));
        return rows.map((v) => ({
          id: v.id,
          version: v.version,
          reason: v.reason,
          total: v.total,
          totalNpr: v.totalNpr,
          band: v.band,
          approvalRequestId: v.approvalRequestId,
          createdBy: v.createdBy,
          createdAt: v.createdAt.toISOString(),
          snapshot: v.snapshot,
        }));
      },
      READ_ONLY,
    );
  }

  // ------------------------------------------------------------------------------------------------- issue

  /**
   * Issues a draft PO: 409 VENDOR_NOT_APPROVED unless the vendor is `approved`, 409 VENDOR_NOT_IN_ENTITY unless
   * its account in the entity is active, 409 unless a draft. The draft keeps the number P2 gave it (number is NOT
   * NULL, so a draft always has one). A draft from the commitment route has no lines yet: they are copied from the
   * recommended quotation. Writes version 1, moves the request approved → po_issued. With `expectedVersion`, 409
   * PO_CHANGED when the order's version moved since the caller read it (a vendor change by another buyer), checked
   * under the lock before anything else.
   */
  async issue(
    id: string,
    idempotencyKey: string,
    body: IssuePurchaseOrderBody = {},
  ): Promise<PurchaseOrderDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    const { expectedVersion, termsText: bodyTerms } = body;
    const issued = await withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'procurement.po.issue',
          key: idempotencyKey,
          // Exactly `{ id }` without a version, so a replay of a call made before the field existed still matches.
          body: {
            id,
            ...(expectedVersion === undefined ? {} : { expectedVersion }),
            ...(bodyTerms === undefined ? {} : { termsText: bodyTerms }),
          },
        },
        async () => {
          const po = await lockPo(tx, scope, id);
          if (expectedVersion !== undefined && expectedVersion !== po.version)
            throw conflict(
              'This purchase order changed since you opened it. Reload and try again.',
              'PO_CHANGED',
            );
          if (po.status !== 'draft')
            throw conflict(`A ${po.status} purchase order cannot be issued`);
          const termsText =
            bodyTerms !== undefined
              ? termsOrNull(bodyTerms)
              : (po.termsText ?? (await this.defaultTerms(scope)));
          await assertNoPendingVendorChange(tx, scope, id);
          await this.assertVendorIssuable(tx, scope, po.vendorId);
          let lines = await linesOf(tx, scope, id, true);
          if (lines.length === 0) lines = await this.copyQuotationLines(tx, scope, po, now);
          if (lines.length === 0)
            throw conflict('The purchase order has no lines', 'PO_HAS_NO_LINES');
          const totals = versionTotals(
            lines.map((l) => l.lineTotal),
            po.fxRate,
          );
          const [row] = await tx
            .update(purchaseOrders)
            .set({
              status: 'issued',
              issuedAt: now,
              issuedBy: principal.userId,
              currentVersion: 1,
              termsText,
              version: sql`${purchaseOrders.version} + 1`,
              updatedAt: now,
            })
            .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.status, 'draft')))
            .returning();
          if (row === undefined) throw conflict('The purchase order changed while it was issued');
          await insertVersion(tx, scope, {
            po: row,
            lines,
            version: 1,
            reason: null,
            ...totals,
            approvalRequestId: null,
            createdBy: principal.userId,
          });
          await tx
            .update(purchaseRequests)
            .set({
              status: 'po_issued',
              version: sql`${purchaseRequests.version} + 1`,
              updatedAt: now,
            })
            .where(
              scoped(scope).where(
                purchaseRequests,
                and(
                  eq(purchaseRequests.id, po.purchaseRequestId),
                  eq(purchaseRequests.status, 'approved'),
                ),
              ),
            );
          await this.audit.record(tx, {
            action: 'procurement.po.issued',
            entityType: PO_AUDIT_ENTITY,
            entityId: id,
            before: { status: 'draft' },
            after: { status: 'issued', version: 1, ...totals, hasTerms: termsText !== null },
          });
          await this.notifyRequester(tx, scope, row, principal.userId);
          await this.vendorNotices?.purchaseOrderVersion(tx, scope, row, totals.total);
          return { status: 200, response: toDto(row, lines) };
        },
      );
      return done.response;
    });
    // After the commit, so the worker sees version 1: render its PDF now rather than on the next sweep.
    await this.renderNudge?.nudge(scope, issued.id, issued.currentVersion);
    return issued;
  }

  // ------------------------------------------------------------------------------------------- change vendor

  /**
   * Changes the vendor of a draft PO (F1-Q40 a; K3 Q1 b, Q2). The new vendor must have its OWN quotation on the
   * order's RFQ: its lines, prices, rate and total replace the old vendor's. 409 PO_VENDOR_CHANGE_NOT_DRAFT ("Cancel
   * this order and create a new one") unless a draft, 409 PO_VENDOR_UNCHANGED for the same vendor, 409 PO_REFERENCED
   * when a payment request, bill or portal bill submission names the draft, 409 PO_VENDOR_CHANGE_PENDING while an
   * earlier change waits for approval, 409 PO_VENDOR_CHANGE_NO_RFQ for a draft with no RFQ link ("create a new
   * purchase order"), 409 PO_VENDOR_NO_QUOTATION when the new vendor quoted nothing on that RFQ, for the new vendor
   * the issue checks (VENDOR_NOT_APPROVED, VENDOR_NOT_IN_ENTITY), 409 VENDOR_NO_VERIFIED_BANK_ACCOUNT and 409
   * VENDOR_CURRENCY_NOT_SUPPORTED (its quotation or verified bank account is not in the order's currency). When the
   * order carries VAT and the vendor is not VAT registered, 409 VENDOR_NOT_VAT_REGISTERED until the body has
   * `acknowledgeVatWarning: true`: a warning, not a block. A quotation total equal to the approved total is
   * written at once; a different one is submitted to the po_vendor_change route (the commitment route again, on the
   * new total, 422 NO_ELIGIBLE_APPROVER writing nothing when it cannot be staffed) and the order stays as it is,
   * with `pendingVendorChange` set and issue refused, until the decision.
   */
  async changeVendor(
    id: string,
    body: ChangePurchaseOrderVendorBody,
    idempotencyKey: string,
  ): Promise<PurchaseOrderDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    const acknowledged = body.acknowledgeVatWarning === true;
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency<PurchaseOrderDto>(
          tx,
          {
            command: 'procurement.po.change_vendor',
            key: idempotencyKey,
            body: acknowledged
              ? { id, vendorId: body.vendorId, acknowledgeVatWarning: true }
              : { id, vendorId: body.vendorId },
          },
          async () => {
            const po = await lockPo(tx, scope, id);
            const refusal = vendorChangeRefusal({
              status: po.status,
              vendorId: po.vendorId,
              nextVendorId: body.vendorId,
            });
            if (refusal !== null) throw conflict(refusal.message, refusal.code);
            await assertPoNotReferenced(tx, scope, id);
            await assertNoPendingVendorChange(tx, scope, id);
            await this.assertVendorIssuable(tx, scope, body.vendorId);
            await assertVerifiedBankAccount(tx, scope, body.vendorId);
            const quote = await vendorChangeQuotation(tx, scope, po, body.vendorId);
            if (!acknowledged && (await vatWarningFor(tx, scope, quote, body.vendorId))) {
              throw conflict(
                'This order carries VAT and the new vendor is not VAT registered, so the VAT cannot be claimed back. Confirm to go on.',
                'VENDOR_NOT_VAT_REGISTERED',
              );
            }
            if (sameApprovedTotal(po, quote)) {
              const { row, lines } = await applyVendorChange(tx, scope, this.audit, po, quote, {
                now,
                approvalRequestId: null,
                expectedVersion: po.version,
                vatWarningAcknowledged: acknowledged,
              });
              return { status: 200, response: toDto(row, lines) };
            }
            // A different total: the order stays as it is and the change goes through the commitment route again.
            const [vendor] = await tx
              .select({ legalName: parties.legalName })
              .from(parties)
              .where(and(eq(parties.tenantId, scope.tenantId), eq(parties.id, body.vendorId)));
            const [pr] = await tx
              .select({ requesterUserId: purchaseRequests.requesterUserId })
              .from(purchaseRequests)
              .where(
                scoped(scope).where(
                  purchaseRequests,
                  eq(purchaseRequests.id, po.purchaseRequestId),
                ),
              );
            const proposal = proposalOf(po, quote, vendor?.legalName ?? null, acknowledged);
            const request = await this.approvals.submit(tx, {
              documentType: PO_VENDOR_CHANGE_DOCUMENT_TYPE,
              documentId: randomUUID(),
              documentNumber: `${po.number} vendor change`,
              title: `Change of vendor on ${po.number}`,
              snapshot: {
                purchaseOrderNumber: po.number,
                vendorChange: proposal,
              },
              facts: {
                amountNpr: quote.totalNpr,
                requesterIsFounder: await this.holdsRole(
                  tx,
                  scope,
                  pr?.requesterUserId ?? principal.userId,
                  'founder',
                ),
              },
              requesterUserId: principal.userId,
              submittedByUserId: principal.userId,
              sodUserIds: [...new Set([principal.userId, pr?.requesterUserId ?? principal.userId])],
            });
            if (request.status === 'blocked') throw new NoEligibleApprover('No eligible approver');
            await this.audit.record(tx, {
              action: 'procurement.po.vendor_change_submitted',
              entityType: PO_AUDIT_ENTITY,
              entityId: id,
              before: { vendorId: po.vendorId, approvedTotal: po.approvedTotal },
              after: {
                vendorId: body.vendorId,
                total: quote.total,
                approvalRequestId: request.requestId,
              },
            });
            return {
              status: 200,
              response: {
                ...toDto(po, await linesOf(tx, scope, id, false)),
                pendingVendorChange: {
                  approvalRequestId: request.requestId,
                  vendorId: body.vendorId,
                  total: quote.total,
                },
              },
            };
          },
        );
        return done.response;
      });
    } catch (error) {
      if (!(error instanceof NoEligibleApprover)) throw error;
      throw new UnprocessableEntityException({
        code: 'NO_ELIGIBLE_APPROVER',
        message: `This vendor change cannot be submitted: ${error.reason}`,
      });
    }
  }

  /**
   * An in-app notice to the purchase request's requester that its order was issued (U18 #4), so they know there is
   * an order to receive a service against. In the issue transaction; one notice per order (dedupeKey). Not sent
   * when the requester issued it themselves.
   */
  private async notifyRequester(
    tx: DbTransaction,
    scope: TxScope,
    po: PoRow,
    issuedBy: string,
  ): Promise<void> {
    if (this.notify === undefined) return;
    const [pr] = await tx
      .select({
        requesterUserId: purchaseRequests.requesterUserId,
        number: purchaseRequests.number,
      })
      .from(purchaseRequests)
      .where(scoped(scope).where(purchaseRequests, eq(purchaseRequests.id, po.purchaseRequestId)))
      .limit(1);
    if (pr === undefined || pr.requesterUserId === issuedBy) return;
    const request = pr.number ?? 'your purchase request';
    await this.notify.notifyUser(tx, {
      userId: pr.requesterUserId,
      title: `Purchase order ${po.number} issued`,
      body: `Purchase order ${po.number} was issued for ${request}.`,
      link: `/procurement/requests/${po.purchaseRequestId}`,
      dedupeKey: `purchase_order:${po.id}:issued`,
    });
  }

  // ------------------------------------------------------------------------------------------------- amend

  /**
   * Amends an issued, partially or fully received PO (F1-Q39, F1-Q40). The amended grand total incl. VAT above the
   * order's current total, or a change of payment terms or of the terms and conditions, sends it to the `po_amendment` route (facts amountNpr,
   * approvedBand, requesterIsFounder; the amender is excluded by SoD) and the PO waits in amendment_pending until
   * the decision; any other change is version N+1 now, with an audit row. 422 PO_AMENDMENT_INVALID for a line of
   * another PO, a change of nothing or a quantity below received plus cancelled; 422 NO_ELIGIBLE_APPROVER (nothing
   * written) when the route cannot be staffed.
   */
  async amend(
    id: string,
    body: AmendPurchaseOrderBody,
    idempotencyKey: string,
  ): Promise<AmendResultDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    let amended: AmendResultDto;
    try {
      amended = await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency<AmendResultDto>(
          tx,
          { command: 'procurement.po.amend', key: idempotencyKey, body: { id, ...body } },
          async () => {
            const po = await lockPo(tx, scope, id);
            if (!canTransitionPo(po.status, 'amendment_pending')) {
              throw conflict(`A ${po.status} purchase order cannot be amended`);
            }
            const lines = await linesOf(tx, scope, id, true);
            const received = await receivedOf(tx, scope, id);
            const rates = await this.ratesOf(
              tx,
              scope,
              lines.map((l) => l.taxCodeId),
            );
            // The new items an amendment names have to exist, be bought and fit the line's kind before any write.
            const byLine = new Map(lines.map((l) => [l.id, l]));
            const wanted = body.lines.flatMap((c) => {
              const l = byLine.get(c.poLineId);
              return c.itemId && l && c.itemId !== l.itemId
                ? [{ itemId: c.itemId, kind: l.kind }]
                : [];
            });
            // `wanted` holds only an item its own line does not already name, so each is a new choice on that line:
            // an id a sibling line holds never makes it the line's old item (S25 ruling).
            const items = await resolveLineItems(tx, scope.tenantId, wanted, new Set<string>());
            const verdict = amendLines(
              lines.map((l) => ({
                id: l.id,
                kind: l.kind,
                orderedQuantity: l.orderedQuantity,
                cancelledQuantity: l.cancelledQuantity,
                unitPrice: l.unitPrice,
                taxCodeId: l.taxCodeId,
                receivedQuantity: received.all.get(l.id) ?? '0',
                itemId: l.itemId,
                requiresSerials: l.requiresSerials,
              })),
              body.lines,
              (taxCodeId) => rates.get(taxCodeId) ?? 0,
              (itemId) => items.get(itemId)?.tracking === 'serial',
            );
            if (!verdict.ok) {
              throw new UnprocessableEntityException({
                code: 'PO_AMENDMENT_INVALID',
                message: verdict.message,
              });
            }
            const paymentTermsDays = body.paymentTermsDays ?? po.paymentTermsDays;
            const nextTermsText =
              body.termsText === undefined ? po.termsText : termsOrNull(body.termsText);
            if (
              !verdict.changed &&
              paymentTermsDays === po.paymentTermsDays &&
              nextTermsText === po.termsText
            ) {
              throw new UnprocessableEntityException({
                code: 'PO_AMENDMENT_INVALID',
                message:
                  'The amendment changes no quantity, price, item, the payment terms or the terms and conditions',
              });
            }
            const totals = versionTotals(
              verdict.lines.map((l) => l.lineTotal),
              po.fxRate,
            );
            const proposal: AmendmentProposal = {
              purchaseOrderId: id,
              purchaseOrderNumber: po.number,
              fromVersion: po.currentVersion,
              reason: body.reason,
              paymentTermsDays,
              termsText: nextTermsText,
              currency: po.currency,
              lines: verdict.lines,
              ...totals,
            };
            const approvalReasons = amendmentApprovalReasons({
              currentTotal: versionTotals(
                lines.map((l) => l.lineTotal),
                po.fxRate,
              ).total,
              nextTotal: totals.total,
              currentTermsDays: po.paymentTermsDays,
              nextTermsDays: paymentTermsDays,
              currentTermsText: po.termsText,
              nextTermsText,
            });

            if (approvalReasons.length === 0) {
              const row = await applyAmendment(
                tx,
                scope,
                { audit: this.audit, approvals: this.approvals, vendorNotices: this.vendorNotices },
                po,
                proposal,
                {
                  approvalRequestId: null,
                  createdBy: principal.userId,
                  amendedBy: principal.userId,
                  now,
                },
              );
              return {
                status: 200,
                response: {
                  outcome: 'applied' as const,
                  approvalRequestId: null,
                  purchaseOrder: toDto(row, await linesOf(tx, scope, id, false)),
                },
              };
            }

            const facts: AmendmentFacts = {
              amountNpr: totals.totalNpr,
              approvedBand: po.approvedBand,
              requesterIsFounder: await this.holdsRole(tx, scope, principal.userId, 'founder'),
            };
            const amendmentId = randomUUID();
            const nextVersion = po.currentVersion + 1;
            // The vendor is frozen by id and name with the order's number, so the approver reads them as names.
            const [vendor] = await tx
              .select({ legalName: parties.legalName })
              .from(parties)
              .where(and(eq(parties.tenantId, po.tenantId), eq(parties.id, po.vendorId)));
            const request = await this.approvals.submit(tx, {
              documentType: PO_AMENDMENT_DOCUMENT_TYPE,
              documentId: amendmentId,
              documentNumber: `${po.number} v${nextVersion}`,
              title: `Amendment of ${po.number} to version ${nextVersion}`,
              snapshot: {
                purchaseOrderNumber: po.number,
                vendorPartyId: po.vendorId,
                vendorName: vendor?.legalName ?? null,
                amendment: proposal,
                before: {
                  version: po.currentVersion,
                  approvedTotal: po.approvedTotal,
                  approvedTotalNpr: po.approvedTotalNpr,
                  approvedBand: po.approvedBand,
                  paymentTermsDays: po.paymentTermsDays,
                  termsText: po.termsText,
                },
                approvalReasons,
              },
              facts,
              requesterUserId: principal.userId,
              submittedByUserId: principal.userId,
              sodUserIds: [principal.userId],
            });
            if (request.status === 'blocked') throw new NoEligibleApprover('No eligible approver');
            const [row] = await tx
              .update(purchaseOrders)
              .set({
                status: 'amendment_pending',
                version: sql`${purchaseOrders.version} + 1`,
                updatedAt: now,
              })
              .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.status, po.status)))
              .returning();
            if (row === undefined)
              throw conflict('The purchase order changed while it was amended');
            await this.audit.record(tx, {
              action: 'procurement.po.amendment_submitted',
              entityType: PO_AUDIT_ENTITY,
              entityId: id,
              before: { status: po.status, approvedBand: po.approvedBand },
              after: {
                status: 'amendment_pending',
                approvalRequestId: request.requestId,
                amendmentId,
                totalNpr: totals.totalNpr,
                band: totals.band,
                paymentTermsDays,
                approvalReasons,
                termsChanged: nextTermsText !== po.termsText,
              },
            });
            return {
              status: 200,
              response: {
                outcome: 'pending_approval' as const,
                approvalRequestId: request.requestId,
                purchaseOrder: toDto(row, lines),
              },
            };
          },
        );
        return done.response;
      });
    } catch (error) {
      if (!(error instanceof NoEligibleApprover)) throw error;
      throw new UnprocessableEntityException({
        code: 'NO_ELIGIBLE_APPROVER',
        message: `This amendment cannot be submitted: ${error.reason}`,
      });
    }
    // An amendment applied at once made a new version: render it now. One that waits for approval renders when the
    // approval commits (PoAmendmentSubject.afterDecided).
    if (amended.outcome === 'applied') {
      await this.renderNudge?.nudge(scope, id, amended.purchaseOrder.currentVersion);
    }
    return amended;
  }

  // ------------------------------------------------------------------------------------------------- close

  /**
   * Short-closes a partially received PO: each line's open remainder becomes cancelled_quantity, the PO becomes
   * short_closed with the reason. 409 unless partially received, or while a draft receipt is open on it.
   */
  async shortClose(
    id: string,
    body: ShortClosePurchaseOrderBody,
    idempotencyKey: string,
  ): Promise<PurchaseOrderDto> {
    return this.close(id, body.reason, idempotencyKey, 'short_closed');
  }

  /**
   * Cancels an issued PO on which nothing was received (no non-discarded receipt line): every line is
   * cancelled in full. 409 PO_HAS_RECEIPTS otherwise, 409 unless issued.
   */
  async cancel(
    id: string,
    body: CancelPurchaseOrderBody,
    idempotencyKey: string,
  ): Promise<PurchaseOrderDto> {
    return this.close(id, body.reason, idempotencyKey, 'cancelled');
  }

  /**
   * Cancels an issued PO (exactly cancel()'s rules and audit row) and raises a new draft from it in the same
   * transaction: same request, RFQ, quotation, vendor, terms, approved total, rate and band, the same lines with their
   * ordered quantities and nothing cancelled, a new number, created by the caller. The cancel runs first, so the
   * one-live-PO-per-quotation index admits the clone; any failure rolls back both. 409 unless issued, 409
   * PO_HAS_RECEIPTS once anything was received. The request stays po_issued (the first issue moved it there and a
   * cancel leaves it), so issuing the clone later writes its version 1 and leaves the request as it is.
   */
  async cancelAndRecreate(
    id: string,
    body: CancelAndRecreatePurchaseOrderBody,
    idempotencyKey: string,
  ): Promise<PurchaseOrderDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'procurement.po.cancel_and_recreate',
          key: idempotencyKey,
          body: { id, reason: body.reason },
        },
        async () => {
          const closed = await this.closeInTx(
            tx,
            scope,
            principal,
            id,
            body.reason,
            'cancelled',
            now,
          );
          const recreated = await insertRecreatedDraft(
            tx,
            scope,
            this.numbering,
            closed.row,
            closed.lines,
            principal.userId,
            now,
          );
          await this.audit.record(tx, {
            action: 'procurement.po.recreated',
            entityType: PO_AUDIT_ENTITY,
            entityId: recreated.po.id,
            before: { from: id, number: closed.row.number },
            after: {
              status: recreated.po.status,
              number: recreated.po.number,
              lines: recreated.lines.length,
              approvedTotal: recreated.po.approvedTotal,
              replacesPoId: id,
            },
          });
          return { status: 200, response: toDto(recreated.po, recreated.lines) };
        },
      );
      return done.response;
    });
  }

  private async close(
    id: string,
    reason: string,
    idempotencyKey: string,
    to: 'short_closed' | 'cancelled',
  ): Promise<PurchaseOrderDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    const command = to === 'cancelled' ? 'procurement.po.cancel' : 'procurement.po.short_close';
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key: idempotencyKey, body: { id, reason } },
        async () => {
          const { row, lines } = await this.closeInTx(tx, scope, principal, id, reason, to, now);
          return { status: 200, response: toDto(row, lines) };
        },
      );
      return done.response;
    });
  }

  /**
   * The close step inside the caller's transaction (shared by short-close, cancel and cancel-and-recreate): locks the
   * PO and its lines, refuses what the status or the receipts forbid, writes the cancelled quantities, the status and
   * the reason, the audit row and (short-close) the emergency review. Returns the closed row and its lines as they
   * now stand, in line order.
   */
  private async closeInTx(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
    reason: string,
    to: 'short_closed' | 'cancelled',
    now: Date,
  ): Promise<{ row: PoRow; lines: PoLineRow[] }> {
    const po = await lockPo(tx, scope, id);
    if (!canTransitionPo(po.status, to)) {
      throw conflict(`A ${po.status} purchase order cannot be ${to.replace('_', '-')}`);
    }
    const lines = await linesOf(tx, scope, id, true);
    const received = await receivedOf(tx, scope, id);
    let cancelled: { id: string; cancelledQuantity: string }[];
    if (to === 'cancelled') {
      if (received.any) {
        throw conflict('Goods or services were received on this order', 'PO_HAS_RECEIPTS');
      }
      await assertNoLiveBills(tx, scope, id);
      cancelled = lines.map((l) => ({ id: l.id, cancelledQuantity: l.orderedQuantity }));
    } else {
      if (received.hasDraft) {
        throw conflict('A draft receipt is open on this order; confirm or discard it first');
      }
      cancelled = shortCloseCancelled(
        lines.map((l) => ({
          id: l.id,
          orderedQuantity: l.orderedQuantity,
          receivedQuantity: received.all.get(l.id) ?? '0',
        })),
      );
    }
    for (const c of cancelled) {
      await tx
        .update(purchaseOrderLines)
        .set({ cancelledQuantity: c.cancelledQuantity, updatedAt: now })
        .where(
          scoped(scope).where(
            purchaseOrderLines,
            and(eq(purchaseOrderLines.id, c.id), eq(purchaseOrderLines.purchaseOrderId, id)),
          ),
        );
    }
    const [row] = await tx
      .update(purchaseOrders)
      .set({
        status: to,
        closedReason: reason,
        version: sql`${purchaseOrders.version} + 1`,
        updatedAt: now,
      })
      .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.status, po.status)))
      .returning();
    if (row === undefined) throw conflict('The purchase order changed while it was closed');
    await this.audit.record(tx, {
      action: to === 'cancelled' ? 'procurement.po.cancelled' : 'procurement.po.short_closed',
      entityType: PO_AUDIT_ENTITY,
      entityId: id,
      before: { status: po.status },
      after: { status: to, reason, cancelled },
    });
    // A short-close ends the receiving of the order: an emergency purchase is now reviewed (F1-Q41).
    if (emergencyReviewDue(po.status, to)) {
      await requestEmergencyReview(
        tx,
        scope,
        { approvals: this.approvals, audit: this.audit },
        row,
        principal.userId,
      );
    }
    return { row, lines: await linesOf(tx, scope, id, false) };
  }

  // ------------------------------------------------------------------------------------------------- helpers

  /** 409 unless the vendor is `approved` and has an active account in the acting entity. */
  private async assertVendorIssuable(
    tx: DbTransaction,
    scope: TxScope,
    vendorId: string,
  ): Promise<void> {
    const [vendor] = await tx
      .select({ status: vendors.status })
      .from(vendors)
      .where(and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, vendorId)));
    if (vendor?.status !== 'approved') {
      throw conflict(
        `The vendor is ${vendor?.status ?? 'missing'}; only an approved vendor takes a purchase order`,
        'VENDOR_NOT_APPROVED',
      );
    }
    const [account] = await tx
      .select({ active: vendorAccounts.active })
      .from(vendorAccounts)
      .where(scoped(scope).where(vendorAccounts, eq(vendorAccounts.vendorId, vendorId)));
    if (account?.active !== true) {
      throw conflict('The vendor has no active account in this entity', 'VENDOR_NOT_IN_ENTITY');
    }
  }

  /** The lines of a commitment draft, from its quotation: price and tax from the quote, text from the request. */
  private async copyQuotationLines(
    tx: DbTransaction,
    scope: TxScope,
    po: PoRow,
    now: Date,
  ): Promise<PoLineRow[]> {
    const lines = await quotationLinesOf(tx, scope, po);
    if (lines.length === 0) return [];
    return tx
      .insert(purchaseOrderLines)
      .values(
        lines.map(({ quotationLineId: _q, ...l }) => ({
          ...scope,
          ...l,
          purchaseOrderId: po.id,
          purchaseRequestId: po.purchaseRequestId,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .returning();
  }

  private async ratesOf(
    tx: DbTransaction,
    scope: TxScope,
    ids: string[],
  ): Promise<Map<string, number>> {
    const rows = await tx
      .select({ id: taxCodes.id, rateBp: taxCodes.rateBp })
      .from(taxCodes)
      .where(and(eq(taxCodes.tenantId, scope.tenantId), inArray(taxCodes.id, [...new Set(ids)])));
    return new Map(rows.map((r) => [r.id, r.rateBp]));
  }

  /** Whether the user holds `role` in the acting entity, read from the engine's own directory. */
  private async holdsRole(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
    role: 'founder',
  ): Promise<boolean> {
    const probe = WorkflowSpecSchema.parse({
      documentType: PO_AMENDMENT_DOCUMENT_TYPE,
      steps: [{ id: 'probe', kind: 'role', role, reason: 'role lookup' }],
    });
    const data = await this.approvals.loadDirectory(tx, scope, probe);
    return (data.roleMembers.get(role) ?? []).includes(userId);
  }
}
