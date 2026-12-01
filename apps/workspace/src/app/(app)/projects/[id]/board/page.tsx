import { p5Id, type Permission } from '@bos/contracts';
import { notFound } from 'next/navigation';
import { PmBoardClient } from '@/components/pm/pm-board-client';
import type { PmBoardInitialData } from '@/components/pm/pm-types';
import {
  isProjectEditable,
  parsePmFilterSearchParams,
  serializePmFilters,
} from '@/components/pm/pm-view-model';
import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { ApiError } from '@/lib/api';
import {
  getPmProject,
  listMilestones,
  listPmCycles,
  listPmLabels,
  listPmStates,
  listPmViews,
  listWorkItems,
  resolveProjectTeam,
} from '@/lib/api-pm';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, grantScope } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';

export const dynamic = 'force-dynamic';

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ProjectBoardPage({ params, searchParams }: Props) {
  const { id } = await params;
  const session = await requireStaffSession('/projects/' + id + '/board');
  if (!p5Id.safeParse(id).success) notFound();

  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (Array.isArray(value)) value.forEach((entry) => query.append(key, entry));
    else if (value !== undefined) query.set(key, value);
  }
  const filters = serializePmFilters(parsePmFilterSearchParams(query));
  let data: PmBoardInitialData;
  try {
    const context = Promise.all([getPmProject(session, id), getMeOrNull(session.accessToken)]).then(
      async ([project, me]) => {
        if (!me?.id) throw new ApiError(503, 'Staff profile unavailable.');
        return {
          project,
          currentUserId: me.id,
          team: await resolveProjectTeam(session, project, me),
        };
      },
    );
    const [
      { project, currentUserId, team },
      grants,
      states,
      labels,
      cycles,
      views,
      milestones,
      workItems,
    ] = await Promise.all([
      context,
      getGrants(session),
      listPmStates(session, id),
      listPmLabels(session, id),
      listPmCycles(session, id),
      listPmViews(session, id),
      listMilestones(session, id),
      listWorkItems(session, id, { filters }),
    ]);
    const isProjectManager = currentUserId === project.projectManagerUserId;
    const onProject =
      isProjectManager || project.team.some((member) => member.userId === currentUserId);
    function hasProjectGrant(permission: Permission) {
      const scope = grantScope(grants, permission);
      return scope === 'all' || (scope !== undefined && onProject);
    }
    data = {
      project,
      workItems,
      states,
      labels,
      cycles,
      views,
      team,
      milestones: milestones.items,
      sharedDocuments: [],
      portalComments: [],
      billingSchedule: null,
      capabilities: {
        currentUserId,
        isProjectManager,
        projectEditable: isProjectEditable(project.status),
        canWriteWorkItems: hasProjectGrant('pm.work_item.write'),
        canProgressWorkItems: hasProjectGrant('pm.work_item.progress'),
        canAssignWorkItems: isProjectManager && hasProjectGrant('pm.work_item.assign'),
        canWriteViews: hasProjectGrant('pm.view.write'),
        canWriteMilestones: hasProjectGrant('project.milestone.write'),
        canWriteCycles: hasProjectGrant('pm.cycle.write'),
        canUploadDocuments: hasProjectGrant('documents.upload'),
      },
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Page>
        <PageHeader title="Project board" />
        <Alert tone="error" role="alert">
          {error instanceof ApiError && error.status === 403
            ? 'You do not have access to this project board.'
            : 'The project board could not be loaded. Refresh the page to try again.'}
        </Alert>
      </Page>
    );
  }
  return <PmBoardClient key={data.project.id} initialData={data} initialQuery={query.toString()} />;
}
