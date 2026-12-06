// Checks of a purchase request that need the database but no service state (unit S01), kept out of
// PurchaseRequestsService so its constructor (built by position in tests) does not change:
// - assertProjectForRequest: the project of a create or edit is a project of the acting entity the requester reads;
// - assertReadyToSubmit: no attached file is infected, an emergency request has clean emergency evidence, and the
//   entity has a published emergency review workflow.
import {
  documents,
  documentVersions,
  projects,
  purchaseRequestAttachments,
  scoped,
  workflowDefinitions,
  workflowVersions,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import {
  assertNotInfected,
  newestNonRejected,
} from '../../../platform/documents/documents.service';
import { isTeamMember } from '../../pm/pm-access';
import { EMERGENCY_REVIEW_DOCUMENT_TYPE } from '../receipts/emergency-review';

/**
 * The project of a create or edit is a project of the acting entity that the requester reads: `project.read` at
 * `all`, or they manage it, or they are on its team (the reach of assertProjectReach). One message for "missing"
 * and "not readable", so nothing leaks. No project is always fine.
 */
export async function assertProjectForRequest(
  tx: DbTransaction,
  scope: TxScope,
  principal: Principal,
  projectId: string | null | undefined,
): Promise<void> {
  if (projectId === null || projectId === undefined) return;
  const refuse = () =>
    new BadRequestException({
      code: 'bad_request',
      message: 'Choose a project you can see in this company, or leave it blank.',
    });
  const [row] = await tx
    .select({ id: projects.id, projectManagerUserId: projects.projectManagerUserId })
    .from(projects)
    .where(scoped(scope).where(projects, eq(projects.id, projectId)))
    .limit(1);
  if (row === undefined) throw refuse();
  const d = can(principal, 'project.read');
  if (d.allowed && d.scope === 'all') return;
  if (
    d.allowed &&
    (principal.userId === row.projectManagerUserId ||
      (await isTeamMember(tx, scope, projectId, principal.userId)))
  ) {
    return;
  }
  throw refuse();
}

/**
 * What a submit needs of the request's files, in this order: no file is infected (409 document_infected); an
 * emergency request has at least one clean file marked emergency evidence (422 evidence_required); and its entity
 * has a published emergency review workflow (409 approval_workflow_missing).
 */
export async function assertReadyToSubmit(
  tx: DbTransaction,
  scope: TxScope,
  pr: { id: string; isEmergency: boolean },
): Promise<void> {
  const rows = await tx
    .select({
      documentId: purchaseRequestAttachments.documentId,
      kind: purchaseRequestAttachments.kind,
    })
    .from(purchaseRequestAttachments)
    .where(
      scoped(scope).where(
        purchaseRequestAttachments,
        eq(purchaseRequestAttachments.purchaseRequestId, pr.id),
      ),
    );
  await assertNotInfected(
    tx,
    scope,
    rows.map((r) => r.documentId),
  );
  if (!pr.isEmergency) return;

  const evidenceIds = rows.filter((r) => r.kind === 'emergency_evidence').map((r) => r.documentId);
  const live =
    evidenceIds.length === 0
      ? []
      : await tx
          .select({ id: documents.id })
          .from(documents)
          .where(
            scoped(scope).where(
              documents,
              and(inArray(documents.id, evidenceIds), isNull(documents.removedAt)),
            ),
          );
  const versions =
    live.length === 0
      ? []
      : await tx
          .select({
            documentId: documentVersions.documentId,
            version: documentVersions.version,
            status: documentVersions.status,
          })
          .from(documentVersions)
          .where(
            scoped(scope).where(
              documentVersions,
              inArray(
                documentVersions.documentId,
                live.map((d) => d.id),
              ),
            ),
          );
  const hasCleanEvidence = live.some(
    (d) => newestNonRejected(versions.filter((v) => v.documentId === d.id))?.status === 'clean',
  );
  if (!hasCleanEvidence) {
    throw new UnprocessableEntityException({
      code: 'evidence_required',
      message: 'Add at least one file marked Emergency evidence before you submit.',
    });
  }

  const [published] = await tx
    .select({ id: workflowDefinitions.id })
    .from(workflowDefinitions)
    .innerJoin(workflowVersions, eq(workflowVersions.id, workflowDefinitions.currentVersionId))
    .where(
      and(
        eq(workflowDefinitions.tenantId, scope.tenantId),
        eq(workflowDefinitions.organizationId, scope.organizationId),
        eq(workflowDefinitions.documentType, EMERGENCY_REVIEW_DOCUMENT_TYPE),
        eq(workflowVersions.status, 'published'),
      ),
    )
    .limit(1);
  if (published === undefined) {
    throw new ConflictException({
      code: 'approval_workflow_missing',
      message:
        'Emergency requests cannot be submitted yet: the emergency review workflow is not set up for this company. Ask an administrator to publish it.',
    });
  }
}
