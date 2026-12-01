import { getProject, listProjectBudgets } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getMeOrNull } from '@/lib/live-permissions';

import { ProjectBudget } from './project-budget';

export default async function BudgetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/projects/${id}/budget`);
  const [project, budgets, me] = await Promise.all([
    getProject(session, id),
    listProjectBudgets(session, id),
    getMeOrNull(session.accessToken),
  ]);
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
