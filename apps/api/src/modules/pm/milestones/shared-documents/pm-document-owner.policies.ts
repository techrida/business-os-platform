// The document owner policies of project work (P5-U4). Two owner types:
// - `project_shared_document` (owner id = the project id): a file uploaded to the project itself, the kind staff
//   publish to the customer (acceptance evidence, deliverables). Staff upload with `project.milestone.write` and read
//   with `project.read`, on the project.
// - `pm_work_item` (owner id = a work item id): a file on a work item. Staff upload with `pm.work_item.progress` and
//   read with `pm.work_item.read`, on the work item's project. The work item is read here directly, not through the
//   work-items module, so the two modules stay independent.
// A documents.read grant alone opens neither (readPermissionOnly, X-C01): project files follow the project grants.
// Both refuse new files on a completed or cancelled project (canAttach), and neither takes generated files.
//
// A ResourceRef cannot name a team or an assignee list, and `own` is decided on `ownerUserId` alone. So the ref is
// built for the caller (read from the request, as DocumentsService reads it): `ownerUserId` is the caller when the
// PM rules give them this record, else the project's PM. A grant at `all` passes either way; a narrower grant passes
// exactly when the PM rules say so:
// - project files: the PM and the team read; only the PM (or an `all` grant) uploads.
// - work item files: the PM and the item's assignees read and upload; another team member does neither (the item read
//   rule: a narrower grant sees only the items assigned to the caller). Assignees are team members by foreign key.
// Uploads go through `uploadGrants`, because DocumentsService also lets an upload grant read (assertReader's
// fallback): the upload ref must never be wider than the read ref.
import type { Permission } from '@bos/contracts';
import {
  documents,
  pmWorkItemAssignees,
  pmWorkItems,
  projects,
  projectTeamMembers,
  scoped,
} from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../../platform/db/db.module';
import type { TxScope } from '../../../../platform/db/tx';
import type {
  CounterpartyPrincipal,
  DocumentOwnerPolicy,
  UploadGrant,
} from '../../../../platform/documents/documents.ports';
import { currentPrincipal } from '../../../../platform/tenancy/request-context';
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
  /** The work item's assignees; empty for a project owner. */
  assigneeUserIds: readonly string[];
}

/**
 * The project an owner record belongs to. With `tx` the rows are read inside that transaction, never locked (see
 * canAttach for why).
 */
export type PmOwnerHeadLoader = (
  scope: TxScope,
  ownerId: string,
  tx?: DbTransaction,
) => Promise<PmOwnerProjectHead | undefined>;

/** Whether `userId` has a row in the project's team. */
export type PmTeamLookup = (scope: TxScope, projectId: string, userId: string) => Promise<boolean>;

/** The project's ref, counted as `ownerUserId`'s own (the PM's unless the caller was given it). */
export function projectRef(
  head: PmOwnerProjectHead,
  ownerUserId: string = head.projectManagerUserId,
): ResourceRef {
  return {
    tenantId: head.tenantId,
    organizationId: head.organizationId,
    ownerUserId,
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

  constructor(protected readonly load: PmOwnerHeadLoader) {}

  /** Whether the PM rules let `userId` read this record's files. */
  protected abstract readsAsOwn(
    scope: TxScope,
    head: PmOwnerProjectHead,
    userId: string,
  ): Promise<boolean>;

  /** Whether the PM rules let `userId` add files to this record. */
  protected abstract uploadsAsOwn(head: PmOwnerProjectHead, userId: string): boolean;

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    if (head === undefined) return null;
    // No principal outside a request (the system path asks too): the PM's ref, which only an `all` grant passes.
    const caller = currentPrincipal()?.userId;
    const reads = caller !== undefined && (await this.readsAsOwn(scope, head, caller));
    return projectRef(head, reads ? caller : undefined);
  }

  async uploadGrants(scope: TxScope, ownerId: string): Promise<readonly UploadGrant[] | null> {
    const head = await this.load(scope, ownerId);
    if (head === undefined) return null;
    const caller = currentPrincipal()?.userId;
    const uploads = caller !== undefined && this.uploadsAsOwn(head, caller);
    return [{ action: this.uploadPermission, ref: projectRef(head, uploads ? caller : undefined) }];
  }

  /**
   * Reads the project without a row lock. DocumentsService has already locked the document (and its version) when it
   * calls this, and sign-off locks the project first and then touches the document, so taking the project lock here,
   * after the document, would reverse that project-first order and can deadlock. The cost: a project completed
   * concurrently may still accept this one file.
   */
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
  readonly readPermissionOnly = true;

  constructor(
    load: PmOwnerHeadLoader,
    private readonly onTeam: PmTeamLookup,
  ) {
    super(load);
  }

  async allowsCounterparty(p: CounterpartyPrincipal, id: string, tx: DbTransaction) {
    if (p.kind !== 'customer') return false;
    const head = await this.load(p, id, tx);
    return head?.customerPartyId === p.partyId && head.status !== 'draft' && takesFiles(head);
  }

  // Receiving bytes passes the existing document id here. Only its creator may finish a customer upload.
  // Version creation and removal separately require a staff upload grant.
  override async canAttach(scope: TxScope, id: string, tx?: DbTransaction, documentId?: string) {
    if (!(await super.canAttach(scope, id, tx))) return false;
    const caller = currentPrincipal();
    if (caller?.orgKind !== 'customer' || !documentId) return true;
    if (!tx) return false;
    const [own] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        scoped(scope).where(
          documents,
          and(
            eq(documents.id, documentId),
            eq(documents.ownerType, this.ownerType),
            eq(documents.ownerId, id),
            eq(documents.createdBy, caller.userId),
          ),
        ),
      );
    return !!own;
  }

  protected async readsAsOwn(
    scope: TxScope,
    head: PmOwnerProjectHead,
    userId: string,
  ): Promise<boolean> {
    return (
      userId === head.projectManagerUserId || (await this.onTeam(scope, head.projectId, userId))
    );
  }

  /** What goes to the customer is the PM's call; team members read it. */
  protected uploadsAsOwn(head: PmOwnerProjectHead, userId: string): boolean {
    return userId === head.projectManagerUserId;
  }
}

export class PmWorkItemOwnerPolicy extends PmOwnerPolicy {
  readonly ownerType = PM_WORK_ITEM_OWNER_TYPE;
  readonly uploadPermission: Permission = 'pm.work_item.progress';
  readonly readPermission: Permission = 'pm.work_item.read';
  readonly readPermissionOnly = true;

  protected readsAsOwn(
    _scope: TxScope,
    head: PmOwnerProjectHead,
    userId: string,
  ): Promise<boolean> {
    return Promise.resolve(this.uploadsAsOwn(head, userId));
  }

  protected uploadsAsOwn(head: PmOwnerProjectHead, userId: string): boolean {
    return userId === head.projectManagerUserId || head.assigneeUserIds.includes(userId);
  }
}

async function projectHead(
  reader: Db | DbTransaction,
  scope: TxScope,
  projectId: string,
): Promise<Omit<PmOwnerProjectHead, 'assigneeUserIds'> | undefined> {
  const [found] = await reader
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
  return found;
}

/** The owner id is the project id, in this tenant and acting entity. */
export function drizzleProjectOwnerLoader(db: Db): PmOwnerHeadLoader {
  return async (scope, projectId, tx) => {
    const head = await projectHead(tx ?? db, scope, projectId);
    return head === undefined ? undefined : { ...head, assigneeUserIds: [] };
  };
}

/** The owner id is a work item id; its project in this tenant and acting entity, and its assignees. */
export function drizzleWorkItemOwnerLoader(db: Db): PmOwnerHeadLoader {
  return async (scope, workItemId, tx) => {
    const reader = tx ?? db;
    const [item] = await reader
      .select({ projectId: pmWorkItems.projectId })
      .from(pmWorkItems)
      .where(scoped(scope).where(pmWorkItems, eq(pmWorkItems.id, workItemId)))
      .limit(1);
    if (item === undefined) return undefined;
    const head = await projectHead(reader, scope, item.projectId);
    if (head === undefined) return undefined;
    const assignees = await reader
      .select({ userId: pmWorkItemAssignees.userId })
      .from(pmWorkItemAssignees)
      .where(
        scoped(scope).where(pmWorkItemAssignees, eq(pmWorkItemAssignees.workItemId, workItemId)),
      );
    return { ...head, assigneeUserIds: assignees.map((a) => a.userId) };
  };
}

/** A row in project_team_members of that project, in this tenant and acting entity. */
export function drizzleTeamLookup(db: Db): PmTeamLookup {
  return async (scope, projectId, userId) => {
    const rows = await db
      .select({ id: projectTeamMembers.id })
      .from(projectTeamMembers)
      .where(
        scoped(scope).where(
          projectTeamMembers,
          and(eq(projectTeamMembers.projectId, projectId), eq(projectTeamMembers.userId, userId)),
        ),
      )
      .limit(1);
    return rows.length > 0;
  };
}
