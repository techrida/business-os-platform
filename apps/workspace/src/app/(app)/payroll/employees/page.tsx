import { DEFAULT_ROWS, pageWindow, ROWS_OPTIONS } from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { listPayrollEmployees } from '@/lib/api-payroll-salaries';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { SetupTabs } from '../_components/setup-tabs';
import { salaryFailure } from '../_lib/salary-failure';
import { PayrollEmployeeFilters } from './_components/payroll-employee-filters';
import { PayrollEmployeeTable } from './_components/payroll-employee-table';

export const metadata: Metadata = { title: 'Salaries · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/payroll/employees';

export default async function SalariesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; hasSalary?: string; page?: string }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canRead = can('payroll.salary.read');
  const params = await searchParams;
  const q = params.q;
  const hasSalaryRaw = params.hasSalary;
  const hasSalary = hasSalaryRaw === 'true' || hasSalaryRaw === 'false' ? hasSalaryRaw : undefined;
  const requestedPage = Math.max(1, Number(params.page ?? '1') || 1);
  let window = pageWindow(requestedPage, DEFAULT_ROWS);
  let rows: Awaited<ReturnType<typeof listPayrollEmployees>>['items'] = [];
  let total = 0;
  let problem: ReturnType<typeof salaryFailure> | null = null;
  if (canRead) {
    try {
      const result = await listPayrollEmployees(session, {
        ...(q === undefined ? {} : { q }),
        ...(hasSalary === undefined ? {} : { hasSalary }),
        limit: window.limit,
        offset: window.offset,
      });
      rows = result.items;
      total = result.total;
      window = pageWindow(requestedPage, window.limit, total);
    } catch (err) {
      problem = salaryFailure(err, 'load');
    }
  }
  const filtered = q !== undefined || hasSalary !== undefined;
  const rawParams: Record<string, string | string[] | undefined> = {
    ...(q === undefined ? {} : { q }),
    ...(hasSalary === undefined ? {} : { hasSalary }),
    ...(params.page === undefined ? {} : { page: params.page }),
  };
  return (
    <HubLayout
      entryId="people.payroll"
      title="Salaries"
      activeHref="/payroll/components"
      can={can}
    >
      <SetupTabs active="employees" can={can} />
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include salaries." />
      ) : problem !== null ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title={problem.message}
        />
      ) : (
        <>
          <PayrollEmployeeFilters hasSalary={hasSalary} />
          {rows.length === 0 ? (
            filtered ? (
              <EmptyState title="No employees match these filters.">
                <LinkButton href={PATH} variant="secondary">
                  Clear filters
                </LinkButton>
              </EmptyState>
            ) : (
              <EmptyState title="No employees yet." />
            )
          ) : (
            <>
              <PayrollEmployeeTable rows={rows} />
              <ListPager
                pathname={PATH}
                current={rawParams}
                window={window}
                total={total}
                label="Salary list pages"
              />
            </>
          )}
        </>
      )}
    </HubLayout>
  );
}
