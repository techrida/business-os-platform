import { money } from '@/lib/kernel-format';
import {
  PROJECT_SORT_KEYS,
  PROJECT_STATUSES,
  SORT_DIRECTIONS,
  type ProjectSortKey,
  type SortDirection,
} from '@bos/contracts';
import Link from 'next/link';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { listProjects } from '@/lib/api-projects';
import { failureOf } from '@/lib/api-kernel';
import { readList, hrefWith, type RawParams } from '@/lib/list-params';
import { Page, PageHeader } from '@/components/ui/page';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { SortableHeader } from '@/components/ui/sortable-header';
import { Table, Th, Td } from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { ResultCount } from '@/components/ui/filter-bar';
import { EmptyState } from '@/components/ui/empty-state';
import { CreateProject } from './_components/create-project';
import { ProjectFilters } from './_components/project-filters';
import { projectPeople, projectCustomers } from './_lib/directory';
import { STATUS_LABEL, STATUS_TONE, label } from './_lib/model';
import styles from './_components/projects.module.css';

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export default async function ProjectsPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await requireStaffSession('/projects');
  const params = await searchParams;
  const { q, page, rows, single } = readList(params, {
    single: {
      status: PROJECT_STATUSES,
      projectManagerUserId: ID,
      customerPartyId: ID,
      sort: PROJECT_SORT_KEYS,
      dir: SORT_DIRECTIONS,
    },
  });
  const sort = single.sort as ProjectSortKey | undefined;
  const dir: SortDirection = single.dir === 'desc' ? 'desc' : 'asc';
  const [result, people, customers, grants] = await Promise.all([
    listProjects(session, {
      ...(q ? { q } : {}),
      ...(single.status ? { status: single.status } : {}),
      ...(single.projectManagerUserId ? { projectManagerUserId: single.projectManagerUserId } : {}),
      ...(single.customerPartyId ? { customerPartyId: single.customerPartyId } : {}),
      ...(sort !== undefined ? { sort, dir } : {}),
      limit: rows,
      offset: (page - 1) * rows,
    })
      .then((data) => ({ data, error: null }))
      .catch((err) => ({ data: null, error: failureOf(err) })),
    projectPeople(session).catch(() => null),
    projectCustomers(session).catch(() => null),
    getGrants(session),
  ]);
  const at = (next: number) => hrefWith('/projects', params, { page: next });
  return (
    <Page>
      <PageHeader
        title="Projects"
        description="Track project delivery, plans and budgets."
        actions={
          <CreateProject
            roles={session.roles}
            granted={hasGrant(grants, 'project.create')}
            canCreateCustomer={hasGrant(grants, 'customer.write')}
            people={people ?? []}
            customers={customers ?? []}
          />
        }
      />
      {(!people || !customers) && (
        <Alert tone="warning">Some customer or staff choices could not be loaded.</Alert>
      )}
      <ProjectFilters
        rows={rows}
        values={single}
        managers={(people ?? []).map((p) => ({ value: p.id, label: p.name }))}
        customers={customers ?? []}
      />
      {result.error ? (
        <Alert tone="error" role="alert">
          {result.error.status === 404
            ? 'Projects cannot be listed here yet. Open a project from its handover.'
            : result.error.message}
        </Alert>
      ) : (
        result.data && (
          <>
            <ResultCount
              shown={result.data.items.length}
              total={result.data.total}
              noun="project"
            />
            {result.data.items.length ? (
              <Table caption="Projects" minWidth={1200}>
                <thead>
                  <tr>
                    <SortableHeader
                      label="Code"
                      sortKey="code"
                      sort={sort}
                      dir={dir}
                      pathname="/projects"
                      params={params}
                    />
                    <SortableHeader
                      label="Name"
                      sortKey="name"
                      sort={sort}
                      dir={dir}
                      pathname="/projects"
                      params={params}
                    />
                    <SortableHeader
                      label="Status"
                      sortKey="status"
                      sort={sort}
                      dir={dir}
                      pathname="/projects"
                      params={params}
                    />
                    <SortableHeader
                      label="Type"
                      sortKey="type"
                      sort={sort}
                      dir={dir}
                      pathname="/projects"
                      params={params}
                    />
                    <Th>Project Manager</Th>
                    <SortableHeader
                      label="Start date"
                      sortKey="plannedStart"
                      sort={sort}
                      dir={dir}
                      pathname="/projects"
                      params={params}
                    />
                    <SortableHeader
                      label="Target date"
                      sortKey="plannedEnd"
                      sort={sort}
                      dir={dir}
                      pathname="/projects"
                      params={params}
                    />
                    <SortableHeader
                      label="Contract Value"
                      sortKey="contractValue"
                      sort={sort}
                      dir={dir}
                      pathname="/projects"
                      params={params}
                      align="end"
                    />
                    <Th>Budget Status</Th>
                  </tr>
                </thead>
                <tbody>
                  {result.data.items.map((project) => (
                    <tr key={project.id}>
                      <Td className={styles.code}>{project.code}</Td>
                      <Td>
                        <Link className={styles.link} href={`/projects/${project.id}`}>
                          {project.name}
                        </Link>
                        {project.customerPartyId === null && (
                          <>
                            {' '}
                            <Badge>Internal</Badge>
                          </>
                        )}
                      </Td>
                      <Td>
                        <Badge tone={STATUS_TONE[project.status]}>
                          {STATUS_LABEL[project.status]}
                        </Badge>
                      </Td>
                      <Td>{label(project.type)}</Td>
                      <Td>
                        {people?.find((p) => p.id === project.projectManagerUserId)?.name ??
                          'Name unavailable'}
                      </Td>
                      <Td nowrap>{project.plannedStart ?? 'Not set'}</Td>
                      <Td nowrap>{project.plannedEnd ?? 'Not set'}</Td>
                      <Td align="end" className={styles.numeric}>
                        {money(project.contractValue, project.currency)}
                      </Td>
                      <Td>
                        <Badge tone={project.baselineBudgetApprovedAt ? 'success' : 'pending'}>
                          {project.baselineBudgetApprovedAt ? 'Approved' : 'Pending'}
                        </Badge>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <EmptyState
                title="No projects found"
                action={<Link href="/projects">Clear filters</Link>}
              />
            )}
            <Pagination
              currentPage={page}
              summary={`${result.data.total} projects`}
              pages={[{ page, href: at(page) }]}
              {...(page > 1 ? { previousHref: at(page - 1) } : {})}
              {...(page * rows < result.data.total ? { nextHref: at(page + 1) } : {})}
            />
          </>
        )
      )}
    </Page>
  );
}
