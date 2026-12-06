// The customer's evidence files on a quotation version in the portal (C28, US-219): declare a file, send its bytes,
// read its scan state, and send a missing document after the acceptance until staff confirm. Serves the NFRs:
// - "deny-by-default": only a customer principal with a party gets in, and the version is read through the respond
//   store (the caller's tenant, acting entity and party by `portal.quotation.respond`), so anything out of reach or not
//   customer-visible is a 404. DocumentsService then asks the `evidence` owner policy's portal hook, which checks the
//   version is this customer's and Sent or Accepted;
// - "no double effects": the add route needs an Idempotency-Key, and the claim, the files, the audit and the notices
//   share one transaction.
// Files are uploaded as `evidence` of the version (owner id = version id), so assertEvidenceDocument and the sales
// order's confirm read them as they read staff evidence.
import type { Readable } from 'node:stream';

import {
  PortalAddEvidenceBodySchema,
  PortalEvidenceUploadStatusSchema,
  type CreateDocumentBody,
  type CustomerQuotationView,
  type DocumentVersionDto,
  type PortalEvidenceUploadStatus,
} from '@bos/contracts';
import { documents, documentVersions, quotations, quotationVersions, scoped } from '@bos/db';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import { DocumentsService, toVersionDto } from '../../platform/documents/documents.service';
import {
  assertEvidenceDocument,
  EVIDENCE_OWNER_TYPE,
} from '../../platform/documents/evidence-document';
import { NotifyService } from '../../platform/notify/notify.service';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { readEvidenceState } from '../quotations/outcome/evidence-state';
import { insertPortalEvidenceFiles } from '../quotations/outcome/portal-evidence-files';
import { assertMayUpload, notifyEvidenceUploaded } from './portal-evidence.shared';
import { notAnswerable } from './portal-respond.service';
import { assertCustomerCaller, PortalCaller, PortalTxActor } from './portal.caller';
import {
  isClosedToCustomer,
  isPortalVisible,
  PortalService,
  quotationClosed,
} from './portal.service';
import {
  PORTAL_RESPOND_STORE,
  type PortalRespondStore,
  type PortalVersionHead,
} from './portal.store';

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Quotation not found' });
const notAccepted = () =>
  new ConflictException({
    code: 'quotation_not_accepted',
    message: 'This quotation is not accepted yet',
  });

@Injectable()
export class PortalEvidenceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PortalCaller,
    private readonly txActor: PortalTxActor,
    @Inject(PORTAL_RESPOND_STORE) private readonly store: PortalRespondStore,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly portal: PortalService,
  ) {}

  /** `POST :id/evidence-files`: declares one file; returns where to PUT its bytes. */
  async createUpload(
    versionId: string,
    body: Pick<CreateDocumentBody, 'filename' | 'declaredMime' | 'sizeBytes'>,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    const p = this.gate();
    const created = await withTx(this.db, scopeOf(p), this.txActor.current(), async (tx) => {
      const head = await this.visibleHead(tx, p, versionId);
      if (head.status !== 'sent' && head.status !== 'accepted') throw notAnswerable(head.status);
      return this.documents.create(tx, {
        ...body,
        ownerType: EVIDENCE_OWNER_TYPE,
        ownerId: versionId,
      });
    });
    return {
      documentId: created.documentId,
      versionId: created.versionId,
      uploadPath: `/v1/portal/quotations/${versionId}/evidence-files/${created.documentId}/versions/${created.versionId}/content`,
    };
  }

  /** `PUT :id/evidence-files/:docId/versions/:verId/content`: the raw bytes of a file the caller declared. */
  async receiveUpload(
    versionId: string,
    documentId: string,
    documentVersionId: string,
    src: Readable,
    contentLength: number,
  ): Promise<DocumentVersionDto> {
    const p = this.gate();
    const scope = scopeOf(p);
    await withTx(
      this.db,
      scope,
      this.txActor.current(),
      async (tx) => {
        await this.visibleHead(tx, p, versionId);
        const [own] = await tx
          .select({ id: documents.id })
          .from(documents)
          .innerJoin(documentVersions, eq(documentVersions.documentId, documents.id))
          .where(
            scoped(scope).where(
              documents,
              and(
                eq(documents.id, documentId),
                eq(documents.ownerType, EVIDENCE_OWNER_TYPE),
                eq(documents.ownerId, versionId),
                eq(documentVersions.id, documentVersionId),
                eq(documentVersions.uploadedBy, p.userId),
                isNull(documents.removedAt),
              ),
            ),
          )
          .limit(1);
        if (own === undefined) throw notFound();
      },
      READ_ONLY,
    );
    return this.documents.receiveContent(documentVersionId, src, contentLength, {
      documentId,
      who: { scope, actor: this.txActor.current() },
    });
  }

  /** `GET :id/evidence-files/:documentId`: the scan state of a file the caller uploaded to this version. */
  async uploadStatus(versionId: string, documentId: string): Promise<PortalEvidenceUploadStatus> {
    const p = this.gate();
    const scope = scopeOf(p);
    const newest = await withTx(
      this.db,
      scope,
      this.txActor.current(),
      async (tx) => {
        await this.visibleHead(tx, p, versionId);
        const [doc] = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(
            scoped(scope).where(
              documents,
              and(
                eq(documents.id, documentId),
                eq(documents.ownerType, EVIDENCE_OWNER_TYPE),
                eq(documents.ownerId, versionId),
                eq(documents.createdBy, p.userId),
                isNull(documents.removedAt),
              ),
            ),
          )
          .limit(1);
        if (doc === undefined) throw notFound();
        const [version] = await tx
          .select()
          .from(documentVersions)
          .where(scoped(scope).where(documentVersions, eq(documentVersions.documentId, doc.id)))
          .orderBy(desc(documentVersions.version))
          .limit(1);
        if (version === undefined) throw notFound();
        return toVersionDto(version);
      },
      READ_ONLY,
    );
    return PortalEvidenceUploadStatusSchema.parse({
      documentId,
      versionId: newest.id,
      status: newest.status,
      scannedAt: newest.scannedAt,
    });
  }

  /** `POST :id/evidence`: a missing document after the acceptance, until staff confirm. 201 with the view. */
  async add(
    versionId: string,
    idempotencyKey: string | undefined,
    body: unknown,
  ): Promise<CustomerQuotationView> {
    const p = this.gate();
    const key = requireIdempotencyKey(idempotencyKey);
    const parsed = parseOr400(PortalAddEvidenceBodySchema, body);
    assertMayUpload(p);
    const scope = scopeOf(p);
    const done = await withTx(this.db, scope, this.txActor.current(), (tx) =>
      withIdempotency(
        tx,
        { command: 'portal.quotation.evidence', key, body: { id: versionId, ...parsed } },
        async () => {
          const head = await this.visibleHead(tx, p, versionId);
          if (head.status !== 'accepted') throw notAccepted();
          // The lock order of the outcome core's lockVersion, so this add is ordered against a staff confirmEvidence.
          await tx
            .select({ id: quotations.id })
            .from(quotations)
            .where(scoped(scope).where(quotations, eq(quotations.id, head.quotationId)))
            .for('update');
          await tx
            .select({ id: quotationVersions.id })
            .from(quotationVersions)
            .where(scoped(scope).where(quotationVersions, eq(quotationVersions.id, versionId)))
            .for('update');
          const state = await readEvidenceState(tx, scope, versionId);
          if (state === undefined) throw notAccepted();
          if (state.status === 'confirmed') {
            throw new ConflictException({
              code: 'evidence_already_confirmed',
              message: 'The evidence of this acceptance is already confirmed',
            });
          }
          const documentIds = parsed.evidence.flatMap((e) => e.documentIds);
          for (const id of documentIds) await assertEvidenceDocument(tx, scope, id, versionId);
          await insertPortalEvidenceFiles(tx, scope, {
            versionId,
            uploadedBy: p.userId,
            evidence: parsed.evidence,
          });
          await this.audit.record(tx, {
            action: 'quotation.evidence_uploaded',
            entityType: 'quotation_versions',
            entityId: versionId,
            before: null,
            after: {
              quotationId: head.quotationId,
              evidence: parsed.evidence.map((e) => ({
                kind: e.kind,
                documentIds: e.documentIds,
                reference: e.reference ?? null,
                date: e.date ?? null,
              })),
            },
          });
          await notifyEvidenceUploaded(tx, this.notify, scope, {
            versionId,
            quotationId: head.quotationId,
            number: head.number,
            documentIds,
          });
          return { status: 201, response: { id: versionId } };
        },
      ),
    );
    // The notices were queued in the transaction; wake the drainer now that it committed.
    if (!done.replayed) await this.notify.nudge();
    // A fresh read, so a replay also answers today's view.
    return this.portal.get(versionId);
  }

  /** The caller, checked before anything else: a customer principal with a party, or 403. */
  private gate(): Principal {
    const p = this.caller.current();
    assertCustomerCaller(p);
    return p;
  }

  /** The version head, as accept reads it: a closed quotation is 409, anything out of reach or hidden 404. */
  private async visibleHead(
    tx: DbTransaction,
    p: Principal,
    versionId: string,
  ): Promise<PortalVersionHead> {
    const head = await this.store.findHead(tx, p, versionId);
    if (head !== undefined && isClosedToCustomer(head)) throw quotationClosed();
    if (head === undefined || !isPortalVisible(head)) throw notFound();
    return head;
  }
}

/** The acting entity: the respond store reads only there, so the files are written there too. */
const scopeOf = (p: Principal): TxScope => ({
  tenantId: p.tenantId,
  organizationId: p.organizationId,
});
