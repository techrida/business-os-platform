import type { Permission, ProjectDto } from '@bos/contracts';
import { grantScope, type Grants } from '@/lib/grants';
import { isProjectEditable } from '@/components/pm/pm-view-model';

export function uatCapabilities(project: ProjectDto, grants: Grants, userId?: string | null) {
  const editable = isProjectEditable(project.status);
  function allowed(permission: Permission) {
    const scope = grantScope(grants, permission);
    return (
      editable &&
      (scope === 'all' ||
        ((scope === 'own' || scope === 'department') && project.projectManagerUserId === userId))
    );
  }
  return {
    write: allowed('uat.write'),
    submit: allowed('uat.submit'),
    waiver: allowed('uat.waiver.request'),
    upload: allowed('project.milestone.write'),
  };
}
