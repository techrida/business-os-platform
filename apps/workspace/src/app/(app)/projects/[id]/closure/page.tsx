import { getProject } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getMeOrNull } from '@/lib/live-permissions';

import { ProjectClosure } from './project-closure';

export default async function ClosurePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/projects/${id}/closure`);
  const [project, me] = await Promise.all([
    getProject(session, id),
    getMeOrNull(session.accessToken),
  ]);
  return (
    <ProjectClosure
      key={project.version}
      project={project}
      isAssignedPm={me?.id === project.projectManagerUserId}
      canClose={me?.permissions?.some((grant) => grant.permission === 'project.close') ?? false}
    />
  );
}
