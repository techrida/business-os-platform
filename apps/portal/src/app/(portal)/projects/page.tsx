import { PORTAL_PROJECT_STATUSES } from '@bos/contracts';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { FilteredEmpty } from '@/components/portal/filtered-empty';
import { ListFilters } from '@/components/portal/list-filters';
import styles from '@/components/portal/page.module.css';
import { PortalTabs } from '@/components/portal/portal-tabs';
import { PROJECT_TABS } from '@/components/portal/project-tabs';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ApiError } from '@/lib/api';
import { listPortalProjects } from '@/lib/api-projects';
import { matchesSelection, matchesText } from '@/lib/list-filter';
import { activeFilterLabels, clearFiltersHref, readList, type RawParams } from '@/lib/list-params';
import { getPortalDisplay } from '@/lib/portal-display';
import { getSession } from '@/lib/session';

import { ProjectFacts, projectStatus, ProjectStatusBadge } from './_components/project-summary';
import summary from './_components/project-summary.module.css';

export const dynamic = 'force-dynamic';

const login = '/auth/login?returnTo=%2Fprojects';
const spec = { multi: { status: PORTAL_PROJECT_STATUSES } };
const options = PORTAL_PROJECT_STATUSES.map((value) => ({
  value,
  label: projectStatus[value].label,
}));
const labels = {
  status: {
    label: 'Status',
    format: (value: string) => options.find((item) => item.value === value)?.label ?? value,
  },
};

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await getSession();
  if (!session) redirect(login);
  if (session.orgKind !== 'customer') redirect('/vendor');

  const [projects, display, raw] = await Promise.all([
    listPortalProjects(session),
    getPortalDisplay(session),
    searchParams,
  ]).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) redirect(login);
    if (error instanceof ApiError && error.status === 403) redirect('/no-access');
    throw error;
  });
  const list = readList(raw, spec);
  const shown = projects.filter(
    (project) =>
      matchesSelection(list.multi.status, project.status) &&
      matchesText(list.q, [project.code, project.name, project.projectManagerName]),
  );
  return (
    <main className={styles.main}>
      <div className={styles.head}>
        <h1 className={styles.title}>Your projects</h1>
      </div>
      <PortalTabs label="Projects" tabs={PROJECT_TABS} />
      {projects.length === 0 ? (
        <EmptyState title="No projects yet" icon="briefcase">
          Projects shared with your company will appear here.
        </EmptyState>
      ) : (
        <>
          <ListFilters
            searchLabel="Search projects"
            placeholder="Search by code, name or project manager"
            filters={[
              {
                name: 'status',
                label: 'Status',
                options,
                value: list.multi.status,
                allLabel: 'All statuses',
                pluralLabel: 'statuses',
              },
            ]}
            shown={shown.length}
            total={shown.length}
            noun="project"
          />
          {shown.length === 0 ? (
            <FilteredEmpty
              noun="projects"
              labels={activeFilterLabels(list, labels)}
              clearHref={clearFiltersHref('/projects', raw, spec)}
            />
          ) : (
            <div className={summary.list}>
              {shown.map((project) => (
                <Card as="article" key={project.id}>
                  <span className={summary.code}>{project.code}</span>
                  <div className={summary.heading}>
                    <h2 className={summary.name}>
                      <Link
                        href={`/projects/${project.id}`}
                        {...{ 'data-activity': 'pt.projects.open' }}
                      >
                        {project.name}
                      </Link>
                    </h2>
                    <ProjectStatusBadge status={project.status} />
                  </div>
                  <ProjectFacts project={project} display={display} />
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </main>
  );
}
