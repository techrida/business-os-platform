// The document owner policies of project work (P5-U4). Two owner types:
// - `project_shared_document` (owner id = the project id): a file uploaded to the project itself, the kind staff
//   publish to the customer (acceptance evidence, deliverables). Staff upload with `project.milestone.write` and read
//   with `project.read`, on the project.
// - `pm_work_item` (owner id = a work item id): a file on a work item. Staff upload with `pm.work_item.progress` and
//   read with `pm.work_item.read`, on the work item's project. The work item is read here directly, not through the
//   work-items module, so the two modules stay independent.
// Both refuse new files on a completed or cancelled project (canAttach), and neither takes generated files.
// The ResourceRef is the project's: `ownerUserId` is its Project Manager. A ref cannot name the team, so a caller
// whose grant is `own` reaches these files on the generic documents routes only as the PM; team members go through
// the PM routes, which check project reach themselves.
import type { Permission } from '@bos/contracts';
import { pmWorkItems, projects, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';

import type { ResourceRef } from '../../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../../platform/db/db.module';
import type { TxScope } from '../../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../../platform/documents/documents.ports';
import { PM_READ_ONLY_PROJECT_STATUSES } from '../../pm-access';

export const PROJECT_SHARED_DOCUMENT_OWNER_TYPE = 'project_shared_document';
export const PM_WORK_ITEM_OWNER_TYPE = 'pm_work_item';

export interface PmOwnerProjectHead {
  tenantId: string;
  organizationId: string;
  projectId: string;
  projectManagerUserId: string;
  customerPartyId: string | null;
  status: string;
}

/**
 * The project an owner record belongs to. With `tx` the project row is locked FOR NO KEY UPDATE (0224's parent lock),
 * so an attach cannot interleave with the project's completion.
 */
export type PmOwnerHeadLoader = (
  scope: TxScope,
  ownerId: string,
  tx?: DbTransaction,
) => Promise<PmOwnerProjectHead | undefined>;

export function projectRef(head: PmOwnerProjectHead): ResourceRef {
  return {
    tenantId: head.tenantId,
    organizationId: head.organizationId,
    ownerUserId: head.projectManagerUserId,
    customerPartyId: head.customerPartyId,
    sodUserIds: [],
  };
}

function takesFiles(head: PmOwnerProjectHead | undefined): boolean {
  return (
    head !== undefined &&
    !(PM_READ_ONLY_PROJECT_STATUSES as readonly string[]).includes(head.status)
  );
}

abstract class PmOwnerPolicy implements DocumentOwnerPolicy {
  abstract readonly ownerType: string;
  abstract readonly uploadPermission: Permission;
  abstract readonly readPermission: Permission;

  constructor(private readonly load: PmOwnerHeadLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    return head === undefined ? null : projectRef(head);
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    return takesFiles(await this.load(scope, ownerId, tx));
  }

  /** No job generates project files. */
  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

export class ProjectSharedDocumentOwnerPolicy extends PmOwnerPolicy {
  readonly ownerType = PROJECT_SHARED_DOCUMENT_OWNER_TYPE;
  readonly uploadPermission: Permission = 'project.milestone.write';
  readonly readPermission: Permission = 'project.read';
}

export class PmWorkItemOwnerPolicy extends PmOwnerPolicy {
  readonly ownerType = PM_WORK_ITEM_OWNER_TYPE;
  readonly uploadPermission: Permission = 'pm.work_item.progress';
  readonly readPermission: Permission = 'pm.work_item.read';
}

async function projectHead(
  reader: Db | DbTransaction,
  scope: TxScope,
  projectId: string,
  lock: boolean,
): Promise<PmOwnerProjectHead | undefined> {
  const query = reader
    .select({
      tenantId: projects.tenantId,
      organizationId: projects.organizationId,
      projectId: projects.id,
      projectManagerUserId: projects.projectManagerUserId,
      customerPartyId: projects.customerPartyId,
      status: projects.status,
    })
    .from(projects)
    .where(scoped(scope).where(projects, eq(projects.id, projectId)))
    .limit(1);
  const [found] = lock ? await query.for('no key update') : await query;
  return found;
}

/** The owner id is the project id, in this tenant and acting entity. */
export function drizzleProjectOwnerLoader(db: Db): PmOwnerHeadLoader {
  return (scope, projectId, tx) => projectHead(tx ?? db, scope, projectId, tx !== undefined);
}

/** The owner id is a work item id; its project in this tenant and acting entity. */
export function drizzleWorkItemOwnerLoader(db: Db): PmOwnerHeadLoader {
  return async (scope, workItemId, tx) => {
    const reader = tx ?? db;
    const [item] = await reader
      .select({ projectId: pmWorkItems.projectId })
      .from(pmWorkItems)
      .where(scoped(scope).where(pmWorkItems, eq(pmWorkItems.id, workItemId)))
      .limit(1);
    if (item === undefined) return undefined;
    return projectHead(reader, scope, item.projectId, tx !== undefined);
  };
}
