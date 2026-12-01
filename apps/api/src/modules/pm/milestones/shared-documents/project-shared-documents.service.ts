// What staff share with the customer on a project (US-219), and the customer's download of it (P5-U7's portal route
// calls issueCustomerLink). A row in project_shared_documents IS the publication: there is no status column, so
// revoke deletes the row (the audit trigger keeps the history). Only a file that already belongs to this project
// may be published, so a document id from elsewhere in the entity (another customer's invoice, a vendor's bank
// evidence, another project's file) can never reach this customer through the portal.
import { PortalSharedDocumentKindSchema, type SignedLinkDto } from '@bos/contracts';
import { documents, pmWorkItems, projects, projectSharedDocuments, scoped } from '@bos/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';

import { DB, type Db } from '../../../../platform/db/db.module';
import { type DbTransaction, READ_ONLY, type TxScope, withTx } from '../../../../platform/db/tx';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import {
  assertProjectEditable,
  assertProjectReach,
  loadProject,
  lockProject,
} from '../../pm-access';
import { notFound, unprocessable } from '../../pm-errors';
import { withPmTx } from '../../pm-tx';
import { PmCaller } from '../../pm.caller';
import {
  PM_WORK_ITEM_OWNER_TYPE,
  PROJECT_SHARED_DOCUMENT_OWNER_TYPE,
} from './pm-document-owner.policies';

const Id = z.guid();

/** Publish body. `kind` is the 0224 CHECK list (the contract's PORTAL_SHARED_DOCUMENT_KINDS mirrors it). */
export const PublishSharedDocumentBodySchema = z.strictObject({
  documentId: Id,
  kind: PortalSharedDocumentKindSchema,
});
export type PublishSharedDocumentBody = z.infer<typeof PublishSharedDocumentBodySchema>;

type SharedRow = typeof projectSharedDocuments.$inferSelect;

export interface ProjectSharedDocumentDto {
  id: string;
  projectId: string;
  documentId: string;
  kind: SharedRow['kind'];
  sharedBy: SharedRow['sharedBy'];
  sharedByUserId: string;
  createdAt: string;
}

export interface CustomerLinkRequest {
  projectId: string;
  documentId: string;
  /** The portal caller's own party; never read from a request body. */
  customerPartyId: string;
}

/** One refusal body for the customer download, whatever the reason, so nothing leaks about the file. */
const CUSTOMER_LINK_NOT_FOUND = 'File not found';

function toDto(row: SharedRow): ProjectSharedDocumentDto {
  return {
    id: row.id,
    projectId: row.projectId,
    documentId: row.documentId,
    kind: row.kind,
    sharedBy: row.sharedBy,
    sharedByUserId: row.sharedByUserId,
    createdAt: row.createdAt.toISOString(),
  };
}

function notInProject() {
  return unprocessable(
    'documentId',
    'document_not_in_project',
    'Only a file uploaded to this project or one of its work items can be shared.',
  );
}

/** Whether the document's owner is this project or one of its work items. */
async function ownedByProject(
  tx: DbTransaction,
  scope: TxScope,
  projectId: string,
  owner: { ownerType: string; ownerId: string },
): Promise<boolean> {
  if (owner.ownerType === PROJECT_SHARED_DOCUMENT_OWNER_TYPE) return owner.ownerId === projectId;
  if (owner.ownerType !== PM_WORK_ITEM_OWNER_TYPE) return false;
  const [item] = await tx
    .select({ projectId: pmWorkItems.projectId })
    .from(pmWorkItems)
    .where(scoped(scope).where(pmWorkItems, eq(pmWorkItems.id, owner.ownerId)));
  return item?.projectId === projectId;
}

@Injectable()
export class ProjectSharedDocumentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PmCaller,
    private readonly documents: DocumentsService,
  ) {}

  async list(projectId: string): Promise<{ items: ProjectSharedDocumentDto[] }> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const project = await loadProject(tx, scope, projectId);
        await assertProjectReach(tx, scope, principal, 'project.read', project, {
          onDeny: 'not_found',
        });
        const rows = await tx
          .select()
          .from(projectSharedDocuments)
          .where(
            scoped(scope).where(
              projectSharedDocuments,
              eq(projectSharedDocuments.projectId, projectId),
            ),
          )
          .orderBy(asc(projectSharedDocuments.createdAt), asc(projectSharedDocuments.id));
        return { items: rows.map(toDto) };
      },
      READ_ONLY,
    );
  }

  /**
   * Publishes a file of this project to its customer. Publishing a file that is already shared returns the existing
   * row unchanged (its first `kind` stays): a retried request must not fail, and changing the kind is a revoke and
   * a new publish.
   */
  async publish(
    projectId: string,
    body: PublishSharedDocumentBody,
  ): Promise<ProjectSharedDocumentDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withPmTx(this.db, scope, actor, async (tx) => {
      const project = await lockProject(tx, scope, projectId);
      await assertProjectReach(tx, scope, principal, 'project.milestone.write', project, {
        onDeny: 'forbidden',
      });
      assertProjectEditable(project);

      const [document] = await tx
        .select({
          ownerType: documents.ownerType,
          ownerId: documents.ownerId,
          currentVersionId: documents.currentVersionId,
          removedAt: documents.removedAt,
        })
        .from(documents)
        .where(scoped(scope).where(documents, eq(documents.id, body.documentId)));
      // A document outside the entity is answered like a foreign one: whether it exists is not this caller's to learn.
      if (document === undefined || !(await ownedByProject(tx, scope, projectId, document))) {
        throw notInProject();
      }
      if (document.removedAt !== null || document.currentVersionId === null) {
        throw unprocessable(
          'documentId',
          'document_not_clean',
          'This file was removed or has not passed the virus scan yet.',
        );
      }

      const where = scoped(scope).where(
        projectSharedDocuments,
        and(
          eq(projectSharedDocuments.projectId, projectId),
          eq(projectSharedDocuments.documentId, body.documentId),
        ),
      );
      const [existing] = await tx.select().from(projectSharedDocuments).where(where);
      if (existing !== undefined) return toDto(existing);
      const [row] = await tx
        .insert(projectSharedDocuments)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          projectId,
          documentId: body.documentId,
          kind: body.kind,
          sharedBy: 'staff',
          sharedByUserId: principal.userId,
        })
        .returning();
      if (row === undefined) throw new Error('pm shared documents: the insert returned no row');
      return toDto(row);
    });
  }

  /** Takes the file off the customer's view. 404 when it was not shared. */
  async revoke(projectId: string, documentId: string): Promise<void> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    await withPmTx(this.db, scope, actor, async (tx) => {
      const project = await lockProject(tx, scope, projectId);
      await assertProjectReach(tx, scope, principal, 'project.milestone.write', project, {
        onDeny: 'forbidden',
      });
      assertProjectEditable(project);
      const deleted = await tx
        .delete(projectSharedDocuments)
        .where(
          scoped(scope).where(
            projectSharedDocuments,
            and(
              eq(projectSharedDocuments.projectId, projectId),
              eq(projectSharedDocuments.documentId, documentId),
            ),
          ),
        )
        .returning({ id: projectSharedDocuments.id });
      if (deleted.length === 0) throw notFound('Shared document');
    });
  }

  /**
   * A download link for a customer (P5-U7's portal route, which has already checked the caller is a customer user
   * of `customerPartyId` acting in `scope`). 404 unless the project is this customer's and the file is shared on it;
   * then DocumentsService.issueLinkForOwner with the document's own owner, which refuses a removed file and one whose
   * newest version is not clean. Mirrors portal-billing's documentLink. One statement, outside a transaction (as
   * issueLinkForOwner reads): it reads only, and needs no actor, which a caller with only a scope does not have.
   */
  async issueCustomerLink(scope: TxScope, input: CustomerLinkRequest): Promise<SignedLinkDto> {
    const ids = [input.projectId, input.documentId, input.customerPartyId];
    if (!ids.every((id) => Id.safeParse(id).success)) {
      throw new NotFoundException(CUSTOMER_LINK_NOT_FOUND);
    }
    const s = scoped(scope);
    const [shared] = await this.db
      .select({ ownerType: documents.ownerType, ownerId: documents.ownerId })
      .from(projectSharedDocuments)
      .innerJoin(
        projects,
        and(
          eq(projects.tenantId, projectSharedDocuments.tenantId),
          eq(projects.organizationId, projectSharedDocuments.organizationId),
          eq(projects.id, projectSharedDocuments.projectId),
        ),
      )
      .innerJoin(
        documents,
        and(
          eq(documents.tenantId, projectSharedDocuments.tenantId),
          eq(documents.organizationId, projectSharedDocuments.organizationId),
          eq(documents.id, projectSharedDocuments.documentId),
        ),
      )
      .where(
        and(
          s.where(
            projectSharedDocuments,
            and(
              eq(projectSharedDocuments.projectId, input.projectId),
              eq(projectSharedDocuments.documentId, input.documentId),
            ),
          ),
          s.where(projects, eq(projects.customerPartyId, input.customerPartyId)),
        ),
      )
      .limit(1);
    if (shared === undefined) throw new NotFoundException(CUSTOMER_LINK_NOT_FOUND);
    try {
      return await this.documents.issueLinkForOwner(
        scope,
        { ownerType: shared.ownerType, ownerId: shared.ownerId },
        input.documentId,
      );
    } catch (error) {
      // Its own 404 has another message; keep this route's refusal the one body.
      if (error instanceof NotFoundException) throw new NotFoundException(CUSTOMER_LINK_NOT_FOUND);
      throw error;
    }
  }
}
