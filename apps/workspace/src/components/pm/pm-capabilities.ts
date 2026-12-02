import type { Permission } from '@bos/contracts';

import { canMoveWorkItems, grantScope, type Grants } from '@/lib/grants';

import type { PmCapabilities } from './pm-types';

interface PmCaller {
  currentUserId: string;
  isProjectManager: boolean;
  /** The caller manages the project or is on its team. */
  onProject: boolean;
  projectEditable: boolean;
}

/**
 * The PM controls a project page shows, each from the grant the API checks on the matching route. Project reach is
 * pm-access.ts `assertProjectReach`: a grant at `all` reaches every project, a narrower one only a project the caller
 * manages or is on the team of. An `assigned` grant reaches nothing, because can() honours it only on reads with
 * assignee reach, and no PM or document permission has that.
 */
export function pmCapabilities(grants: Grants, caller: PmCaller): PmCapabilities {
  const { onProject, ...who } = caller;
  function reaches(permission: Permission): boolean {
    const scope = grantScope(grants, permission);
    return scope === 'all' || (scope !== undefined && scope !== 'assigned' && onProject);
  }
  // The project_shared_document owner rule (pm-document-owner.policies.ts): `all`, or else the PM alone.
  const shareScope = grantScope(grants, 'project.milestone.write');
  const sharesAsOwner =
    shareScope === 'all' ||
    (who.isProjectManager && (shareScope === 'own' || shareScope === 'department'));
  return {
    ...who,
    canWriteWorkItems: reaches('pm.work_item.write'),
    canProgressWorkItems: reaches('pm.work_item.progress'),
    canMoveWorkItems: canMoveWorkItems(grants, onProject),
    canAssignWorkItems: who.isProjectManager && reaches('pm.work_item.assign'),
    canWriteViews: reaches('pm.view.write'),
    canWriteMilestones: reaches('project.milestone.write'),
    canWriteCycles: reaches('pm.cycle.write'),
    canUploadDocuments: reaches('documents.upload'),
    canShareDocuments: reaches('documents.upload') && sharesAsOwner,
  };
}
