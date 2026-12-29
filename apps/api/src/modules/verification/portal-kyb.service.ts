import type { Readable } from 'node:stream';

import {
  ALLOWED_MIME,
  ChecklistItemSchema,
  MAX_UPLOAD_BYTES,
  PortalKybDocTypeSchema,
  PortalKybResponseSchema,
  type ChecklistItem,
  type DocumentVersionDto,
  type PortalKybChecklistItem,
  type PortalKybDocument,
  type PortalKybDocType,
  type PortalKybResponse,
  type PortalKybUploadResponse,
  type VerificationStatus,
} from '@bos/contracts';
import { documentVersions, documents, verificationCases } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { DocumentsService, type DownloadHandle } from '../../platform/documents/documents.service';
import { ScanQueueDeferredError } from '../../platform/documents/scan-queue-deferred.error';
import { VerificationCaller } from './verification.caller';
import {
  attachDocument,
  checklistKeysFor,
  defaultChecklistFor,
  isPortalUploadable,
} from './verification.rules';
import { VERIFICATION_OWNER_TYPE } from './verification.types';

const Id = z.guid();
const DOCUMENT_NOT_FOUND = 'Document not found';
const FORBIDDEN = {
  code: 'forbidden',
  message: 'Forbidden',
  reason: 'no_permission',
} as const;

const conflict = (message: string) => new ConflictException({ code: 'conflict', message });
const notFoundDocument = () =>
  new NotFoundException({ code: 'not_found', message: DOCUMENT_NOT_FOUND });

function forbidden(principal: Principal): void {
  if (principal.orgKind !== 'customer' || !principal.partyId) {
    throw new ForbiddenException(FORBIDDEN);
  }
  if (!principal.roles.includes('customer_admin')) {
    throw new ForbiddenException(FORBIDDEN);
  }
  const decision = can(principal, 'portal.users.manage');
  if (!decision.allowed) {
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: decision.reason,
    });
  }
}

function allowedMime(contentType: string): string {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!(ALLOWED_MIME as readonly string[]).includes(mime)) {
    throw new UnsupportedMediaTypeException(
      `File type ${mime || '(none)'} is not allowed. Allowed: ${ALLOWED_MIME.join(', ')}`,
    );
  }
  return mime;
}

function portalDocTypeOf(key: ChecklistItem['key']): PortalKybDocType | null {
  return PortalKybDocTypeSchema.safeParse(key).success ? (key as PortalKybDocType) : null;
}

function evidenceFor(documentId: string, version: DocumentVersionDto): ChecklistItem['evidence'] {
  return {
    documentId,
    documentVersionId: version.id,
    versionNumber: version.version,
    expiresOn: null,
  };
}

@Injectable()
export class PortalKybService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    private readonly caller: VerificationCaller,
  ) {}

  async get(): Promise<PortalKybResponse> {
    const { scope, actor, principal } = this.caller.current();
    forbidden(principal);
    const partyId = principal.partyId as string;
    return withTx(this.db, scope, actor, async (tx) => this.read(tx, scope, partyId), READ_ONLY);
  }

  async upload(input: {
    docType: PortalKybDocType;
    filename: string;
    contentType: string;
    sizeBytes: number;
    stream: Readable;
  }): Promise<PortalKybUploadResponse> {
    const { scope, actor, principal } = this.caller.current();
    forbidden(principal);
    if (!checklistKeysFor('customer').includes(input.docType)) {
      throw new UnprocessableEntityException({
        code: 'not_on_checklist',
        message: `${input.docType} is not on the checklist of a customer case`,
      });
    }
    const declaredMime = allowedMime(input.contentType);
    if (!Number.isInteger(input.sizeBytes) || input.sizeBytes <= 0) {
      throw new BadRequestException({ code: 'bad_request', message: 'The file is empty' });
    }
    if (input.sizeBytes > MAX_UPLOAD_BYTES) {
      throw new PayloadTooLargeException(`File is larger than ${MAX_UPLOAD_BYTES} bytes`);
    }

    const caseId = await withTx(this.db, scope, actor, (tx) =>
      this.ensureCase(tx, scope, actor, principal),
    );
    const created = await withTx(this.db, scope, actor, (tx) =>
      this.documents.create(tx, {
        ownerType: VERIFICATION_OWNER_TYPE,
        ownerId: caseId,
        filename: input.filename,
        declaredMime,
        sizeBytes: input.sizeBytes,
      }),
    );

    let received: DocumentVersionDto;
    try {
      received = await this.documents.receiveContent(
        created.versionId,
        input.stream,
        input.sizeBytes,
        { documentId: created.documentId, who: { scope, actor } },
      );
    } catch (error) {
      if (error instanceof ScanQueueDeferredError) {
        received = error.version;
      } else {
        throw error;
      }
    }

    const finished = await withTx(this.db, scope, actor, (tx) =>
      this.attachToCase(tx, scope, actor, principal, {
        caseId,
        docType: input.docType,
        documentId: created.documentId,
        versionId: created.versionId,
      }),
    );

    return {
      documentId: created.documentId,
      versionId: created.versionId,
      docType: input.docType,
      filename: input.filename,
      uploadedAt: received.createdAt,
      status: received.status,
      caseStatus: finished.caseStatus,
      resetForReverification: finished.resetForReverification,
    };
  }

  async file(documentId: string): Promise<DownloadHandle> {
    const { scope, actor, principal } = this.caller.current();
    forbidden(principal);
    const partyId = principal.partyId as string;
    const found = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        if (!Id.safeParse(documentId).success) throw notFoundDocument();
        const [caseRow] = await tx
          .select({ id: verificationCases.id })
          .from(verificationCases)
          .where(
            and(
              eq(verificationCases.tenantId, scope.tenantId),
              eq(verificationCases.partyId, partyId),
              eq(verificationCases.partyKind, 'customer'),
            ),
          )
          .limit(1);
        if (caseRow === undefined) throw notFoundDocument();
        const [doc] = await tx
          .select({ id: documents.id, organizationId: documents.organizationId })
          .from(documents)
          .where(
            and(
              eq(documents.tenantId, scope.tenantId),
              eq(documents.id, documentId),
              eq(documents.ownerType, VERIFICATION_OWNER_TYPE),
              eq(documents.ownerId, caseRow.id),
              isNull(documents.removedAt),
            ),
          )
          .limit(1);
        if (doc === undefined) throw notFoundDocument();
        return {
          caseId: caseRow.id,
          documentId: doc.id,
          scope: { tenantId: scope.tenantId, organizationId: doc.organizationId },
        };
      },
      READ_ONLY,
    );

    try {
      const link = await this.documents.issueLinkForOwner(
        found.scope,
        { ownerType: VERIFICATION_OWNER_TYPE, ownerId: found.caseId },
        found.documentId,
      );
      const token = /^\/v1\/files\/([A-Za-z0-9._~-]+)$/.exec(link.url)?.[1];
      if (token === undefined) throw new Error('Unexpected owner download link');
      return await this.documents.openDownload(token);
    } catch (error) {
      if (error instanceof NotFoundException) throw notFoundDocument();
      throw error;
    }
  }

  private async read(
    tx: DbTransaction,
    scope: TxScope,
    partyId: string,
  ): Promise<PortalKybResponse> {
    const [row] = await tx
      .select()
      .from(verificationCases)
      .where(
        and(
          eq(verificationCases.tenantId, scope.tenantId),
          eq(verificationCases.partyId, partyId),
          eq(verificationCases.partyKind, 'customer'),
        ),
      )
      .limit(1);
    if (row === undefined) {
      const checklist: PortalKybChecklistItem[] = defaultChecklistFor('customer').flatMap(
        (item): PortalKybChecklistItem[] => {
          const key = portalDocTypeOf(item.key);
          if (key === null) return [];
          return [
            {
              key,
              required: item.required,
              status: item.status,
              documentId: item.documentId,
              expiresOn: item.expiresOn,
              rejectionReason: null,
            },
          ];
        },
      );
      return PortalKybResponseSchema.parse({
        status: null,
        checklist,
        documents: [],
        decisionNote: null,
      });
    }
    const items = ChecklistItemSchema.array().parse(row.checklist);
    const checklist = items.map((item) => ({
      key: item.key,
      required: item.required,
      status: item.status,
      documentId: item.documentId,
      expiresOn: item.expiresOn,
      rejectionReason: item.status === 'rejected' ? (item.review?.comment ?? null) : null,
    }));
    const rows = await tx
      .select({
        documentId: documents.id,
        createdAt: documents.createdAt,
        versionId: documentVersions.id,
        version: documentVersions.version,
        filename: documentVersions.filename,
        status: documentVersions.status,
        uploadedAt: documentVersions.createdAt,
      })
      .from(documents)
      .innerJoin(
        documentVersions,
        and(
          eq(documentVersions.tenantId, documents.tenantId),
          eq(documentVersions.documentId, documents.id),
        ),
      )
      .where(
        and(
          eq(documents.tenantId, scope.tenantId),
          eq(documents.ownerType, VERIFICATION_OWNER_TYPE),
          eq(documents.ownerId, row.id),
          isNull(documents.removedAt),
        ),
      )
      .orderBy(desc(documents.createdAt), desc(documentVersions.version));

    const newest = new Map<string, (typeof rows)[number]>();
    for (const candidate of rows) {
      const seen = newest.get(candidate.documentId);
      if (seen === undefined || candidate.version > seen.version) {
        newest.set(candidate.documentId, candidate);
      }
    }
    const itemByDocument = new Map(
      items.filter((item) => item.documentId !== null).map((item) => [item.documentId, item]),
    );
    const uploaded: PortalKybDocument[] = [...newest.values()]
      .filter((doc) => doc.status !== 'awaiting_content' && doc.status !== 'rejected')
      .map((doc) => {
        const item = itemByDocument.get(doc.documentId);
        return {
          documentId: doc.documentId,
          documentVersionId: doc.versionId,
          docType: item === undefined ? null : portalDocTypeOf(item.key),
          filename: doc.filename,
          uploadedAt: doc.uploadedAt.toISOString(),
          status: doc.status,
          reviewStatus: item?.status ?? null,
          rejectionReason:
            item !== undefined && item.status === 'rejected'
              ? (item.review?.comment ?? null)
              : null,
        };
      });

    return PortalKybResponseSchema.parse({
      status: row.status,
      checklist,
      documents: uploaded,
      decisionNote: row.reason,
    });
  }

  private async ensureCase(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    principal: Principal,
  ): Promise<string> {
    const partyId = principal.partyId as string;
    const now = new Date();
    const inserted = await tx
      .insert(verificationCases)
      .values({
        tenantId: scope.tenantId,
        partyId,
        partyKind: 'customer',
        status: 'submitted',
        reviewPolicy: 'document_review_v1',
        reviewRound: 1,
        checklist: [...defaultChecklistFor('customer')],
        submittedByUserId: principal.userId,
        submittedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: [verificationCases.tenantId, verificationCases.partyId] })
      .returning({ id: verificationCases.id });
    const created = inserted[0];
    if (created !== undefined) {
      await this.audit.record(tx, {
        action: 'verification.created',
        entityType: 'verification_case',
        entityId: created.id,
        after: { partyId, partyKind: 'customer', status: 'submitted' },
        meta: { via: 'portal', actorUserId: actor.id },
      });
      return created.id;
    }
    const [row] = await tx
      .select()
      .from(verificationCases)
      .where(
        and(eq(verificationCases.tenantId, scope.tenantId), eq(verificationCases.partyId, partyId)),
      )
      .for('update');
    if (row === undefined) throw new NotFoundException('Verification case not found');
    if (row.partyKind !== 'customer') throw notFoundDocument();
    if (!isPortalUploadable(row.status)) {
      throw conflict(`A case in status ${row.status} cannot be changed`);
    }
    return row.id;
  }

  private async attachToCase(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    principal: Principal,
    input: { caseId: string; docType: PortalKybDocType; documentId: string; versionId: string },
  ): Promise<{ caseStatus: VerificationStatus; resetForReverification: boolean }> {
    const [row] = await tx
      .select()
      .from(verificationCases)
      .where(
        and(
          eq(verificationCases.tenantId, scope.tenantId),
          eq(verificationCases.id, input.caseId),
          eq(verificationCases.partyId, principal.partyId as string),
          eq(verificationCases.partyKind, 'customer'),
        ),
      )
      .for('update');
    if (row === undefined) throw new NotFoundException('Verification case not found');
    if (!isPortalUploadable(row.status)) {
      throw conflict(`A case in status ${row.status} cannot be changed`);
    }

    const before = ChecklistItemSchema.array().parse(row.checklist);
    const previousStatus = row.status;
    const resetAll = previousStatus !== 'submitted';
    const resetForReverification = previousStatus === 'approved' || previousStatus === 'rejected';
    const versions = await this.documents.listForOwner(
      scope,
      VERIFICATION_OWNER_TYPE,
      input.caseId,
      tx,
    );
    const latest = new Map<string, DocumentVersionDto>();
    for (const version of versions) {
      if (version.status === 'rejected') continue;
      const seen = latest.get(version.documentId);
      if (seen === undefined || version.version > seen.version) {
        latest.set(version.documentId, version);
      }
    }

    let after: ChecklistItem[];
    if (resetAll) {
      after = before.map((item) => {
        if (item.key === input.docType) {
          const version = latest.get(input.documentId);
          return {
            ...item,
            status: 'provided' as const,
            documentId: input.documentId,
            expiresOn: null,
            evidence: version === undefined ? null : evidenceFor(input.documentId, version),
            review: null,
          };
        }
        if (item.documentId === null) {
          return {
            ...item,
            status: 'missing' as const,
            documentId: null,
            expiresOn: null,
            evidence: null,
            review: null,
          };
        }
        const version = latest.get(item.documentId);
        return {
          ...item,
          status: 'provided' as const,
          evidence: version === undefined ? null : evidenceFor(item.documentId, version),
          review: null,
        };
      });
    } else {
      after = attachDocument(before, input.docType, input.documentId, null).map((item) => {
        if (item.key !== input.docType) return item;
        const version = latest.get(input.documentId);
        return {
          ...item,
          status: 'provided' as const,
          evidence: version === undefined ? null : evidenceFor(input.documentId, version),
          review: null,
        };
      });
    }

    const now = new Date();
    const updated = await updateVersioned(tx, verificationCases, input.caseId, row.version, {
      checklist: after,
      status: 'submitted',
      submittedByUserId: principal.userId,
      submittedAt: now,
      reviewerUserId: null,
      decidedAt: null,
      reason: null,
      ...(resetAll ? { reviewRound: row.reviewRound + 1 } : {}),
      updatedAt: now,
    });

    await this.audit.record(tx, {
      action: 'verification.checklist_updated',
      entityType: 'verification_case',
      entityId: input.caseId,
      before: before.find((item) => item.key === input.docType) ?? null,
      after: after.find((item) => item.key === input.docType) ?? null,
      meta: {
        key: input.docType,
        documentId: input.documentId,
        via: 'portal',
        previousStatus,
        status: updated.status,
        resetForReverification,
        actorUserId: actor.id,
      },
    });

    return { caseStatus: updated.status, resetForReverification };
  }
}
