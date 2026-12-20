// Purchase order acknowledgement (unit S07): the vendor's answer to the current version of its order, from the portal
// or recorded by staff with a proof file, and the state staff and the vendor read back. An answer never changes the
// order or its receipts (LD-15); "cannot fulfil" only tells the issuer.
import {
  PoAcknowledgementViewSchema,
  vendorPortalCapability,
  type AcknowledgePurchaseOrderBody,
  type PoAcknowledgementState,
  type PoAcknowledgementView,
  type PoStatus,
  type RecordPoAcknowledgementBody,
  type VendorPortalPoAcknowledgement,
} from '@bos/contracts';
import {
  documents,
  documentVersions,
  notifications,
  parties,
  purchaseOrderAcknowledgements,
  purchaseOrders,
  purchaseOrderVersions,
  purchaseRequests,
  users,
  vendors,
} from '@bos/db';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../../platform/db/db.module';
import { withIdempotency } from '../../../../platform/db/idempotency';
import {
  type Actor,
  READ_ONLY,
  systemActor,
  withTx,
  type TxScope,
} from '../../../../platform/db/tx';
import {
  assertNotInfected,
  newestNonRejected,
} from '../../../../platform/documents/documents.service';
import { EventsService } from '../../../../platform/events/events.service';
import { NotifyService } from '../../../../platform/notify/notify.service';
import { ApprovalsService } from '../../../approvals/requests.service';
import { assertVendorCapability, assertVendorCaller } from '../../../portal/vendor-portal.caller';
import type { InboxCaller } from '../../../portal-vendor/inbox/portal-vendor-inbox.service';
import {
  approvesPo,
  assertHoldsPoRead,
  holdsPoRead,
  mayReadPo,
  type PoRequestFacts,
  requestFactsColumns,
  requestOf,
} from '../po-read-access';
import { PO_AUDIT_ENTITY } from '../purchase-order.rules';
import { PurchaseOrdersCaller } from '../purchase-orders.caller';
import {
  ACKNOWLEDGEABLE_PO_STATUSES,
  ALREADY_ANSWERED_MESSAGE,
  cannotFulfilDedupeKey,
  NOT_ANSWERABLE_MESSAGE,
  PO_ACK_OWNER_TYPE,
  PROOF_MISSING_MESSAGE,
  PROOF_NOT_CLEAN_MESSAGE,
  reminderDedupeKey,
  stateOf,
  toVendorAcknowledgement,
  VERSION_SUPERSEDED_MESSAGE,
} from './po-acknowledgement.rules';

/** The systemActor name of the read transactions; nothing is written in them. */
const READ_ACTOR = 'purchase-order-ack-read';

const ONE_VERSION_UNIQUE = 'purchase_order_acknowledgements_tenant_org_po_version_unique';

const staffNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Purchase order not found' });
const conflict = (code: string, message: string) => new ConflictException({ code, message });

interface LockedPo {
  id: string;
  number: string;
  status: PoStatus;
  currentVersion: number;
  vendorId: string;
}

type AnsweredBy =
  | { kind: 'vendor'; userId: string }
  | { kind: 'staff'; userId: string; evidenceDocumentId: string };

const isOneVersionClash = (error: unknown): boolean => {
  const pg = (error as { cause?: { code?: string; constraint?: string } }).cause ?? error;
  const e = pg as { code?: string; constraint?: string };
  return e.code === '23505' && e.constraint === ONE_VERSION_UNIQUE;
};

@Injectable()
export class PoAcknowledgementService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly caller: PurchaseOrdersCaller,
    /** For approvesPo: a pending approval about the order opens its acknowledgement, as it opens the PO detail. */
    @Inject(ApprovalsService)
    private readonly approvals: { inbox(): Promise<readonly { requestId: string }[]> },
    // Optional and defaulted: a hand-built service (the tests) still publishes. EventsService holds no state.
    @Optional() private readonly events: EventsService = new EventsService(),
  ) {}

  /** The current version's answer, read in its own read-only transaction. Callers authorize first. */
  stateFor(scope: TxScope, purchaseOrderId: string): Promise<PoAcknowledgementView> {
    return withTx(
      this.db,
      scope,
      systemActor(READ_ACTOR),
      (tx) => this.stateIn(tx, scope, purchaseOrderId),
      READ_ONLY,
    );
  }

  /** The state of each PO's current version, one query (the vendor list). */
  async statesFor(
    tenantId: string,
    orders: readonly { id: string; organizationId: string; currentVersion: number }[],
  ): Promise<Map<string, PoAcknowledgementState>> {
    const states = new Map<string, PoAcknowledgementState>();
    const [first] = orders;
    if (first === undefined) return states;
    const rows = await withTx(
      this.db,
      { tenantId, organizationId: first.organizationId },
      systemActor(READ_ACTOR),
      async (tx) =>
        // No organization filter: the vendor's orders may sit in several entities.
        await tx
          .select({
            purchaseOrderId: purchaseOrderAcknowledgements.purchaseOrderId,
            organizationId: purchaseOrderAcknowledgements.organizationId,
            versionNo: purchaseOrderAcknowledgements.versionNo,
            decision: purchaseOrderAcknowledgements.decision,
          })
          .from(purchaseOrderAcknowledgements)
          .where(
            and(
              eq(purchaseOrderAcknowledgements.tenantId, tenantId),
              inArray(
                purchaseOrderAcknowledgements.purchaseOrderId,
                orders.map((o) => o.id),
              ),
            ),
          ),
      READ_ONLY,
    );
    for (const o of orders) {
      const row = rows.find(
        (r) =>
          r.purchaseOrderId === o.id &&
          r.organizationId === o.organizationId &&
          r.versionNo === o.currentVersion,
      );
      states.set(o.id, stateOf(row));
    }
    return states;
  }

  /**
   * GET for staff: exactly the PO detail's read rule (PurchaseOrdersService.get). A PO read grant that reaches the
   * order, or an approval about it (approvesPo); otherwise 404, so nobody sees the note, names or proof id of an order
   * they cannot open. A portal or inactive caller without a PO read grant is a 403, as on the PO detail.
   */
  async getForStaff(purchaseOrderId: string): Promise<PoAcknowledgementView> {
    const { scope, actor, principal } = this.caller.current();
    if (holdsPoRead(principal)) {
      const view = await this.stateIfReadable(scope, actor, purchaseOrderId, (facts) =>
        mayReadPo(principal, facts),
      );
      if (view !== undefined) return view;
    } else if (principal.status !== 'active' || principal.orgKind !== 'staff') {
      assertHoldsPoRead(principal);
    }
    if (
      await approvesPo(this.db, scope, principal, purchaseOrderId, () => this.approvals.inbox())
    ) {
      const view = await this.stateIfReadable(scope, actor, purchaseOrderId, () => true);
      if (view !== undefined) return view;
    }
    throw staffNotFound();
  }

  /** The state of order `id` in the acting entity, or undefined when it is not there or `reads` refuses its request. */
  private stateIfReadable(
    scope: TxScope,
    actor: Actor,
    purchaseOrderId: string,
    reads: (facts: PoRequestFacts) => boolean,
  ): Promise<PoAcknowledgementView | undefined> {
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [facts] = await tx
          .select(requestFactsColumns)
          .from(purchaseOrders)
          .innerJoin(purchaseRequests, requestOf(purchaseOrders))
          .where(
            and(
              eq(purchaseOrders.tenantId, scope.tenantId),
              eq(purchaseOrders.organizationId, scope.organizationId),
              eq(purchaseOrders.id, purchaseOrderId),
            ),
          )
          .limit(1);
        if (facts === undefined || !reads(facts)) return undefined;
        return this.stateIn(tx, scope, purchaseOrderId);
      },
      READ_ONLY,
    );
  }

  /** POST for staff (procurement.po.issue): records the vendor's answer with proof. */
  async record(
    purchaseOrderId: string,
    body: RecordPoAcknowledgementBody,
    idempotencyKey: string,
  ): Promise<PoAcknowledgementView> {
    const { scope, actor, principal } = this.caller.current();
    const done = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(
        tx,
        {
          command: 'procurement.po.acknowledgement_record',
          key: idempotencyKey,
          body: { purchaseOrderId, ...body },
        },
        async () => {
          const po = await this.lockPo(tx, scope, purchaseOrderId);
          if (po === undefined) throw staffNotFound();
          await this.assertProof(tx, scope, purchaseOrderId, body.evidenceDocumentId);
          await this.answer(tx, scope, po, body, {
            kind: 'staff',
            userId: principal.userId,
            evidenceDocumentId: body.evidenceDocumentId,
          });
          return { status: 201, response: await this.stateIn(tx, scope, po.id) };
        },
      ),
    );
    return done.response;
  }

  /** POST from the portal: the vendor answers the current version of its own order. */
  async acknowledgeForVendor(
    who: InboxCaller,
    p: Principal,
    purchaseOrderId: string,
    body: AcknowledgePurchaseOrderBody,
    idempotencyKey: string,
  ): Promise<VendorPortalPoAcknowledgement> {
    const partyId = assertVendorCaller(p);
    const done = await withTx(this.db, who.scope, who.actor, async (tx) => {
      const [vendor] = await tx
        .select({ status: vendors.status })
        .from(vendors)
        .where(and(eq(vendors.tenantId, p.tenantId), eq(vendors.id, partyId)));
      assertVendorCapability(
        vendor === undefined ? 'none' : vendorPortalCapability(vendor.status),
        'submit',
      );
      return withIdempotency(
        tx,
        {
          command: 'portal.vendor.po_acknowledge',
          key: idempotencyKey,
          body: { purchaseOrderId, ...body },
        },
        async () => {
          const po = await this.lockPo(tx, who.scope, purchaseOrderId, partyId);
          if (po === undefined || po.currentVersion === 0) throw new NotFoundException('Not found');
          // The acting entity only, as the portal's PO reads (scopeWhereFor): the audit row, event and notice
          // take their entity from the same transaction scope.
          await this.answer(tx, who.scope, po, body, { kind: 'vendor', userId: p.userId });
          return {
            status: 201,
            response: toVendorAcknowledgement(await this.stateIn(tx, who.scope, po.id)),
          };
        },
      );
    });
    return done.response;
  }

  private async stateIn(
    tx: DbTransaction,
    scope: TxScope,
    purchaseOrderId: string,
  ): Promise<PoAcknowledgementView> {
    const [po] = await tx
      .select({ currentVersion: purchaseOrders.currentVersion })
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.tenantId, scope.tenantId),
          eq(purchaseOrders.organizationId, scope.organizationId),
          eq(purchaseOrders.id, purchaseOrderId),
        ),
      );
    if (po === undefined) throw staffNotFound();
    const v = po.currentVersion;
    if (v === 0) {
      return {
        versionNo: 0,
        state: 'awaiting',
        promisedOn: null,
        note: null,
        acknowledgedAt: null,
        acknowledgedByName: null,
        recordedByStaffName: null,
        evidenceDocumentId: null,
        reminderSentAt: null,
      };
    }
    const [row] = await tx
      .select({
        decision: purchaseOrderAcknowledgements.decision,
        promisedOn: purchaseOrderAcknowledgements.promisedOn,
        note: purchaseOrderAcknowledgements.note,
        acknowledgedAt: purchaseOrderAcknowledgements.acknowledgedAt,
        acknowledgedByUserId: purchaseOrderAcknowledgements.acknowledgedByUserId,
        recordedByStaffId: purchaseOrderAcknowledgements.recordedByStaffId,
        evidenceDocumentId: purchaseOrderAcknowledgements.evidenceDocumentId,
      })
      .from(purchaseOrderAcknowledgements)
      .where(
        and(
          eq(purchaseOrderAcknowledgements.tenantId, scope.tenantId),
          eq(purchaseOrderAcknowledgements.organizationId, scope.organizationId),
          eq(purchaseOrderAcknowledgements.purchaseOrderId, purchaseOrderId),
          eq(purchaseOrderAcknowledgements.versionNo, v),
        ),
      )
      .limit(1);
    const [reminder] = await tx
      .select({ createdAt: notifications.createdAt })
      .from(notifications)
      .where(
        and(
          eq(notifications.tenantId, scope.tenantId),
          eq(notifications.dedupeKey, reminderDedupeKey(purchaseOrderId, v)),
        ),
      )
      .orderBy(asc(notifications.createdAt))
      .limit(1);
    return PoAcknowledgementViewSchema.parse({
      versionNo: v,
      state: stateOf(row),
      promisedOn: row?.promisedOn ?? null,
      note: row?.note ?? null,
      acknowledgedAt: row?.acknowledgedAt.toISOString() ?? null,
      acknowledgedByName: await this.nameOf(tx, scope, row?.acknowledgedByUserId ?? null),
      recordedByStaffName: await this.nameOf(tx, scope, row?.recordedByStaffId ?? null),
      evidenceDocumentId: row?.evidenceDocumentId ?? null,
      reminderSentAt: reminder?.createdAt.toISOString() ?? null,
    });
  }

  /** The user's display name: null only without an id, '' when the user or its name is missing. */
  private async nameOf(
    tx: DbTransaction,
    scope: TxScope,
    userId: string | null,
  ): Promise<string | null> {
    if (userId === null) return null;
    const [u] = await tx
      .select({ displayName: users.displayName })
      .from(users)
      .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, userId)));
    return u?.displayName ?? '';
  }

  /** The order locked FOR UPDATE: in the acting entity for staff, or any entity of the tenant for its vendor. */
  private async lockPo(
    tx: DbTransaction,
    scope: TxScope,
    purchaseOrderId: string,
    vendorPartyId?: string,
  ): Promise<LockedPo | undefined> {
    const [po] = await tx
      .select({
        id: purchaseOrders.id,
        number: purchaseOrders.number,
        status: purchaseOrders.status,
        currentVersion: purchaseOrders.currentVersion,
        vendorId: purchaseOrders.vendorId,
      })
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.tenantId, scope.tenantId),
          eq(purchaseOrders.organizationId, scope.organizationId),
          eq(purchaseOrders.id, purchaseOrderId),
          ...(vendorPartyId === undefined ? [] : [eq(purchaseOrders.vendorId, vendorPartyId)]),
        ),
      )
      .for('update')
      .limit(1);
    return po;
  }

  /** 422 unless the proof is a live, clean file of this order's acknowledgement; 409 when it is infected. */
  private async assertProof(
    tx: DbTransaction,
    scope: TxScope,
    purchaseOrderId: string,
    documentId: string,
  ): Promise<void> {
    const [doc] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.tenantId, scope.tenantId),
          eq(documents.organizationId, scope.organizationId),
          eq(documents.id, documentId),
          eq(documents.ownerType, PO_ACK_OWNER_TYPE),
          eq(documents.ownerId, purchaseOrderId),
          isNull(documents.removedAt),
        ),
      );
    if (doc === undefined) {
      throw new UnprocessableEntityException({
        code: 'evidence_required',
        message: PROOF_MISSING_MESSAGE,
      });
    }
    await assertNotInfected(tx, scope, [documentId]);
    const versions = await tx
      .select({ version: documentVersions.version, status: documentVersions.status })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.tenantId, scope.tenantId),
          eq(documentVersions.documentId, documentId),
        ),
      );
    if (newestNonRejected(versions)?.status !== 'clean') {
      throw new UnprocessableEntityException({
        code: 'evidence_required',
        message: PROOF_NOT_CLEAN_MESSAGE,
      });
    }
  }

  private async answer(
    tx: DbTransaction,
    scope: TxScope,
    po: LockedPo,
    body: AcknowledgePurchaseOrderBody,
    by: AnsweredBy,
  ): Promise<void> {
    if (!ACKNOWLEDGEABLE_PO_STATUSES.includes(po.status)) {
      throw conflict('invalid_transition', NOT_ANSWERABLE_MESSAGE);
    }
    if (body.versionNo !== po.currentVersion) {
      throw conflict('version_superseded', VERSION_SUPERSEDED_MESSAGE);
    }
    const versionKey = and(
      eq(purchaseOrderAcknowledgements.tenantId, scope.tenantId),
      eq(purchaseOrderAcknowledgements.organizationId, scope.organizationId),
      eq(purchaseOrderAcknowledgements.purchaseOrderId, po.id),
      eq(purchaseOrderAcknowledgements.versionNo, body.versionNo),
    );
    const [existing] = await tx
      .select({ id: purchaseOrderAcknowledgements.id })
      .from(purchaseOrderAcknowledgements)
      .where(versionKey)
      .limit(1);
    if (existing !== undefined) throw conflict('conflict', ALREADY_ANSWERED_MESSAGE);
    try {
      await tx.insert(purchaseOrderAcknowledgements).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        purchaseOrderId: po.id,
        versionNo: body.versionNo,
        decision: body.decision,
        promisedOn: body.promisedOn ?? null,
        note: body.note ?? null,
        ...(by.kind === 'vendor'
          ? { acknowledgedByUserId: by.userId }
          : { recordedByStaffId: by.userId, evidenceDocumentId: by.evidenceDocumentId }),
      });
    } catch (error) {
      if (isOneVersionClash(error)) throw conflict('conflict', ALREADY_ANSWERED_MESSAGE);
      throw error;
    }
    await this.audit.record(tx, {
      action:
        body.decision === 'acknowledged'
          ? 'procurement.po.acknowledged'
          : 'procurement.po.cannot_fulfil',
      entityType: PO_AUDIT_ENTITY,
      entityId: po.id,
      meta: {
        versionNo: body.versionNo,
        decision: body.decision,
        promisedOn: body.promisedOn ?? null,
        by: by.kind,
      },
    });
    await this.events.publish(tx, {
      type: 'purchase_order.acknowledged',
      entityId: po.id,
      payload: {
        purchaseOrderId: po.id,
        number: po.number,
        versionNo: body.versionNo,
        decision: body.decision,
        promisedOn: body.promisedOn ?? null,
      },
    });
    if (body.decision === 'cannot_fulfil') await this.tellIssuer(tx, scope, po, body.versionNo);
  }

  /** The bell notice to the person who issued the version: the vendor cannot fulfil it. */
  private async tellIssuer(
    tx: DbTransaction,
    scope: TxScope,
    po: LockedPo,
    versionNo: number,
  ): Promise<void> {
    const [version] = await tx
      .select({ createdBy: purchaseOrderVersions.createdBy })
      .from(purchaseOrderVersions)
      .where(
        and(
          eq(purchaseOrderVersions.tenantId, scope.tenantId),
          eq(purchaseOrderVersions.organizationId, scope.organizationId),
          eq(purchaseOrderVersions.purchaseOrderId, po.id),
          eq(purchaseOrderVersions.version, versionNo),
        ),
      );
    if (version === undefined) return;
    const [party] = await tx
      .select({ name: parties.legalName })
      .from(parties)
      .where(and(eq(parties.tenantId, scope.tenantId), eq(parties.id, po.vendorId)));
    const vendorName = party?.name ?? 'The vendor';
    await this.notify.notifyUser(tx, {
      userId: version.createdBy,
      title: `Vendor cannot fulfil purchase order ${po.number}`,
      body: `${vendorName} answered that it cannot fulfil purchase order ${po.number}.`,
      link: `/procurement/orders/${po.id}`,
      dedupeKey: cannotFulfilDedupeKey(po.id, versionNo),
    });
  }
}
