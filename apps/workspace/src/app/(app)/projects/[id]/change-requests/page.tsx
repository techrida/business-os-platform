import { CHANGE_REQUEST_STATUSES, p5Id } from '@bos/contracts';
import { notFound } from 'next/navigation';
import { Alert } from '@/components/ui/alert';
import { ApiError } from '@/lib/api';
import { listChangeRequests } from '@/lib/api-cr-uat';
import { getProject } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { projectAccess } from './access';
import { ChangeRequestList } from './_components/change-request-list';

export const dynamic = 'force-dynamic';

export default async function ChangeRequestsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const { id } = await params;
  if (!p5Id.safeParse(id).success) notFound();
  const session = await requireStaffSession(`/projects/${id}/change-requests`);
  let loaded;
  try {
    const [project, requests] = await Promise.all([
      getProject(session, id),
      listChangeRequests(session, id),
    ]);
    const access = await projectAccess(session, project);
    loaded = { requests, access };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Alert role="alert" tone="error">
        {error instanceof ApiError && error.status === 403
          ? 'You do not have access to change requests on this project.'
          : 'Change requests could not be loaded. Refresh the page to try again.'}
      </Alert>
    );
  }
  const { requests, access } = loaded;
  const { status } = await searchParams;
  const selected = typeof status === 'string' ? status.split(',') : (status ?? []);
  return (
    <ChangeRequestList
      projectId={id}
      requests={requests.map(
        ({ internalCostImpactNpr: _cost, marginImpactPct: _margin, budgetImpact, ...request }) => ({
          ...request,
          ...(access.canReadBudget ? { budgetImpact } : {}),
        }),
      )}
      canCreate={access.canCreate}
      canUpload={access.canUpload}
      initialStatuses={CHANGE_REQUEST_STATUSES.filter((s) => selected.includes(s))}
    />
  );
}
