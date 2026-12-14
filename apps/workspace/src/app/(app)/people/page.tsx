import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  DEFAULT_ROWS,
  EMPLOYEE_STATUSES,
  ROWS_OPTIONS,
  pageWindow,
  type EmployeeStatus,
} from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { hasGrant, grantScope } from '@/lib/grants';
import { requireStaffSession } from '@/lib/bff';
import { listEmployees } from '@/lib/api-employees';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { activeFilterLabels, clearFiltersHref, hrefWith, readList } from '@/lib/list-params';
import { EmployeeList } from './_components/employee-list';
import { EmployeesFilters } from './_components/employees-filters';
import { ListPager } from '../invoices/_components/list-pager';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Employees · Business OS' };
const PATH = '/people';
const LIST = {
  multi: { status: EMPLOYEE_STATUSES },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const session = await requireStaffSession(PATH);
  const viewer = await loadPeopleViewer(session);
  if (!hasGrant(viewer.grants, 'employee.directory.read')) notFound();
  const list = readList(params, LIST);
  const window = pageWindow(list.page, list.rows);
  const incomplete = params.incomplete === 'true';
  let data: Awaited<ReturnType<typeof listEmployees>> | null = null;
  let incompleteTotal: number | null = null;
  let problem = false;
  try {
    data = await listEmployees(session, {
      q: list.q,
      status: list.multi.status as EmployeeStatus[],
      ...(incomplete ? { incomplete: 'true' } : {}),
      limit: window.limit,
      offset: window.offset,
    });
    if (grantScope(viewer.grants, 'employee.read') === 'all')
      incompleteTotal = (await listEmployees(session, { incomplete: 'true', limit: 1, offset: 0 }))
        .total;
  } catch {
    problem = true;
  }
  const filtered = activeFilterLabels({
    ...list,
    single: { incomplete: incomplete ? 'true' : undefined },
  });
  const add = hasGrant(viewer.grants, 'employee.write') ? (
    <LinkButton href="/people/new">Add employee</LinkButton>
  ) : undefined;
  const page = data ? pageWindow(list.page, list.rows, data.total) : window;
  return (
    <PeopleHubLayout
      hub="employees"
      title="Employees"
      description="Everyone on the staff, newest records last."
      activeHref={PATH}
      viewer={viewer}
      actions={add}
    >
      <div>
        <EmployeesFilters
          status={list.multi.status}
          rows={typeof params.rows === 'string' ? params.rows : undefined}
          incomplete={incomplete}
        />
        {incompleteTotal !== null && incompleteTotal > 0 ? (
          <LinkButton
            variant="secondary"
            size="small"
            href={hrefWith(PATH, params, { incomplete: incomplete ? undefined : 'true' })}
          >
            Incomplete ({incompleteTotal})
          </LinkButton>
        ) : null}
        {problem ? (
          <Alert tone="error" title="Employees did not load" role="alert">
            Try again later.
          </Alert>
        ) : data ? (
          <>
            <ResultCount shown={data.items.length} total={data.total} noun="employee" />
            {data.items.length ? (
              <EmployeeList items={data.items} caption="Employees" />
            ) : filtered.length ? (
              <EmptyState
                title="No employees match."
                action={
                  <LinkButton href={clearFiltersHref(PATH, params, LIST)} variant="secondary">
                    Clear filters
                  </LinkButton>
                }
              />
            ) : (
              <EmptyState title="No employees yet" action={add} />
            )}
            <ListPager
              pathname={PATH}
              current={params}
              window={page}
              total={data.total}
              label="Employees"
            />
          </>
        ) : null}
      </div>
    </PeopleHubLayout>
  );
}
