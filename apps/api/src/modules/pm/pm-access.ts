// Record rules shared by every PM service: the project row lock, project reach and the US-209 "is THE Project
// Manager" check. The route decorator (@Can) already checked that the caller holds the permission; these checks
// decide whether this project is within the caller's grant.
import type { Permission } from '@bos/contracts';
import { pmWorkItemAssignees, pmWorkItems, projects, projectTeamMembers, scoped } from '@bos/db';
import { ForbiddenException } from '@nestjs/common';
import { and, eq, type SQL, sql } from 'drizzle-orm';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { notFound, pmOnly, unprocessable } from './pm-errors';

export interface PmProject {
  id: string;
  projectManagerUserId: string;
  salesOrderId: string | null;
  customerPartyId: string | null;
  // A plain string on purpose: P5-U3 widens the project statuses, and no PM code may switch over all of them.
  status: string;
}

/** Projects no PM write may change. Every other status, including ones added later, is editable. */
export const PM_READ_ONLY_PROJECT_STATUSES = ['completed', 'cancelled'] as const;

const PROJECT_COLUMNS = {
  id: projects.id,
  projectManagerUserId: projects.projectManagerUserId,
  salesOrderId: projects.salesOrderId,
  customerPartyId: projects.customerPartyId,
  status: projects.status,
};

/**
 * The first statement of every PM write (0224's lock order: the project row before any child write or audited
 * write). NO KEY UPDATE, not UPDATE, so child inserts whose foreign keys take KEY SHARE on the project still pass.
 * A single-table select: a `{ of }` lock is banned (no-locking-of.test.ts).
 */
export async function lockProject(
  tx: DbTransaction,
  scope: TxScope,
  projectId: string,
): Promise<PmProject> {
  const [row] = await tx
    .select(PROJECT_COLUMNS)
    .from(projects)
    .where(scoped(scope).where(projects, eq(projects.id, projectId)))
    .for('no key update');
  if (row === undefined) throw notFound('Project');
  return row;
}

/** The same row without a lock, for reads. */
export async function loadProject(
  tx: DbTransaction,
  scope: TxScope,
  projectId: string,
): Promise<PmProject> {
  const [row] = await tx
    .select(PROJECT_COLUMNS)
    .from(projects)
    .where(scoped(scope).where(projects, eq(projects.id, projectId)));
  if (row === undefined) throw notFound('Project');
  return row;
}

export async function isTeamMember(
  tx: DbTransaction,
  scope: TxScope,
  projectId: string,
  userId: string,
): Promise<boolean> {
  const rows = await tx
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
}

/**
 * Project reach for `permission`: a grant at `all` reaches every project; any narrower grant reaches only a project
 * the caller manages or is on the team of. Reads answer an unreachable project with 404 (`onDeny: 'not_found'`), so
 * its existence does not leak; writes answer 403 (`onDeny: 'forbidden'`).
 */
export async function assertProjectReach(
  tx: DbTransaction,
  scope: TxScope,
  principal: Principal,
  permission: Permission,
  project: PmProject,
  options: { onDeny: 'not_found' | 'forbidden' },
): Promise<void> {
  const decision = can(principal, permission);
  if (decision.allowed) {
    if (decision.scope === 'all') return;
    if (principal.userId === project.projectManagerUserId) return;
    if (await isTeamMember(tx, scope, project.id, principal.userId)) return;
  }
  if (options.onDeny === 'not_found') throw notFound('Project');
  throw new ForbiddenException({
    code: 'forbidden',
    message: 'Forbidden',
    reason: decision.allowed ? 'out_of_scope' : decision.reason,
  });
}

/**
 * Who may move a card on the Kanban board (D3): anyone with `pm.work_item.write` reach on the project, as before, and
 * also THE PM or a member of the project's team who holds `pm.work_item.progress` at any scope. A progress grant
 * alone, even at `all`, does not reach a project the caller is not on. 403 for anyone else.
 */
export async function assertCanMoveWorkItem(
  tx: DbTransaction,
  scope: TxScope,
  principal: Principal,
  project: PmProject,
): Promise<void> {
  const write = can(principal, 'pm.work_item.write');
  if (write.allowed && write.scope === 'all') return;
  const mayMove = write.allowed || can(principal, 'pm.work_item.progress').allowed;
  if (mayMove) {
    if (principal.userId === project.projectManagerUserId) return;
    if (await isTeamMember(tx, scope, project.id, principal.userId)) return;
  }
  throw new ForbiddenException({
    code: 'forbidden',
    message: 'Forbidden',
    reason: mayMove ? 'out_of_scope' : 'no_permission',
  });
}

/**
 * The work-item read rule, as a predicate over `pm_work_items` for a caller who already has read reach on the
 * project. authz.ts gives team members `pm.work_item.read` at `own`, and `own` on a work item is one assigned to the
 * caller, so only a grant at `all`, or being THE project's PM, shows every item; anyone else sees the items assigned
 * to them. `undefined` means no restriction. Every route that returns item data (the list, one item, a view's items,
 * the comments) ANDs this in, so an item the caller may not see answers 404 like a missing one. The fragment names
 * `pm_work_items` unaliased, like work-item-filter.sql.ts.
 */
export function workItemReadFilter(principal: Principal, project: PmProject): SQL | undefined {
  const decision = can(principal, 'pm.work_item.read');
  if (decision.allowed && decision.scope === 'all') return undefined;
  if (principal.userId === project.projectManagerUserId) return undefined;
  return sql`EXISTS (SELECT 1 FROM ${pmWorkItemAssignees} WHERE ${pmWorkItemAssignees.tenantId} = ${pmWorkItems.tenantId} AND ${pmWorkItemAssignees.workItemId} = ${pmWorkItems.id} AND ${pmWorkItemAssignees.userId} = ${principal.userId}::uuid)`;
}

/** US-209: create and assign belong to THE Project Manager; PMO and the Founder hold the grant but are refused. */
export function assertIsProjectManager(principal: Principal, project: PmProject): void {
  if (principal.userId !== project.projectManagerUserId) throw pmOnly();
}

/** Every PM write on a completed or cancelled project is refused (422 `project_read_only`). */
export function assertProjectEditable(project: PmProject): void {
  if ((PM_READ_ONLY_PROJECT_STATUSES as readonly string[]).includes(project.status)) {
    throw unprocessable(
      'projectId',
      'project_read_only',
      `This project is ${project.status}; its work can no longer be changed.`,
    );
  }
}
