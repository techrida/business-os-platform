import 'server-only';

import type { Permission } from '@bos/contracts';
import { getProject } from '@/lib/api-projects';
import { getGrants, grantScope } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

export async function projectAccess(
  session: Session,
  project: Awaited<ReturnType<typeof getProject>>,
) {
  const [grants, me] = await Promise.all([getGrants(session), getMeOrNull(session.accessToken)]);
  const owner = me?.id === project.projectManagerUserId;
  const open = project.status !== 'completed' && project.status !== 'cancelled';
  function has(permission: Permission) {
    const scope = grantScope(grants, permission);
    return scope === 'all' || (owner && (scope === 'own' || scope === 'department'));
  }
  return {
    canCreate: open && has('change_request.create'),
    canAssess: open && has('change_request.assess'),
    canSubmit: open && has('change_request.submit'),
    canApply: open && has('change_request.apply'),
    canUpload: open && has('project.milestone.write'),
    canReadCost: grantScope(grants, 'project.cost.read') !== undefined,
    canReadBudget: grantScope(grants, 'project.budget.read') !== undefined,
    canReadSalesOrder: grantScope(grants, 'sales_order.read') !== undefined,
    canReadQuotation: grantScope(grants, 'quotation.read') !== undefined,
  };
}
