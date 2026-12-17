import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { Page, PageHeader, Breadcrumb } from '@/components/ui/page';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { requireStaffSession } from '@/lib/bff';
import { getProject } from '@/lib/api-projects';
import { ApiError } from '@/lib/api';
import { getGrants, hasGrant } from '@/lib/grants';
import { STATUS_LABEL, STATUS_TONE } from '../_lib/model';
import { visibleProjectTabs } from '../_lib/tabs';
import { ProjectTabs } from './_components/project-tabs';

export default async function ProjectLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  const { id } = await params;
  const session = await requireStaffSession(`/projects/${id}`);
  let project;
  try {
    project = await getProject(session, id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    if (err instanceof ApiError && err.status === 403) {
      return (
        <Page>
          <Alert role="alert" tone="error">
            You do not have access to this project.
          </Alert>
        </Page>
      );
    }
    throw err;
  }
  const grants = await getGrants(session);
  const tabs = visibleProjectTabs((permission) => hasGrant(grants, permission));
  return (
    <Page>
      <Breadcrumb items={[{ label: 'Projects', href: '/projects' }, { label: project.code }]} />
      <PageHeader
        title={project.name}
        status={
          <>
            {' '}
            <Badge tone={STATUS_TONE[project.status]}>{STATUS_LABEL[project.status]}</Badge>{' '}
            {project.customerPartyId === null && <Badge>Internal</Badge>}{' '}
          </>
        }
        description={`${project.code} · Plan v${project.planVersion}`}
      />
      <ProjectTabs id={id} tabs={tabs} />
      {children}
    </Page>
  );
}
