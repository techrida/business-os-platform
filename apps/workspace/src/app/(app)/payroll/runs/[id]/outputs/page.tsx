import type { PayrollRunOutputsDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { RecordHistoryLink } from '@/components/ui/record-history-link';
import { ApiError } from '@/lib/api';
import { listBankAccounts } from '@/lib/api-bank';
import { getRunOutputs } from '@/lib/api-payroll-outputs';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { outputsFailure } from './_lib/failure';
import { PayoutBatchCard } from './_components/payout-batch-card';
import { ReportLinks } from './_components/report-links';

export const metadata: Metadata = { title: 'Payroll outputs · Business OS' };
export const dynamic = 'force-dynamic';

export default async function PayrollOutputsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/payroll/runs/${id}/outputs`);
  const can = await getPermissionCheck(session);
  if (!can('payroll.report.read') && !can('payroll.payout.read')) notFound();

  let outputs: PayrollRunOutputsDto | null = null;
  let failure: { tone: 'info' | 'error'; message: string } | null = null;
  try {
    outputs = await getRunOutputs(session, id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    if (err instanceof ApiError && err.status === 403) {
      failure = { tone: 'info', message: 'Your roles do not include payroll reports.' };
    } else {
      failure = { tone: 'error', message: outputsFailure(err).message };
    }
  }

  const header = (
    <PageHeader
      title={outputs !== null ? `Payroll outputs: ${outputs.periodName}` : 'Payroll outputs'}
      actions={
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <Link href={`/payroll/runs/${id}`}>Back to the run</Link>
          <RecordHistoryLink entityType="payroll_runs" entityId={id} can={can} />
        </div>
      }
    />
  );

  if (failure !== null) {
    return (
      <Page>
        {header}
        <Alert tone={failure.tone} role="alert">
          {failure.message}
        </Alert>
      </Page>
    );
  }
  if (outputs === null) return null;

  let payrollAccounts: { id: string; name: string }[] = [];
  if (can('payroll.payout.read') && outputs.status === 'locked' && !outputs.isTrial) {
    try {
      const accounts = await listBankAccounts(session);
      payrollAccounts = accounts
        .filter(
          (account) =>
            account.kind === 'bank' && account.isPayrollAccount && account.currency === 'NPR',
        )
        .map((account) => ({ id: account.id, name: account.name }));
    } catch {
      payrollAccounts = [];
    }
  }

  return (
    <Page>
      {header}
      {outputs.status !== 'locked' ? (
        <Alert tone="info">This run is not locked, so it has no outputs yet.</Alert>
      ) : outputs.isTrial ? (
        <div style={{ display: 'grid', gap: 16 }}>
          <Alert tone="warning">Trial run. It cannot be paid or published.</Alert>
          {can('payroll.report.read') ? <ReportLinks runId={outputs.runId} /> : null}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 16 }}>
          {can('payroll.payout.read') ? (
            <PayoutBatchCard
              outputs={outputs}
              payrollAccounts={payrollAccounts}
              canCreate={can('payroll.run.prepare') && can('payables.payout.record')}
            />
          ) : null}
          {can('payroll.report.read') ? <ReportLinks runId={outputs.runId} /> : null}
        </div>
      )}
    </Page>
  );
}
