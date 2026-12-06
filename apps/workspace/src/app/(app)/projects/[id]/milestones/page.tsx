import type { ComponentProps } from 'react';
import { p5Id } from '@bos/contracts';
import { notFound } from 'next/navigation';
import { PmMilestonesView } from '@/components/pm/pm-milestones-view';
import { pmCapabilities } from '@/components/pm/pm-capabilities';
import { isProjectEditable } from '@/components/pm/pm-view-model';
import { Alert } from '@/components/ui/alert';
import { ApiError } from '@/lib/api';
import {
  getPmProject,
  getProjectBillingSchedule,
  hydrateSharedDocuments,
  listMilestones,
  listPortalComments,
  listSharedDocuments,
  listWorkItems,
  resolveProjectTeam,
} from '@/lib/api-pm';
import { requireStaffSession } from '@/lib/bff';
import { userNames } from '@/lib/business-labels';
import { getGrants } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';
import { NAME_UNAVAILABLE } from '@/lib/pm-names';

export const dynamic = 'force-dynamic';

export default async function MilestonesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/projects/${id}/milestones`);
  const projectId = p5Id.safeParse(id);
  if (!projectId.success) notFound();

  let data: ComponentProps<typeof PmMilestonesView>;
  try {
    const projectPromise = getPmProject(session, projectId.data);
    const context = Promise.all([projectPromise, getMeOrNull(session.accessToken)]).then(
      async ([project, me]) => {
        if (!me?.id) throw new ApiError(503, 'Staff profile unavailable.');
        const team = await resolveProjectTeam(session, project, me);
        return { project, currentUserId: me.id, team, displayName: me.displayName };
      },
    );
    const [
      { project, currentUserId, team, displayName },
      grants,
      milestones,
      sharedDocuments,
      portalComments,
      workItems,
      billingSchedule,
    ] = await Promise.all([
      context,
      getGrants(session),
      listMilestones(session, projectId.data),
      listSharedDocuments(session, projectId.data).then(({ items }) =>
        hydrateSharedDocuments(session, items),
      ),
      listPortalComments(session, projectId.data),
      listWorkItems(session, projectId.data),
      projectPromise.then(({ salesOrderId }) =>
        salesOrderId ? getProjectBillingSchedule(session, salesOrderId) : null,
      ),
    ]);

    const knownNames = new Map(team.map((member) => [member.userId, member.displayName]));
    if (displayName) knownNames.set(currentUserId, displayName);
    const authorIds = new Set(portalComments.items.map((comment) => comment.authorUserId));
    authorIds.add(currentUserId);
    if (
      [...authorIds].some((id) => !knownNames.has(id) || knownNames.get(id) === NAME_UNAVAILABLE)
    ) {
      const directory = await userNames(session);
      for (const id of authorIds) {
        const name = directory.get(id);
        if (name) knownNames.set(id, name);
      }
    }
    const authorNames: Record<string, string> = {};
    for (const id of authorIds) {
      const name = knownNames.get(id);
      if (name && name !== NAME_UNAVAILABLE) authorNames[id] = name;
    }

    const isProjectManager = project.projectManagerUserId === currentUserId;
    const onProject = isProjectManager || team.some((member) => member.userId === currentUserId);
    const capabilities = pmCapabilities(grants, {
      currentUserId,
      isProjectManager,
      onProject,
      projectEditable: isProjectEditable(project.status),
    });

    data = {
      project,
      workItems,
      capabilities,
      milestones: milestones.items,
      sharedDocuments,
      billingSchedule,
      team,
      portalComments: portalComments.items,
      authorNames,
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Alert role="alert" tone="error">
        {error instanceof ApiError && error.status === 403
          ? 'You do not have access to these project milestones.'
          : 'The project milestones could not be loaded. Refresh the page to try again.'}
      </Alert>
    );
  }
  return <PmMilestonesView {...data} />;
}
