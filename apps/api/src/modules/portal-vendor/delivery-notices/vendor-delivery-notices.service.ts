// Vendor delivery notices (P7 unit S08): a vendor tells the company that goods are on the way for one of its open
// purchase orders, with the challan and photos and optional per-line quantities; the warehouse role gets a bell
// notice; staff read a PO's notices; S26 marks one received when a receipt starts from it.
// - only a vendor principal with a party gets in (access(), 403 before any query); the party comes from the
//   principal, never the body; a PO, file, line or notice that is not the caller's is the same 404;
// - files are two steps, as on the inbox routes, with the `vendor_portal_intake` owner type and the party as owner;
// - the three tables have the tenant rule from day one, so every read of them runs on a withTx transaction with the
//   tenant and entity filter (R-07); the stored `note` is never read back (R-31).
import type { Readable } from 'node:stream';

import {
  CreateVendorDeliveryNoticeBodySchema,
  isVendorVisiblePoStatus,
  ListVendorDeliveryNoticesQuerySchema,
  vendorPortalCapability,
  type DocumentVersionDto,
  type VendorDeliveryNoticeView,
  type VendorDeliveryOrderLines,
} from '@bos/contracts';
import {
  documents,
  documentVersions,
  parties,
  purchaseOrderLines,
  purchaseOrders,
  scoped,
  vendorDeliveryNoticeDocuments,
  vendorDeliveryNoticeLines,
  vendorDeliveryNotices,
  vendors,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, requestTx, withTx, type TxScope } from '../../../platform/db/tx';
import { assertNotInfected, DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import {
  assertVendorCaller,
  assertVendorCapability,
  VendorPortalCaller,
  type VendorPortalNeed,
} from '../../portal/vendor-portal.caller';
import {
  PortalFileSchema,
  VENDOR_INBOX_NOT_FOUND,
  type CreatedPortalFile,
  type InboxCaller,
} from '../inbox/portal-vendor-inbox.service';
import { VENDOR_INTAKE_OWNER_TYPE } from '../inbox/vendor-intake.policy';
import {
  canMove,
  DELIVERY_NOTICE_AUDIT_ENTITY,
  deliveryNoticeDedupeKey,
  deliveryNoticeUploadPath,
  noticeProblem,
  OPEN_FOR_DELIVERY,
} from './vendor-delivery-notice.rules';

const Id = z.guid();
const notFound = () => new NotFoundException(VENDOR_INBOX_NOT_FOUND);
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const NOT_OPEN = 'This purchase order is not open for deliveries';

/** Field names only: echoing values back would reflect attacker-controlled text. */
function invalid(what: string, error: z.ZodError): BadRequestException {
  const fields = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return new BadRequestException(`Invalid ${what}: ${fields.join(', ')}`);
}

type NoticeRow = typeof vendorDeliveryNotices.$inferSelect;

@Injectable()
export class VendorDeliveryNoticesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    private readonly caller: VendorPortalCaller,
    private readonly notify: NotifyService,
  ) {}

  // ---------------------------------------------------------------------------------------------------- files

  /** Declares a file (version 1, awaiting_content) owned by the caller's party. */
  async createFile(who: InboxCaller, body: unknown): Promise<CreatedPortalFile> {
    const { partyId } = await this.access(who, 'submit');
    const file = PortalFileSchema.safeParse(body);
    if (!file.success) throw invalid('file', file.error);
    const created = await withTx(this.db, who.scope, who.actor, (tx) =>
      this.documents.create(tx, {
        ownerType: VENDOR_INTAKE_OWNER_TYPE,
        ownerId: partyId,
        ...file.data,
      }),
    );
    return {
      ...created,
      uploadPath: deliveryNoticeUploadPath(created.documentId, created.versionId),
    };
  }

  /** Streams the bytes of a file of the caller's own party into the documents pipeline. */
  async receiveFile(
    who: InboxCaller,
    documentId: string,
    versionId: string,
    src: Readable,
    contentLength: number,
  ): Promise<DocumentVersionDto> {
    const { partyId } = await this.access(who, 'submit');
    await this.assertVersion(who, VENDOR_INTAKE_OWNER_TYPE, partyId, documentId, versionId);
    return this.documents.receiveContent(versionId, src, contentLength, { documentId, who });
  }

  // ---------------------------------------------------------------------------------------------- notices

  /** 201 with the new notice as the vendor sees it; a retry with the same key replays it. */
  async submit(
    who: InboxCaller,
    body: unknown,
    idempotencyKey: string,
  ): Promise<VendorDeliveryNoticeView> {
    const { p, partyId } = await this.access(who, 'submit');
    const parsed = CreateVendorDeliveryNoticeBodySchema.safeParse(body);
    if (!parsed.success) throw invalid('delivery notice', parsed.error);
    const b = parsed.data;
    const problem = noticeProblem(b, kathmanduDateString(new Date()));
    if (problem !== null) {
      throw new UnprocessableEntityException({ code: 'validation_failed', message: problem });
    }
    const done = await withTx(this.db, who.scope, who.actor, (tx) =>
      withIdempotency(
        tx,
        { command: 'portal.vendor.delivery_notice', key: idempotencyKey, body: b },
        async () => {
          const po = await this.openOrder(tx, who.scope, partyId, b.purchaseOrderId, true);
          for (const documentId of b.documentIds) {
            await this.assertDocument(tx, who.scope, VENDOR_INTAKE_OWNER_TYPE, partyId, documentId);
          }
          const lines = b.lines ?? [];
          if (lines.length > 0) {
            const lineIds = lines.map((l) => l.poLineId);
            const found = await tx
              .select({ id: purchaseOrderLines.id })
              .from(purchaseOrderLines)
              .where(
                scoped(who.scope).where(
                  purchaseOrderLines,
                  and(
                    eq(purchaseOrderLines.purchaseOrderId, po.id),
                    inArray(purchaseOrderLines.id, lineIds),
                  ),
                ),
              );
            if (found.length !== new Set(lineIds).size) throw notFound();
          }
          const [row] = await tx
            .insert(vendorDeliveryNotices)
            .values(
              scoped(who.scope).values({
                purchaseOrderId: po.id,
                vendorPartyId: partyId,
                vendorReference: b.vendorReference,
                dispatchedOn: b.dispatchedOn,
                expectedOn: b.expectedOn ?? null,
                note: b.note ?? null,
                submittedByUserId: p.userId,
              }),
            )
            .returning();
          if (row === undefined) throw new Error('delivery notice insert returned no row');
          await tx
            .insert(vendorDeliveryNoticeDocuments)
            .values(
              b.documentIds.map((documentId) =>
                scoped(who.scope).values({ vendorDeliveryNoticeId: row.id, documentId }),
              ),
            );
          if (lines.length > 0) {
            await tx.insert(vendorDeliveryNoticeLines).values(
              lines.map((l) =>
                scoped(who.scope).values({
                  vendorDeliveryNoticeId: row.id,
                  purchaseOrderId: row.purchaseOrderId,
                  poLineId: l.poLineId,
                  quantity: l.quantity,
                }),
              ),
            );
          }
          const { note: _note, ...after } = b;
          await this.audit.record(tx, {
            action: 'procurement.delivery_notice.submitted',
            entityType: DELIVERY_NOTICE_AUDIT_ENTITY,
            entityId: row.id,
            after,
          });
          const [vendor] = await tx
            .select({ legalName: parties.legalName })
            .from(parties)
            .where(and(eq(parties.tenantId, who.scope.tenantId), eq(parties.id, partyId)));
          await this.notify.notifyRole(tx, 'warehouse', {
            title: `Delivery on the way for purchase order ${po.number}`,
            body: `${vendor?.legalName ?? 'A vendor'} sent a delivery notice, challan ${b.vendorReference}.`,
            link: `/procurement/orders/${po.id}`,
            dedupeKey: deliveryNoticeDedupeKey(row.id),
          });
          const [view] = await this.viewsOf(tx, who.scope, [row], false);
          if (view === undefined) throw new Error('delivery notice view missing');
          return { status: 201, response: view };
        },
      ),
    );
    return done.response;
  }

  /** The caller's notices, newest first, with the number of all matches. */
  async listForVendor(
    who: InboxCaller,
    query: unknown,
  ): Promise<{ rows: VendorDeliveryNoticeView[]; total: number }> {
    const { partyId } = await this.access(who, 'read');
    const parsed = ListVendorDeliveryNoticesQuerySchema.safeParse(query);
    if (!parsed.success) throw invalid('query', parsed.error);
    const q = parsed.data;
    return withTx(
      this.db,
      who.scope,
      who.actor,
      async (tx) => {
        const filters: SQL[] = [eq(vendorDeliveryNotices.vendorPartyId, partyId)];
        if (q.purchaseOrderId !== undefined) {
          filters.push(eq(vendorDeliveryNotices.purchaseOrderId, q.purchaseOrderId));
        }
        if (q.status !== undefined && q.status.length > 0) {
          filters.push(inArray(vendorDeliveryNotices.status, q.status));
        }
        const where = scoped(who.scope).where(vendorDeliveryNotices, and(...filters));
        const rows = await tx
          .select()
          .from(vendorDeliveryNotices)
          .where(where)
          .orderBy(desc(vendorDeliveryNotices.createdAt), desc(vendorDeliveryNotices.id))
          .limit(q.limit)
          .offset(q.offset);
        const total = await tx.$count(vendorDeliveryNotices, where);
        return { rows: await this.viewsOf(tx, who.scope, rows, false), total };
      },
      READ_ONLY,
    );
  }

  /** `submitted` → `withdrawn` for the caller's own notice; 409 once a receipt has started from it. */
  async withdraw(
    who: InboxCaller,
    id: string,
    idempotencyKey: string,
  ): Promise<VendorDeliveryNoticeView> {
    const { partyId } = await this.access(who, 'submit');
    if (!Id.safeParse(id).success) throw notFound();
    const done = await withTx(this.db, who.scope, who.actor, (tx) =>
      withIdempotency(
        tx,
        { command: 'portal.vendor.delivery_notice_withdraw', key: idempotencyKey, body: { id } },
        async () => {
          const [found] = await tx
            .select()
            .from(vendorDeliveryNotices)
            .where(
              scoped(who.scope).where(
                vendorDeliveryNotices,
                and(
                  eq(vendorDeliveryNotices.id, id),
                  eq(vendorDeliveryNotices.vendorPartyId, partyId),
                ),
              ),
            )
            .for('update');
          if (found === undefined) throw notFound();
          if (!canMove(found.status, 'withdrawn')) {
            throw conflict('invalid_transition', 'This delivery notice can no longer be withdrawn');
          }
          const now = new Date();
          const [row] = await tx
            .update(vendorDeliveryNotices)
            .set({
              status: 'withdrawn',
              withdrawnAt: now,
              version: sql`${vendorDeliveryNotices.version} + 1`,
              updatedAt: now,
            })
            .where(scoped(who.scope).where(vendorDeliveryNotices, eq(vendorDeliveryNotices.id, id)))
            .returning();
          if (row === undefined) throw notFound();
          await this.audit.record(tx, {
            action: 'procurement.delivery_notice.withdrawn',
            entityType: DELIVERY_NOTICE_AUDIT_ENTITY,
            entityId: id,
            before: { status: found.status },
            after: { status: row.status },
          });
          const [view] = await this.viewsOf(tx, who.scope, [row], false);
          if (view === undefined) throw new Error('delivery notice view missing');
          return { status: 200, response: view };
        },
      ),
    );
    return done.response;
  }

  /** The lines of one of the caller's open orders, with what is still ordered (ordered minus cancelled). */
  async orderLines(who: InboxCaller, purchaseOrderId: string): Promise<VendorDeliveryOrderLines> {
    const { partyId } = await this.access(who, 'submit');
    if (!Id.safeParse(purchaseOrderId).success) throw notFound();
    return withTx(
      this.db,
      who.scope,
      who.actor,
      async (tx) => {
        const po = await this.openOrder(tx, who.scope, partyId, purchaseOrderId, false);
        const l = purchaseOrderLines;
        const lines = await tx
          .select({
            poLineId: l.id,
            lineNo: l.lineNo,
            description: l.description,
            orderedQuantity: sql<string>`(${l.orderedQuantity} - ${l.cancelledQuantity})::numeric(18,4)::text`,
          })
          .from(l)
          .where(scoped(who.scope).where(l, eq(l.purchaseOrderId, po.id)))
          .orderBy(asc(l.lineNo));
        return { purchaseOrderId: po.id, purchaseOrderNumber: po.number, lines };
      },
      READ_ONLY,
    );
  }

  /** Staff: the notices of a PO of the caller's entity, newest first, with the receipt id. */
  async listForPurchaseOrder(purchaseOrderId: string): Promise<VendorDeliveryNoticeView[]> {
    const p = principal();
    if (!can(p, 'procurement.receipt.confirm').allowed && !can(p, 'procurement.po.issue').allowed) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Your roles do not include delivery notices',
      });
    }
    if (!Id.safeParse(purchaseOrderId).success) throw new NotFoundException('Not found');
    const { scope, actor } = requestTx();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [po] = await tx
          .select({ id: purchaseOrders.id })
          .from(purchaseOrders)
          .where(scoped(scope).where(purchaseOrders, eq(purchaseOrders.id, purchaseOrderId)));
        if (po === undefined) throw new NotFoundException('Not found');
        const rows = await tx
          .select()
          .from(vendorDeliveryNotices)
          .where(
            scoped(scope).where(
              vendorDeliveryNotices,
              eq(vendorDeliveryNotices.purchaseOrderId, purchaseOrderId),
            ),
          )
          .orderBy(desc(vendorDeliveryNotices.createdAt), desc(vendorDeliveryNotices.id));
        return this.viewsOf(tx, scope, rows, true);
      },
      READ_ONLY,
    );
  }

  /**
   * S26: marks the notice received by `receiptId`, inside the caller's transaction. Repeating it with the same
   * receipt does nothing, so a retried receipt start does not fail.
   */
  async markReceived(
    tx: DbTransaction,
    scope: TxScope,
    noticeId: string,
    receiptId: string,
  ): Promise<void> {
    const [found] = await tx
      .select()
      .from(vendorDeliveryNotices)
      .where(scoped(scope).where(vendorDeliveryNotices, eq(vendorDeliveryNotices.id, noticeId)))
      .for('update');
    if (found === undefined) throw new NotFoundException('Not found');
    if (found.status === 'received' && found.receiptId === receiptId) return;
    if (!canMove(found.status, 'received')) {
      throw conflict(
        'invalid_transition',
        'This delivery notice can no longer be used for a receipt',
      );
    }
    await tx
      .update(vendorDeliveryNotices)
      .set({
        status: 'received',
        receiptId,
        version: sql`${vendorDeliveryNotices.version} + 1`,
        updatedAt: new Date(),
      })
      .where(scoped(scope).where(vendorDeliveryNotices, eq(vendorDeliveryNotices.id, noticeId)));
    await this.audit.record(tx, {
      action: 'procurement.delivery_notice.received',
      entityType: DELIVERY_NOTICE_AUDIT_ENTITY,
      entityId: noticeId,
      before: { status: found.status },
      after: { status: 'received' },
      meta: { receiptId },
    });
  }

  // ---------------------------------------------------------------------------------------------- helpers

  /**
   * The caller's PO by id in this entity: 404 when it is missing, another vendor's or not vendor-visible; 409 when
   * its status is not open for deliveries. `lock` takes it FOR SHARE for the rest of the transaction.
   */
  private async openOrder(
    tx: DbTransaction,
    scope: TxScope,
    partyId: string,
    purchaseOrderId: string,
    lock: boolean,
  ): Promise<{ id: string; number: string }> {
    const query = tx
      .select({
        id: purchaseOrders.id,
        number: purchaseOrders.number,
        status: purchaseOrders.status,
      })
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.tenantId, scope.tenantId),
          eq(purchaseOrders.organizationId, scope.organizationId),
          eq(purchaseOrders.id, purchaseOrderId),
          eq(purchaseOrders.vendorId, partyId),
        ),
      );
    const [po] = lock ? await query.for('share') : await query;
    if (po === undefined || !isVendorVisiblePoStatus(po.status)) throw notFound();
    if (!OPEN_FOR_DELIVERY.includes(po.status)) throw conflict('invalid_transition', NOT_OPEN);
    return { id: po.id, number: po.number };
  }

  /**
   * The views of `rows`, in their order: one query each for the PO numbers, the files (name and scan state of the
   * current version) and the lines. `receiptId` only for staff; the stored note is never read back.
   */
  private async viewsOf(
    tx: DbTransaction,
    scope: TxScope,
    rows: readonly NoticeRow[],
    staff: boolean,
  ): Promise<VendorDeliveryNoticeView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const poIds = [...new Set(rows.map((r) => r.purchaseOrderId))];
    const pos = await tx
      .select({ id: purchaseOrders.id, number: purchaseOrders.number })
      .from(purchaseOrders)
      .where(scoped(scope).where(purchaseOrders, inArray(purchaseOrders.id, poIds)));
    const numbers = new Map(pos.map((p) => [p.id, p.number]));

    const d = vendorDeliveryNoticeDocuments;
    const files = await tx
      .select({
        noticeId: d.vendorDeliveryNoticeId,
        documentId: d.documentId,
        filename: documentVersions.filename,
        scanStatus: documentVersions.status,
      })
      .from(d)
      .innerJoin(documents, and(eq(documents.tenantId, d.tenantId), eq(documents.id, d.documentId)))
      .innerJoin(
        documentVersions,
        and(
          eq(documentVersions.tenantId, documents.tenantId),
          eq(documentVersions.id, documents.currentVersionId),
        ),
      )
      .where(scoped(scope).where(d, inArray(d.vendorDeliveryNoticeId, ids)))
      .orderBy(asc(d.createdAt), asc(d.id));

    const n = vendorDeliveryNoticeLines;
    const lines = await tx
      .select({
        noticeId: n.vendorDeliveryNoticeId,
        poLineId: n.poLineId,
        lineNo: purchaseOrderLines.lineNo,
        description: purchaseOrderLines.description,
        quantity: n.quantity,
      })
      .from(n)
      .innerJoin(
        purchaseOrderLines,
        and(eq(purchaseOrderLines.tenantId, n.tenantId), eq(purchaseOrderLines.id, n.poLineId)),
      )
      .where(scoped(scope).where(n, inArray(n.vendorDeliveryNoticeId, ids)))
      .orderBy(asc(purchaseOrderLines.lineNo));

    return rows.map((r) => ({
      id: r.id,
      purchaseOrderId: r.purchaseOrderId,
      purchaseOrderNumber: numbers.get(r.purchaseOrderId) ?? '',
      vendorReference: r.vendorReference,
      dispatchedOn: r.dispatchedOn,
      expectedOn: r.expectedOn,
      status: r.status,
      ...(staff ? { receiptId: r.receiptId } : {}),
      documents: files
        .filter((f) => f.noticeId === r.id)
        .map((f) => ({ documentId: f.documentId, filename: f.filename, scanStatus: f.scanStatus })),
      lines: lines
        .filter((l) => l.noticeId === r.id)
        .map((l) => ({
          poLineId: l.poLineId,
          lineNo: l.lineNo,
          description: l.description,
          quantity: l.quantity,
        })),
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /** The vendor caller and its party, after the live status allows `need` (403 otherwise). */
  private async access(
    who: InboxCaller,
    need: VendorPortalNeed,
  ): Promise<{ p: Principal; partyId: string }> {
    const p = this.caller.current();
    // A staff or customer principal is refused before any query.
    const partyId = assertVendorCaller(p);
    const [row] = await withTx(
      this.db,
      who.scope,
      who.actor,
      async (tx) =>
        await tx
          .select({ status: vendors.status })
          .from(vendors)
          .where(and(eq(vendors.tenantId, p.tenantId), eq(vendors.id, partyId))),
      READ_ONLY,
    );
    assertVendorCapability(row === undefined ? 'none' : vendorPortalCapability(row.status), need);
    return { p, partyId };
  }

  /** 404 unless the version belongs to a live document of `ownerType`/`ownerId` in this entity. */
  private async assertVersion(
    who: InboxCaller,
    ownerType: string,
    ownerId: string,
    documentId: string,
    versionId: string,
  ): Promise<void> {
    if (!Id.safeParse(documentId).success || !Id.safeParse(versionId).success) throw notFound();
    const scope = who.scope;
    const [found] = await withTx(
      this.db,
      scope,
      who.actor,
      async (tx) =>
        await tx
          .select({ id: documentVersions.id })
          .from(documentVersions)
          .innerJoin(
            documents,
            and(
              eq(documents.tenantId, documentVersions.tenantId),
              eq(documents.id, documentVersions.documentId),
            ),
          )
          .where(
            and(
              eq(documentVersions.tenantId, scope.tenantId),
              eq(documentVersions.organizationId, scope.organizationId),
              eq(documentVersions.id, versionId),
              eq(documents.organizationId, scope.organizationId),
              eq(documents.id, documentId),
              eq(documents.ownerType, ownerType),
              eq(documents.ownerId, ownerId),
              isNull(documents.removedAt),
            ),
          )
          .limit(1),
      READ_ONLY,
    );
    if (found === undefined) throw notFound();
  }

  /**
   * 404 unless `documentId` is a live document of `ownerType`/`ownerId` in this entity; 409 when none of its versions
   * has received bytes yet (the PUT was not made), or the bytes were refused; 409 document_infected when the scan
   * found a virus in it (TR-Q12e).
   */
  private async assertDocument(
    tx: DbTransaction,
    scope: TxScope,
    ownerType: string,
    ownerId: string,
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
          eq(documents.ownerType, ownerType),
          eq(documents.ownerId, ownerId),
          isNull(documents.removedAt),
        ),
      );
    if (doc === undefined) throw notFound();
    // Before the received check, so a file the scan refused says why rather than "wait".
    await assertNotInfected(tx, scope, [documentId]);
    const [received] = await tx
      .select({ id: documentVersions.id })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.tenantId, scope.tenantId),
          eq(documentVersions.documentId, documentId),
          // Bytes arrived: scanned clean, or quarantined with the recorded sha256 (a failed write stays quarantined
          // without one and is not a submittable file, EF3).
          or(
            eq(documentVersions.status, 'clean'),
            and(eq(documentVersions.status, 'quarantined'), isNotNull(documentVersions.sha256)),
          ),
        ),
      )
      .limit(1);
    if (received === undefined) {
      throw new ConflictException({
        code: 'conflict',
        message: 'Upload the file and wait for it to be accepted before submitting it',
      });
    }
  }
}
