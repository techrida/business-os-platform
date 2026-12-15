import { randomUUID } from 'node:crypto';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Page, PageHeader, Breadcrumb } from '@/components/ui/page';
import { FactList, Panel } from '@/components/ui/panel';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { getDepreciationRun } from '@/lib/api-asset-depreciation';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval } from '@/lib/record-approval.server';
import { money, when } from '@/lib/kernel-format';

import { DepreciationRunLines } from './depreciation-run-lines';
import { RunActions } from './run-actions';

export const dynamic = 'force-dynamic';

export default async function DepreciationRunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/assets/depreciation/${id}`);
  const can = await getPermissionCheck(session);
  if (!can('asset.read')) {
    return (
      <Page>
        <PageHeader title="Depreciation run" />
        <Alert tone="info">Your roles do not include fixed assets.</Alert>
      </Page>
    );
  }
  const numberSystemsRead = getNumberSystems();
  let run;
  try {
    run = await getDepreciationRun(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const approval = run.approvalRequestId
    ? await loadRecordApproval(session, run.approvalRequestId)
    : null;
  const numberSystems = await numberSystemsRead;
  const status = {
    draft: 'Draft',
    pending_approval: 'Waiting for approval',
    posted: 'Posted',
    reversed: 'Reversed',
  }[run.status];
  return (
    <Page>
      <Breadcrumb
        items={[
          { label: 'Assets', href: '/assets' },
          { label: 'Depreciation', href: '/assets/depreciation' },
          { label: run.periodName },
        ]}
      />
      <PageHeader
        title={`Depreciation ${run.periodName}`}
        actions={
          <RunActions
            run={{ id: run.id, status: run.status, version: run.version }}
            canRun={can('asset.depreciate')}
            idempotencyKey={randomUUID()}
          />
        }
      />
      <Panel title="Run details">
        <FactList
          facts={[
            { key: 'status', label: 'Status', value: status },
            { key: 'trial', label: 'Trial run', value: run.isTrial ? 'Yes' : 'No' },
            { key: 'total', label: 'Total', value: money(run.totalNpr, 'NPR', numberSystems) },
            { key: 'assets', label: 'Assets', value: run.lineCount },
            {
              key: 'posted',
              label: 'Posted on',
              value: run.postedAt ? when(run.postedAt, 'date') : '—',
            },
          ]}
        />
      </Panel>
      <Panel title="Assets in this run">
        <DepreciationRunLines lines={run.lines} numberSystems={numberSystems} />
      </Panel>
      {approval ? (
        <RecordApprovalPanel
          approval={approval.approval}
          canDecide={approval.canDecide}
          idempotencyKey={randomUUID()}
          reloadHref={`/assets/depreciation/${id}`}
          title="Approval"
        />
      ) : null}
    </Page>
  );
}
