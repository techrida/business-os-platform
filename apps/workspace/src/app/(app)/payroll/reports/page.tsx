import {
  PayrollReportKeySchema,
  type PayrollReportDto,
  type PayrollReportKey,
} from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { NotReviewedBanner } from '@/components/ui/not-reviewed-banner';
import { Panel } from '@/components/ui/panel';
import { ApiError } from '@/lib/api';
import { getPayrollReport } from '@/lib/api-payroll-outputs';
import { listPayrollRuns } from '@/lib/api-payroll-runs';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { PayrollReportTable } from './_components/payroll-report-table';
import { ReportPicker } from './_components/report-picker';
import { outputsFailure } from '../runs/[id]/outputs/_lib/failure';

export const metadata: Metadata = { title: 'Statutory reports · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/payroll/reports';

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

export default async function PayrollReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  if (!can('payroll.report.read')) notFound();

  const params = await searchParams;
  const parsedKey = PayrollReportKeySchema.safeParse(one(params.key));
  const key: PayrollReportKey = parsedKey.success ? parsedKey.data : 'payroll_register';
  const rawRunId = one(params.runId);
  const rawPeriodId = one(params.fiscalPeriodId);
  const runId = rawRunId === undefined || rawRunId === '' ? undefined : rawRunId;
  const fiscalPeriodId =
    rawPeriodId === undefined || rawPeriodId === '' ? undefined : rawPeriodId;
  const selection =
    runId !== undefined
      ? { runId }
      : fiscalPeriodId !== undefined
        ? { fiscalPeriodId }
        : undefined;

  let runs: { id: string; label: string }[] = [];
  if (can('payroll.run.read')) {
    try {
      const listed = await listPayrollRuns(session, { status: 'locked', limit: 100 });
      runs = listed.rows.map((run) => ({
        id: run.id,
        label: `${run.periodName} (${run.kind === 'regular' ? 'Regular' : 'Off-cycle'}, version ${run.runVersion})`,
      }));
    } catch {
      runs = [];
    }
  }

  let report: PayrollReportDto | null = null;
  let notice: { tone: 'info' | 'error'; text: string } | null = null;
  let empty: string | null = null;
  if (selection !== undefined) {
    try {
      report = await getPayrollReport(session, key, selection);
    } catch (err) {
      const code =
        err instanceof ApiError
          ? (err.body as { error?: { code?: string } } | null | undefined)?.error?.code
          : undefined;
      if (err instanceof ApiError && err.status === 409 && code === 'payroll_run_not_locked') {
        notice = { tone: 'info', text: 'This run is not locked yet.' };
      } else if (err instanceof ApiError && err.status === 404) {
        empty = 'This run was not found.';
      } else {
        notice = { tone: 'error', text: outputsFailure(err).message };
      }
    }
  }

  const exportQuery = new URLSearchParams();
  exportQuery.set('key', key);
  if (runId !== undefined) exportQuery.set('runId', runId);
  if (fiscalPeriodId !== undefined) exportQuery.set('fiscalPeriodId', fiscalPeriodId);

  return (
    <HubLayout
      entryId="people.payroll"
      title="Statutory reports"
      activeHref={PATH}
      can={can}
    >
      <div style={{ display: 'grid', gap: 16 }}>
        <ReportPicker
          runs={runs}
          current={{ key, ...(runId === undefined ? {} : { runId }) }}
        />
        {selection === undefined ? (
          <EmptyState title="Choose a locked payroll run." />
        ) : notice !== null ? (
          <Alert tone={notice.tone} role="alert">
            {notice.text}
          </Alert>
        ) : empty !== null ? (
          <EmptyState title={empty} />
        ) : report !== null ? (
          <>
            <NotReviewedBanner reviewed={!report.isExample} />
            <Panel
              title={report.title}
              actions={
                <LinkButton
                  variant="secondary"
                  href={`/payroll/reports/export?${exportQuery.toString()}`}
                >
                  Export CSV
                </LinkButton>
              }
            >
              <PayrollReportTable report={report} />
            </Panel>
          </>
        ) : null}
      </div>
    </HubLayout>
  );
}
