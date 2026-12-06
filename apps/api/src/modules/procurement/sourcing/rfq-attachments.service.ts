// RfqAttachmentsService (unit S03): the files Procurement shares with the vendors invited to an RFQ. A file is a
// kernel document of owner type `rfq` (uploaded on the RFQ) or `purchase_request` (a request file marked "Share with
// vendors"); a row of rfq_attachments shares it on the RFQ. Files change only while the RFQ is open (409
// invalid_transition otherwise), another entity's RFQ is a 404, and every write runs in withIdempotency.
// rfq_attachments has the tenant rule from day one, so it is read only inside a transaction (R-07).
import type { LinkRfqFileBody, RfqAttachmentView } from '@bos/contracts';
import {
  documents,
  documentVersions,
  purchaseRequestAttachments,
  rfqAttachments,
  rfqs,
  scoped,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import {
  assertNotInfected,
  DocumentsService,
  newestNonRejected,
} from '../../../platform/documents/documents.service';
import { nameIn, personNameMap, UNNAMED_USER } from '../../../platform/users/person-names';
import { PURCHASE_REQUEST_OWNER_TYPE } from '../requests/purchase-request-owner.policy';
import { PurchaseRequestsCaller } from '../requests/purchase-requests.caller';
import { RFQ_OWNER_TYPE } from './rfq-owner.policy';
import { RFQ_AUDIT_ENTITY } from './sourcing.rules';

type RfqRow = typeof rfqs.$inferSelect;

const notFound = (what: string) =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });

/** The files shared on one RFQ (or the one `onlyId`), oldest first, each with its newest non-rejected version. */
export async function rfqAttachmentViews(
  q: Db | DbTransaction,
  scope: TxScope,
  rfqId: string,
  onlyId?: string,
): Promise<RfqAttachmentView[]> {
  const rows = await q
    .select({ row: rfqAttachments, ownerType: documents.ownerType })
    .from(rfqAttachments)
    .innerJoin(
      documents,
      and(
        eq(documents.tenantId, rfqAttachments.tenantId),
        eq(documents.id, rfqAttachments.documentId),
      ),
    )
    .where(
      scoped(scope).where(
        rfqAttachments,
        and(
          eq(rfqAttachments.rfqId, rfqId),
          onlyId === undefined ? undefined : eq(rfqAttachments.id, onlyId),
        ),
      ),
    )
    .orderBy(asc(rfqAttachments.createdAt), asc(rfqAttachments.id));
  if (rows.length === 0) return [];
  const versions = await q
    .select({
      id: documentVersions.id,
      documentId: documentVersions.documentId,
      version: documentVersions.version,
      filename: documentVersions.filename,
      declaredMime: documentVersions.declaredMime,
      status: documentVersions.status,
    })
    .from(documentVersions)
    .where(
      scoped(scope).where(
        documentVersions,
        inArray(
          documentVersions.documentId,
          rows.map((r) => r.row.documentId),
        ),
      ),
    );
  const names = await personNameMap(
    q,
    scope.tenantId,
    rows.map((r) => r.row.addedBy),
  );
  return rows.map(({ row, ownerType }) => {
    const v = newestNonRejected(versions.filter((x) => x.documentId === row.documentId));
    return {
      id: row.id,
      documentId: row.documentId,
      versionId: v?.id ?? null,
      filename: v?.filename ?? '',
      mimeType: v?.declaredMime ?? 'application/octet-stream',
      scanStatus: v?.status ?? 'awaiting_content',
      fromPurchaseRequest: ownerType === PURCHASE_REQUEST_OWNER_TYPE,
      addedByName: nameIn(names, row.addedBy) ?? UNNAMED_USER,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

/** Shares, on a new RFQ, every live file of its request marked "Share with vendors". Called by createRfq. */
export async function copySharedRequestFiles(
  tx: DbTransaction,
  scope: TxScope,
  input: { rfqId: string; purchaseRequestId: string; addedBy: string },
  audit: AuditService,
): Promise<number> {
  const shared = await tx
    .select({ documentId: purchaseRequestAttachments.documentId })
    .from(purchaseRequestAttachments)
    .innerJoin(
      documents,
      and(
        eq(documents.tenantId, purchaseRequestAttachments.tenantId),
        eq(documents.id, purchaseRequestAttachments.documentId),
        isNull(documents.removedAt),
      ),
    )
    .where(
      scoped(scope).where(
        purchaseRequestAttachments,
        and(
          eq(purchaseRequestAttachments.purchaseRequestId, input.purchaseRequestId),
          eq(purchaseRequestAttachments.shareWithVendors, true),
        ),
      ),
    )
    .orderBy(asc(purchaseRequestAttachments.createdAt));
  if (shared.length === 0) return 0;
  const inserted = await tx
    .insert(rfqAttachments)
    .values(
      shared.map((s) => ({
        ...scope,
        rfqId: input.rfqId,
        documentId: s.documentId,
        addedBy: input.addedBy,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: rfqAttachments.id, documentId: rfqAttachments.documentId });
  for (const row of inserted) {
    await audit.record(tx, {
      action: 'procurement.rfq.file_shared',
      entityType: RFQ_AUDIT_ENTITY,
      entityId: input.rfqId,
      after: { attachmentId: row.id, documentId: row.documentId, fromPurchaseRequest: true },
    });
  }
  return inserted.length;
}

@Injectable()
export class RfqAttachmentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
    private readonly caller: PurchaseRequestsCaller,
  ) {}

  /** The files shared on the RFQ, oldest first. 404 for another entity's RFQ. */
  list(rfqId: string): Promise<RfqAttachmentView[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [rfq] = await tx
          .select({ id: rfqs.id })
          .from(rfqs)
          .where(scoped(scope).where(rfqs, eq(rfqs.id, rfqId)));
        if (rfq === undefined) throw notFound('RFQ');
        return rfqAttachmentViews(tx, scope, rfqId);
      },
      READ_ONLY,
    );
  }

  /**
   * Shares a document uploaded with owner type `rfq` and this RFQ's id, or a file of the RFQ's request marked "Share
   * with vendors". 201 with the shared file.
   */
  async link(
    rfqId: string,
    body: LinkRfqFileBody,
    idempotencyKey: string,
  ): Promise<RfqAttachmentView> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'procurement.rfq.file_share', key: idempotencyKey, body: { rfqId, ...body } },
        async () => {
          const rfq = await this.lockOpenRfq(tx, scope, rfqId);
          const [doc] = await tx
            .select({ ownerType: documents.ownerType, ownerId: documents.ownerId })
            .from(documents)
            .where(
              scoped(scope).where(
                documents,
                and(eq(documents.id, body.documentId), isNull(documents.removedAt)),
              ),
            );
          const ownFile = doc?.ownerType === RFQ_OWNER_TYPE && doc.ownerId === rfqId;
          const requestFile =
            doc?.ownerType === PURCHASE_REQUEST_OWNER_TYPE &&
            doc.ownerId === rfq.purchaseRequestId &&
            (await this.sharedOnRequest(tx, scope, rfq.purchaseRequestId, body.documentId));
          if (!ownFile && !requestFile) {
            throw new BadRequestException({
              code: 'bad_request',
              message:
                'That file was not uploaded to this RFQ or shared from its purchase request.',
            });
          }
          await assertNotInfected(tx, scope, [body.documentId]);
          let attachmentId: string;
          try {
            const [row] = await tx
              .insert(rfqAttachments)
              .values({
                ...scope,
                rfqId,
                documentId: body.documentId,
                addedBy: principal.userId,
              })
              .returning({ id: rfqAttachments.id });
            attachmentId = row!.id;
          } catch (error) {
            const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
            if (
              pg?.code === '23505' &&
              pg.constraint === 'rfq_attachments_tenant_rfq_document_unique'
            ) {
              throw new ConflictException({
                code: 'conflict',
                message: 'This file is already shared on this RFQ.',
              });
            }
            throw error;
          }
          await this.audit.record(tx, {
            action: 'procurement.rfq.file_shared',
            entityType: RFQ_AUDIT_ENTITY,
            entityId: rfqId,
            after: { attachmentId, documentId: body.documentId, fromPurchaseRequest: requestFile },
          });
          const [view] = await rfqAttachmentViews(tx, scope, rfqId, attachmentId);
          return { status: 201, response: view! };
        },
      );
      return done.response;
    });
  }

  /**
   * Un-shares one file. A file uploaded on the RFQ is removed with it; a request file stays on the request (removing
   * it would delete the requester's file).
   */
  async remove(rfqId: string, attachmentId: string, idempotencyKey: string): Promise<void> {
    const { scope, actor } = this.caller.current();
    // The versions whose quarantined bytes go once the removal commits (none on a replayed key).
    let unclean: Awaited<ReturnType<DocumentsService['removeInTransaction']>> = [];
    await withTx(this.db, scope, actor, async (tx) => {
      await withIdempotency(
        tx,
        {
          command: 'procurement.rfq.file_remove',
          key: idempotencyKey,
          body: { rfqId, attachmentId },
        },
        async () => {
          await this.lockOpenRfq(tx, scope, rfqId);
          const [found] = await tx
            .select({ row: rfqAttachments, ownerType: documents.ownerType })
            .from(rfqAttachments)
            .innerJoin(
              documents,
              and(
                eq(documents.tenantId, rfqAttachments.tenantId),
                eq(documents.id, rfqAttachments.documentId),
              ),
            )
            .where(
              scoped(scope).where(
                rfqAttachments,
                and(eq(rfqAttachments.id, attachmentId), eq(rfqAttachments.rfqId, rfqId)),
              ),
            )
            .for('update');
          if (found === undefined) throw notFound('Attachment');
          await tx
            .delete(rfqAttachments)
            .where(scoped(scope).where(rfqAttachments, eq(rfqAttachments.id, attachmentId)));
          if (found.ownerType === RFQ_OWNER_TYPE) {
            unclean = await this.documents.removeInTransaction(tx, scope, found.row.documentId);
          }
          await this.audit.record(tx, {
            action: 'procurement.rfq.file_removed',
            entityType: RFQ_AUDIT_ENTITY,
            entityId: rfqId,
            before: {
              attachmentId,
              documentId: found.row.documentId,
              fromPurchaseRequest: found.ownerType === PURCHASE_REQUEST_OWNER_TYPE,
            },
          });
          return { status: 204, response: null };
        },
      );
    });
    await this.documents.cleanupRemoved(unclean);
  }

  /** The RFQ, locked FOR UPDATE. 404 outside the acting entity, 409 invalid_transition unless it is open. */
  private async lockOpenRfq(tx: DbTransaction, scope: TxScope, rfqId: string): Promise<RfqRow> {
    const [rfq] = await tx
      .select()
      .from(rfqs)
      .where(scoped(scope).where(rfqs, eq(rfqs.id, rfqId)))
      .for('update');
    if (rfq === undefined) throw notFound('RFQ');
    if (rfq.status !== 'open') {
      throw new ConflictException({
        code: 'invalid_transition',
        message: 'Files can be shared or removed only while the RFQ is open.',
      });
    }
    return rfq;
  }

  /** Whether the request's own attachment row marks the document "Share with vendors". */
  private async sharedOnRequest(
    tx: DbTransaction,
    scope: TxScope,
    purchaseRequestId: string,
    documentId: string,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: purchaseRequestAttachments.id })
      .from(purchaseRequestAttachments)
      .where(
        scoped(scope).where(
          purchaseRequestAttachments,
          and(
            eq(purchaseRequestAttachments.purchaseRequestId, purchaseRequestId),
            eq(purchaseRequestAttachments.documentId, documentId),
            eq(purchaseRequestAttachments.shareWithVendors, true),
          ),
        ),
      );
    return row !== undefined;
  }
}
