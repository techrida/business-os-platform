import { Alert } from '@/components/ui/alert';
import { ApiError } from '@/lib/api';
import { getProject, listProjectBudgets } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getMeOrNull } from '@/lib/live-permissions';

import { ProjectBudget } from './project-budget';

export default async function BudgetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/projects/${id}/budget`);
  let loaded;
  try {
    loaded = await Promise.all([
      getProject(session, id),
      listProjectBudgets(session, id),
      getMeOrNull(session.accessToken),
    ]);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return (
        <Alert role="alert" tone="error">
          You do not have access to this project&apos;s budget.
        </Alert>
      );
    }
    throw error;
  }
  const [project, budgets, me] = loaded;
  const permissions = new Set(me?.permissions?.map((grant) => grant.permission));
  const closed = project.status === 'completed' || project.status === 'cancelled';
  return (
    <ProjectBudget
      key={`${project.id}:${budgets.map((budget) => `${budget.id}:${budget.version}`).join(',')}`}
      projectId={project.id}
      projectCurrency={project.currency}
      budgets={budgets}
      canWrite={!closed && permissions.has('project.budget.write')}
      canSubmit={!closed && permissions.has('project.budget.submit')}
    />
  );
}
