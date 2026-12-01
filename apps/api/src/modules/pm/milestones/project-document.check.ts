// The one test a file passes before a project lets it out: before staff publish it to the customer, and before a
// customer sign-off rests on it as evidence. It must belong to this project (so a document id from elsewhere in the
// entity, such as another customer's invoice or another project's file, never reaches this customer or settles this
// milestone), and the version a download would serve must be clean. That is the NEWEST version by number, whatever
// its status, exactly as DocumentsService.issueLinkForOwner decides: `current_version_id` stays on an older clean
// version when a newer one is quarantined or infected, so it cannot be the test.
import { documents, documentVersions, pmWorkItems, scoped } from '@bos/db';
import { desc, eq } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import {
  PM_WORK_ITEM_OWNER_TYPE,
  PROJECT_SHARED_DOCUMENT_OWNER_TYPE,
} from './shared-documents/pm-document-owner.policies';

export type ProjectDocumentCheck = 'ok' | 'not_in_project' | 'not_clean';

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

/**
 * `projectId` must be the id read from the project row (canonical lower case), not a route string. A document
 * outside the scope is answered `not_in_project`, like a foreign one: whether it exists is not the caller's to learn.
 */
export async function checkProjectDocument(
  tx: DbTransaction,
  scope: TxScope,
  projectId: string,
  documentId: string,
): Promise<ProjectDocumentCheck> {
  const [document] = await tx
    .select({
      ownerType: documents.ownerType,
      ownerId: documents.ownerId,
      removedAt: documents.removedAt,
    })
    .from(documents)
    .where(scoped(scope).where(documents, eq(documents.id, documentId)));
  if (document === undefined || !(await ownedByProject(tx, scope, projectId, document))) {
    return 'not_in_project';
  }
  if (document.removedAt !== null) return 'not_clean';
  const [newest] = await tx
    .select({ status: documentVersions.status })
    .from(documentVersions)
    .where(scoped(scope).where(documentVersions, eq(documentVersions.documentId, documentId)))
    .orderBy(desc(documentVersions.version))
    .limit(1);
  return newest?.status === 'clean' ? 'ok' : 'not_clean';
}
