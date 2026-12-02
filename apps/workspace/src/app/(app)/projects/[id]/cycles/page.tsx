import type { ComponentProps } from 'react';
import { p5Id } from '@bos/contracts';
import { notFound } from 'next/navigation';
import { PmCyclesView } from '@/components/pm/pm-cycles-view';
import { pmCapabilities } from '@/components/pm/pm-capabilities';
import { isProjectEditable } from '@/components/pm/pm-view-model';
import { Alert } from '@/components/ui/alert';
import { ApiError } from '@/lib/api';
import {
  getPmProject,
  listPmCycles,
  listPmStates,
  listWorkItems,
  resolveProjectTeam,
} from '@/lib/api-pm';
import { requireStaffSession } from '@/lib/bff';
import { getGrants } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';

export const dynamic = 'force-dynamic';

export default async function CyclesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/projects/${id}/cycles`);
  const projectId = p5Id.safeParse(id);
  if (!projectId.success) notFound();

  let data: ComponentProps<typeof PmCyclesView>;
  try {
    const projectPromise = getPmProject(session, projectId.data);
    const context = Promise.all([projectPromise, getMeOrNull(session.accessToken)]).then(
      async ([project, me]) => {
        if (!me?.id) throw new ApiError(503, 'Staff profile unavailable.');
        const team = await resolveProjectTeam(session, project, me);
        return { project, currentUserId: me.id, team };
      },
    );
    const [{ project, currentUserId, team }, grants, cycles, states, workItems, allItems] =
      await Promise.all([
        context,
        getGrants(session),
        listPmCycles(session, projectId.data),
        listPmStates(session, projectId.data),
        listWorkItems(session, projectId.data),
        listWorkItems(session, projectId.data, { includeArchived: true }),
      ]);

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
      cycles,
      states,
      occupiedCycleIds: [
        ...new Set(allItems.flatMap((item) => (item.cycleId ? [item.cycleId] : []))),
      ],
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Alert role="alert" tone="error">
        {error instanceof ApiError && error.status === 403
          ? 'You do not have access to these project cycles.'
          : 'The project cycles could not be loaded. Refresh the page to try again.'}
      </Alert>
    );
  }
  return <PmCyclesView {...data} />;
}
