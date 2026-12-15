import { randomUUID } from 'node:crypto';

import type { IssueProjectOption } from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { listDepartments, listCostCenters } from '@/lib/api-procurement';
import { listIssueProjects } from '@/lib/api-stock-issues';
import { listWarehouses } from '@/lib/api-warehouses';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { kathmanduToday } from '@/components/p2/quotations/eligibility';

import { IssueForm } from '../_components/issue-form';
import { issueFailure } from '../_lib/failure';
import { ISSUES_PATH, NO_MOVE_ACCESS } from '../_lib/model';

export const metadata: Metadata = { title: 'New issue · Business OS' };
export const dynamic = 'force-dynamic';

export default async function NewIssuePage({
  searchParams,
}: {
  searchParams: Promise<{ projectId?: string | string[] }>;
}) {
  const params = await searchParams;
  const requestedProjectId = typeof params.projectId === 'string' ? params.projectId : '';
  const session = await requireStaffSession(ISSUES_PATH + '/new');
  const can = await getPermissionCheck(session);
  if (!can('inventory.stock.move')) {
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Issues', href: ISSUES_PATH }, { label: 'New issue' }]} />
        <PageHeader title="New issue" />
        <Alert tone="info" role="status" title={NO_MOVE_ACCESS}>
          Ask an administrator if you need to issue stock.
        </Alert>
      </Page>
    );
  }

  let warehouses: Awaited<ReturnType<typeof listWarehouses>> = [];
  let departments: Awaited<ReturnType<typeof listDepartments>> = [];
  let costCenters: Awaited<ReturnType<typeof listCostCenters>> = [];
  let projects: IssueProjectOption[] = [];
  try {
    [warehouses, departments, costCenters, projects] = await Promise.all([
      listWarehouses(session, { status: ['active'] }),
      listDepartments(session),
      listCostCenters(session),
      listIssueProjects(session, {}),
    ]);
  } catch (error) {
    const failure = issueFailure(error, 'load');
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Issues', href: ISSUES_PATH }, { label: 'New issue' }]} />
        <PageHeader title="New issue" />
        <Alert tone="error" role="alert">
          {failure.message}
        </Alert>
      </Page>
    );
  }

  const projectId = projects.some((project) => project.id === requestedProjectId)
    ? requestedProjectId
    : undefined;
  return (
    <Page width="narrow">
      <Breadcrumb items={[{ label: 'Issues', href: ISSUES_PATH }, { label: 'New issue' }]} />
      <PageHeader title="New issue" />
      <IssueForm
        warehouses={warehouses.map(({ id, code, name, isDefault }) => ({
          id,
          code,
          name,
          isDefault,
        }))}
        departments={departments}
        costCenters={costCenters
          .filter((center) => center.active)
          .map(({ id, code, name }) => ({ id, code, name }))}
        projects={projects}
        defaults={projectId ? { projectId } : {}}
        today={kathmanduToday()}
        idempotencyKey={randomUUID()}
      />
      {warehouses.length === 0 ? (
        <Alert tone="info" role="status">
          Set up an active warehouse before issuing stock.
        </Alert>
      ) : null}
    </Page>
  );
}
