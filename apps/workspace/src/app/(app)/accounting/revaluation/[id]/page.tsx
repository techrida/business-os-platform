import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { getFxRevaluation } from '@/lib/api-fx';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval } from '@/lib/record-approval.server';
import { money, when } from '@/lib/kernel-format';

import { RevaluationLines } from './revaluation-lines';
import { RunActions } from './run-actions';

export const metadata: Metadata = { title: 'Revaluation detail · Business OS' };
const PATH = '/accounting/revaluation';
const STATUS = {
  draft: 'Draft',
  pending_approval: 'Waiting for approval',
  posted: 'Posted',
  reversed: 'Posted and reversed',
} as const;

export default async function RevaluationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await requireStaffSession(`${PATH}/${id}`);
  const can = await getPermissionCheck(session);
  let run;
  try {
    run = await getFxRevaluation(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const [numberSystems, approval] = await Promise.all([
    getNumberSystems(),
    loadRecordApproval(session, run.approvalRequestId),
  ]);

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Revaluation', href: PATH }, { label: run.periodName }]} />
      <PageHeader title={`Revaluation ${run.periodName}`} />
      <Panel title="Run details">
        <dl>
          <div>
            <dt>Status</dt>
            <dd>{STATUS[run.status]}</dd>
          </div>
          <div>
            <dt>As of</dt>
            <dd>{run.asOfDate}</dd>
          </div>
          <div>
            <dt>Rates</dt>
            <dd>
              {run.rates.length === 0
                ? '-'
                : run.rates.map((rate) => `${rate.currency} ${rate.rateNpr}`).join(', ')}
            </dd>
          </div>
          <div>
            <dt>Gains</dt>
            <dd>{money(run.totalGainNpr, 'NPR', numberSystems)}</dd>
          </div>
          <div>
            <dt>Losses</dt>
            <dd>{money(run.totalLossNpr, 'NPR', numberSystems)}</dd>
          </div>
          <div>
            <dt>Posted on</dt>
            <dd>{run.postedAt === null ? '-' : when(run.postedAt, 'date')}</dd>
          </div>
        </dl>
        <RunActions
          run={{ id: run.id, status: run.status, version: run.version }}
          canRun={can('fx.revalue')}
          idempotencyKey={randomUUID()}
        />
        {run.approvalRequestId !== null ? (
          <RecordApprovalPanel
            {...approval}
            idempotencyKey={randomUUID()}
            reloadHref={`${PATH}/${id}`}
            title="Approval"
          />
        ) : null}
        {run.status === 'reversed' ? (
          <p>Posted on {run.asOfDate} and reversed on the first day of the next month.</p>
        ) : null}
      </Panel>
      <Panel title="Revaluation lines">
        <RevaluationLines lines={run.lines} numberSystems={numberSystems} />
      </Panel>
    </Page>
  );
}
