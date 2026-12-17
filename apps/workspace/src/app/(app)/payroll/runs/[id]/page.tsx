import { randomUUID } from 'node:crypto';

import type {
  PayrollExceptionDto,
  PayrollRunDetailDto,
  PayslipDetailDto,
  PayslipRowDto,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { ApiError } from '@/lib/api';
import {
  getPayrollRun,
  getRunPayslip,
  listPayrollExceptions,
  listRunPayslips,
} from '@/lib/api-payroll-runs';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval } from '@/lib/record-approval.server';

import { payrollRunFailure } from '../_lib/failure';
import { RunActions } from './_components/run-actions';
import { RunExceptions } from './_components/run-exceptions';
import { PublishPanel } from './_components/publish-panel';
import { RunPayslips } from './_components/run-payslips';
import { RunSummary } from './_components/run-summary';

export const metadata: Metadata = { title: 'Payroll run · Business OS' };
export const dynamic = 'force-dynamic';

export default async function PayrollRunPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ payslip?: string }>;
}) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/payroll/runs/${id}`);
  const can = await getPermissionCheck(session);
  const canRead = can('payroll.run.read');
  const canPrepare = canRead && can('payroll.run.prepare');
  const query = await searchParams;

  let run: PayrollRunDetailDto | null = null;
  let exceptions: PayrollExceptionDto[] = [];
  let payslips: { rows: PayslipRowDto[]; total: number } = { rows: [], total: 0 };
  let selected: PayslipDetailDto | null = null;
  let approval: Awaited<ReturnType<typeof loadRecordApproval>> | null = null;
  let problem: ReturnType<typeof payrollRunFailure> | null = null;

  if (canRead) {
    try {
      run = await getPayrollRun(session, id);
      exceptions = await listPayrollExceptions(session, id);
      payslips = await listRunPayslips(session, id, {});
      if (query.payslip !== undefined && isGuid(query.payslip)) {
        selected = await getRunPayslip(session, id, query.payslip);
      }
      if (run.approvalRequestId !== null) {
        approval = await loadRecordApproval(session, run.approvalRequestId);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) notFound();
      problem = payrollRunFailure(err, 'load');
    }
  }

  return (
    <HubLayout
      entryId="people.payroll"
      title={run !== null ? `Payroll run ${run.periodName} v${run.runVersion}` : 'Payroll run'}
      activeHref="/payroll/runs"
      can={can}
      actions={
        run !== null &&
        (canPrepare ||
          (run.status === 'locked' &&
            (can('payroll.report.read') || can('payroll.payout.read')))) ? (
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            {canPrepare ? <RunActions run={run} /> : null}
            {run.status === 'locked' &&
            (can('payroll.report.read') || can('payroll.payout.read')) ? (
              <Link href={`/payroll/runs/${run.id}/outputs`}>Outputs</Link>
            ) : null}
          </div>
        ) : undefined
      }
    >
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include payroll runs." />
      ) : problem !== null ? (
        <div style={{ display: 'grid', gap: 16 }}>
          <Alert
            tone={problem.status === 403 ? 'info' : 'error'}
            role="alert"
            title={problem.message}
          />
          {problem.reload ? <Link href={`/payroll/runs/${id}`}>Reload this page</Link> : null}
        </div>
      ) : run !== null ? (
        <div style={{ display: 'grid', gap: 20 }}>
          {run.isTrial ? (
            <Alert tone="warning" title="Trial run. It cannot be paid or published." />
          ) : null}
          {run.calculating ? (
            <Alert
              tone="info"
              title="Calculating. Reload in a moment."
              actions={<Link href={`/payroll/runs/${id}`}>Reload</Link>}
            />
          ) : null}
          <RunSummary run={run} />
          <RunExceptions exceptions={exceptions} />
          <RunPayslips rows={payslips.rows} selected={selected} runId={run.id} />
          {run.status === 'locked' ? (
            <PublishPanel
              run={run}
              canPublish={can('payroll.payslip.publish')}
              publishKey={randomUUID()}
              unpublishKey={randomUUID()}
            />
          ) : null}
          {approval !== null ? (
            <RecordApprovalPanel
              approval={approval.approval}
              canDecide={approval.canDecide}
              idempotencyKey={randomUUID()}
              reloadHref={`/payroll/runs/${id}`}
              title="Approval"
            />
          ) : null}
        </div>
      ) : null}
    </HubLayout>
  );
}
