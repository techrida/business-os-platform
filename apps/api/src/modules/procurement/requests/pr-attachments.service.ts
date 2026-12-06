// PurchaseRequestAttachmentsService (unit S01): the files of a purchase request. A file is a kernel document of owner
// type `purchase_request`; a row of purchase_request_attachments links it to the request with the two marks the
// requester sets (share with vendors, emergency evidence). Files change only while the request is a draft or
// returned (409 invalid_transition otherwise), a request outside the caller's scope is a 404, and every write runs
// in withIdempotency. purchase_request_attachments has the tenant rule from day one, so it is read only inside a
// transaction (R-07): the caller's write transaction, or list's READ_ONLY one.
import type {
  LinkPurchaseRequestFileBody,
  PurchaseRequestAttachmentView,
  UpdatePurchaseRequestAttachmentBody,
} from '@bos/contracts';
import {
  documents,
  documentVersions,
  purchaseRequestAttachments,
  purchaseRequests,
  scoped,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import {
  assertNotInfected,
  DocumentsService,
  newestNonRejected,
} from '../../../platform/documents/documents.service';
import { nameIn, personNameMap, UNNAMED_USER } from '../../../platform/users/person-names';
import { PURCHASE_REQUEST_OWNER_TYPE } from './purchase-request-owner.policy';
import {
  isPrEditable,
  PURCHASE_REQUEST_AUDIT_ENTITY,
  type PurchaseRequestRow,
} from './purchase-request.rules';
import { PurchaseRequestsCaller } from './purchase-requests.caller';
import { purchaseRequestRef, purchaseRequestScopeWhere } from './purchase-requests.service';

type AttachmentRow = typeof purchaseRequestAttachments.$inferSelect;

const notFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Purchase request not found' });
const attachmentNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Attachment not found' });
const badRequest = (message: string) => new BadRequestException({ code: 'bad_request', message });

/** The two rules on the marks, checked on the marks as they will be stored. */
function assertMarks(kind: AttachmentRow['kind'], share: boolean, isEmergency: boolean): void {
  if (kind !== 'emergency_evidence') return;
  if (!isEmergency) throw badRequest('Only an emergency request takes emergency evidence.');
  if (share) throw badRequest('A file marked Emergency evidence cannot be shared with vendors.');
}

/** The audit image of one link. */
const imageOf = (row: Pick<AttachmentRow, 'id' | 'documentId' | 'kind' | 'shareWithVendors'>) => ({
  attachmentId: row.id,
  documentId: row.documentId,
  kind: row.kind,
  shareWithVendors: row.shareWithVendors,
});

/** The files of one request (or the one `onlyId`), oldest first, each with its newest non-rejected version. */
async function attachmentViews(
  q: DbTransaction, // always a transaction (R-07): the caller's write tx, or list's READ_ONLY tx
  scope: TxScope,
  purchaseRequestId: string,
  onlyId?: string,
): Promise<PurchaseRequestAttachmentView[]> {
  const rows = await q
    .select()
    .from(purchaseRequestAttachments)
    .where(
      scoped(scope).where(
        purchaseRequestAttachments,
        and(
          eq(purchaseRequestAttachments.purchaseRequestId, purchaseRequestId),
          onlyId === undefined ? undefined : eq(purchaseRequestAttachments.id, onlyId),
        ),
      ),
    )
    .orderBy(asc(purchaseRequestAttachments.createdAt), asc(purchaseRequestAttachments.id));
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
          rows.map((r) => r.documentId),
        ),
      ),
    );
  const names = await personNameMap(
    q,
    scope.tenantId,
    rows.map((r) => r.addedBy),
  );
  return rows.map((row) => {
    const v = newestNonRejected(versions.filter((x) => x.documentId === row.documentId));
    return {
      id: row.id,
      documentId: row.documentId,
      versionId: v?.id ?? null,
      filename: v?.filename ?? '',
      mimeType: v?.declaredMime ?? 'application/octet-stream',
      kind: row.kind,
      shareWithVendors: row.shareWithVendors,
      scanStatus: v?.status ?? 'awaiting_content',
      addedByName: nameIn(names, row.addedBy) ?? UNNAMED_USER,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

@Injectable()
export class PurchaseRequestAttachmentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
    private readonly caller: PurchaseRequestsCaller,
  ) {}

  /** The files of a request the caller may read. 404 for an unknown request, another entity's, or one out of reach. */
  list(purchaseRequestId: string): Promise<PurchaseRequestAttachmentView[]> {
    const { principal, scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [pr] = await tx
          .select({ id: purchaseRequests.id })
          .from(purchaseRequests)
          .where(
            and(
              eq(purchaseRequests.tenantId, scope.tenantId),
              purchaseRequestScopeWhere(principal, 'procurement.pr.read'),
              eq(purchaseRequests.id, purchaseRequestId),
            ),
          );
        if (pr === undefined) throw notFound();
        return attachmentViews(tx, scope, purchaseRequestId);
      },
      READ_ONLY,
    );
  }

  /** Links a document uploaded with owner type `purchase_request` and this request's id. 201 with the file. */
  async link(
    purchaseRequestId: string,
    body: LinkPurchaseRequestFileBody,
    idempotencyKey: string,
  ): Promise<PurchaseRequestAttachmentView> {
    const { scope, actor, principal } = this.caller.current();
    this.authz.assert('procurement.pr.create');
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'procurement.pr.file_add',
          key: idempotencyKey,
          body: { purchaseRequestId, ...body },
        },
        async () => {
          const pr = await this.lockRequest(tx, scope, purchaseRequestId);
          assertMarks(body.kind, body.shareWithVendors, pr.isEmergency);
          const [doc] = await tx
            .select({ id: documents.id })
            .from(documents)
            .where(
              scoped(scope).where(
                documents,
                and(
                  eq(documents.id, body.documentId),
                  eq(documents.ownerType, PURCHASE_REQUEST_OWNER_TYPE),
                  eq(documents.ownerId, purchaseRequestId),
                  isNull(documents.removedAt),
                ),
              ),
            );
          if (doc === undefined) throw badRequest('That file was not uploaded to this request.');
          await assertNotInfected(tx, scope, [body.documentId]);
          const attachmentId = await this.insert(tx, scope, {
            purchaseRequestId,
            documentId: body.documentId,
            kind: body.kind,
            shareWithVendors: body.shareWithVendors,
            addedBy: principal.userId,
          });
          await this.audit.record(tx, {
            action: 'procurement.pr.file_added',
            entityType: PURCHASE_REQUEST_AUDIT_ENTITY,
            entityId: purchaseRequestId,
            after: imageOf({ id: attachmentId, ...body }),
          });
          const [view] = await attachmentViews(tx, scope, purchaseRequestId, attachmentId);
          return { status: 201, response: view! };
        },
      );
      return done.response;
    });
  }

  /** Changes the marks of one file. A PATCH writes no named event: the row audit of 0700 records the change. */
  async update(
    purchaseRequestId: string,
    attachmentId: string,
    body: UpdatePurchaseRequestAttachmentBody,
    idempotencyKey: string,
  ): Promise<PurchaseRequestAttachmentView> {
    const { scope, actor } = this.caller.current();
    this.authz.assert('procurement.pr.create');
    if (body.kind === undefined && body.shareWithVendors === undefined) {
      throw badRequest('Nothing to change.');
    }
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'procurement.pr.file_update',
          key: idempotencyKey,
          body: { purchaseRequestId, attachmentId, ...body },
        },
        async () => {
          const pr = await this.lockRequest(tx, scope, purchaseRequestId);
          const row = await this.lockAttachment(tx, scope, purchaseRequestId, attachmentId);
          const kind = body.kind ?? row.kind;
          const share = body.shareWithVendors ?? row.shareWithVendors;
          assertMarks(kind, share, pr.isEmergency);
          await tx
            .update(purchaseRequestAttachments)
            .set({ kind, shareWithVendors: share })
            .where(
              scoped(scope).where(
                purchaseRequestAttachments,
                eq(purchaseRequestAttachments.id, attachmentId),
              ),
            );
          const [view] = await attachmentViews(tx, scope, purchaseRequestId, attachmentId);
          return { status: 200, response: view! };
        },
      );
      return done.response;
    });
  }

  /** Removes the link and soft-removes the document (DocumentsService checks the upload grant and canAttach again). */
  async remove(
    purchaseRequestId: string,
    attachmentId: string,
    idempotencyKey: string,
  ): Promise<void> {
    const { scope, actor } = this.caller.current();
    this.authz.assert('procurement.pr.create');
    // The versions whose quarantined bytes go once the removal commits (none on a replayed key).
    let unclean: Awaited<ReturnType<DocumentsService['removeInTransaction']>> = [];
    await withTx(this.db, scope, actor, async (tx) => {
      await withIdempotency(
        tx,
        {
          command: 'procurement.pr.file_remove',
          key: idempotencyKey,
          body: { purchaseRequestId, attachmentId },
        },
        async () => {
          await this.lockRequest(tx, scope, purchaseRequestId);
          const row = await this.lockAttachment(tx, scope, purchaseRequestId, attachmentId);
          await tx
            .delete(purchaseRequestAttachments)
            .where(
              scoped(scope).where(
                purchaseRequestAttachments,
                eq(purchaseRequestAttachments.id, attachmentId),
              ),
            );
          unclean = await this.documents.removeInTransaction(tx, scope, row.documentId);
          await this.audit.record(tx, {
            action: 'procurement.pr.file_removed',
            entityType: PURCHASE_REQUEST_AUDIT_ENTITY,
            entityId: purchaseRequestId,
            before: imageOf(row),
          });
          return { status: 204, response: null };
        },
      );
    });
    await this.documents.cleanupRemoved(unclean);
  }

  /**
   * The request, locked FOR UPDATE. 404 when unknown or outside the caller's create scope (never a 403 that would
   * confirm the id), 409 invalid_transition unless it is a draft or returned.
   */
  private async lockRequest(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<PurchaseRequestRow> {
    const [pr] = await tx
      .select()
      .from(purchaseRequests)
      .where(scoped(scope).where(purchaseRequests, eq(purchaseRequests.id, id)))
      .for('update');
    if (pr === undefined) throw notFound();
    try {
      this.authz.assert('procurement.pr.create', purchaseRequestRef(pr));
    } catch (error) {
      const reason =
        error instanceof ForbiddenException
          ? (error.getResponse() as { reason?: unknown }).reason
          : undefined;
      if (reason === 'out_of_scope') throw notFound();
      throw error;
    }
    if (!isPrEditable(pr.status)) {
      throw new ConflictException({
        code: 'invalid_transition',
        message: 'Files can be changed only while the request is a draft or returned.',
      });
    }
    return pr;
  }

  private async lockAttachment(
    tx: DbTransaction,
    scope: TxScope,
    purchaseRequestId: string,
    attachmentId: string,
  ): Promise<AttachmentRow> {
    const [row] = await tx
      .select()
      .from(purchaseRequestAttachments)
      .where(
        scoped(scope).where(
          purchaseRequestAttachments,
          and(
            eq(purchaseRequestAttachments.id, attachmentId),
            eq(purchaseRequestAttachments.purchaseRequestId, purchaseRequestId),
          ),
        ),
      )
      .for('update');
    if (row === undefined) throw attachmentNotFound();
    return row;
  }

  /** The new link's id; the same document twice is 409 conflict. */
  private async insert(
    tx: DbTransaction,
    scope: TxScope,
    values: Omit<
      typeof purchaseRequestAttachments.$inferInsert,
      'tenantId' | 'organizationId' | 'id' | 'createdAt'
    >,
  ): Promise<string> {
    try {
      const [row] = await tx
        .insert(purchaseRequestAttachments)
        .values({ ...scope, ...values })
        .returning({ id: purchaseRequestAttachments.id });
      return row!.id;
    } catch (error) {
      const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
      if (
        pg?.code === '23505' &&
        pg.constraint === 'purchase_request_attachments_tenant_pr_document_unique'
      ) {
        throw new ConflictException({
          code: 'conflict',
          message: 'This file is already attached.',
        });
      }
      throw error;
    }
  }
}
