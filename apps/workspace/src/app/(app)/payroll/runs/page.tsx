import {
  DEFAULT_ROWS,
  PAYROLL_RUN_STATUSES,
  pageWindow,
  type PayrollRunStatus,
} from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { listPayrollRuns } from '@/lib/api-payroll-runs';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { randomUUID } from 'node:crypto';

import { ListPager } from '../../invoices/_components/list-pager';
import { payrollRunFailure } from './_lib/failure';
import { NewRunDialog } from './_components/new-run-dialog';
import { RunTable } from './_components/run-table';

export const metadata: Metadata = { title: 'Payroll runs · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/payroll/runs';

export default async function PayrollRunsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canRead = can('payroll.run.read');
  const canPrepare = canRead && can('payroll.run.prepare');
  const params = await searchParams;
  const status =
    params.status !== undefined &&
    (PAYROLL_RUN_STATUSES as readonly string[]).includes(params.status)
      ? (params.status as PayrollRunStatus)
      : undefined;
  const requestedPage = Math.max(1, Number(params.page ?? '1') || 1);
  let window = pageWindow(requestedPage, DEFAULT_ROWS);

  let rows: Awaited<ReturnType<typeof listPayrollRuns>>['rows'] = [];
  let total = 0;
  let openPeriods: { id: string; name: string }[] = [];
  let problem: ReturnType<typeof payrollRunFailure> | null = null;
  if (canRead) {
    try {
      const [result, years] = await Promise.all([
        listPayrollRuns(session, {
          ...(status === undefined ? {} : { status }),
          limit: window.limit,
          offset: window.offset,
        }),
        listFiscalYears(session),
      ]);
      rows = result.rows;
      total = result.total;
      window = pageWindow(requestedPage, window.limit, total);
      openPeriods = years
        .flatMap((year) => year.periods)
        .filter((period) => period.status !== 'hard_closed')
        .sort((a, b) => (a.startDate < b.startDate ? 1 : a.startDate > b.startDate ? -1 : 0))
        .map((period) => ({ id: period.id, name: period.name }));
    } catch (err) {
      problem = payrollRunFailure(err, 'load');
    }
  }

  const rawParams: Record<string, string | string[] | undefined> = {
    ...(params.status === undefined ? {} : { status: params.status }),
    ...(params.page === undefined ? {} : { page: params.page }),
  };

  return (
    <HubLayout
      entryId="people.payroll"
      title="Payroll runs"
      activeHref="/payroll/runs"
      can={can}
      actions={
        canPrepare ? (
          <NewRunDialog periods={openPeriods} idempotencyKey={randomUUID()} />
        ) : undefined
      }
    >
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include payroll runs." />
      ) : problem !== null ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title={problem.message}
        />
      ) : rows.length === 0 ? (
        <EmptyState title="No payroll run yet." />
      ) : (
        <>
          <RunTable rows={rows} />
          <ListPager
            pathname={PATH}
            current={rawParams}
            window={window}
            total={total}
            label="Payroll run pages"
          />
        </>
      )}
    </HubLayout>
  );
}
