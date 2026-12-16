import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { BankReconciliationStatusSchema } from '@bos/contracts';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { Panel } from '@/components/ui/panel';
import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Field, Textarea } from '@/components/ui/field';
import { LinkButton } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { getBankReconciliation } from '@/lib/api-bank-reconciliations';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval } from '@/lib/record-approval.server';

import { reopenReconciliationAction } from '../../../reconciliations/actions';
import { initialReconciliationFormState } from '../../../reconciliations/_lib/state';
import { reconciliationFailure } from '../../../reconciliations/_lib/failure';
import { MatchBoard } from './match-board';
import { ReconciliationSubmit } from './reconciliation-submit';
import { ReconciliationTotals } from './reconciliation-totals';

export const metadata: Metadata = { title: 'Reconciliation · Business OS' };
export const dynamic = 'force-dynamic';

const STATUS: Record<string, string> = {
  in_progress: 'In progress',
  pending_approval: 'Waiting for approval',
  approved: 'Approved',
};

export default async function ReconciliationPage({
  params,
}: {
  params: Promise<{ accountId: string; id: string }>;
}) {
  const { accountId, id } = await params;
  const path = `/accounting/bank/${accountId}/reconcile/${id}`;
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  const canRead = can('bank.read');
  const canReconcile = can('bank.reconcile');
  const canReopen = can('bank.entry.confirm');
  const hub = (children: ReactNode, actions?: ReactNode) => (
    <HubLayout
      entryId="finance.bank"
      title="Reconciliation"
      activeHref="/accounting/bank/reconciliations"
      can={can}
      actions={actions}
    >
      {children}
    </HubLayout>
  );

  if (!canRead) {
    return hub(
      <Alert tone="info" role="alert" title="Your roles do not include bank reconciliations." />,
    );
  }

  let rec;
  try {
    rec = await getBankReconciliation(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    const problem = reconciliationFailure(error, 'load');
    return hub(
      <Alert
        tone={error instanceof ApiError && error.status === 403 ? 'info' : 'error'}
        role="alert"
        title={problem.message}
        actions={<Link href={path}>Reload this page</Link>}
      />,
    );
  }

  if (rec.bankAccountId !== accountId) notFound();
  const status = BankReconciliationStatusSchema.safeParse(rec.status);
  if (!status.success) notFound();
  const approval = await loadRecordApproval(session, rec.approvalRequestId);
  const editable = canReconcile && status.data === 'in_progress';

  const actions = (
    <>
      {editable ? (
        <>
          <ReconciliationSubmit
            reconciliationId={rec.id}
            expectedVersion={rec.version}
            difference={rec.difference}
            idempotencyKey={randomUUID()}
            reloadHref={path}
          />
          <LinkButton href="/accounting/bank" variant="secondary">
            Add bank entry
          </LinkButton>
        </>
      ) : null}
      {canReopen && status.data === 'approved' ? (
        <TransactionFormDialog
          key={rec.version}
          trigger="Reopen"
          title="Reopen this reconciliation"
          description="Give a reason to return the latest approved reconciliation to in progress."
          submit="Reopen"
          successMessage="Reconciliation reopened"
          initial={initialReconciliationFormState(randomUUID())}
          action={reopenReconciliationAction}
          reloadHref={path}
        >
          {(state) => (
            <>
              <input type="hidden" name="id" value={rec.id} />
              <input type="hidden" name="expectedVersion" value={rec.version} />
              <Field label="Reason" error={state.errors?.reason}>
                {(control) => <Textarea required maxLength={500} name="reason" {...control} />}
              </Field>
            </>
          )}
        </TransactionFormDialog>
      ) : null}
    </>
  );

  return hub(
    <>
      <Panel title="Reconciliation details">
        <p>
          {rec.bankAccountName} · as of {rec.asOfDate} · {STATUS[status.data]}
        </p>
        <ReconciliationTotals rec={rec} />
        {rec.reopenReason !== null ? <p>Reopened: {rec.reopenReason}</p> : null}
      </Panel>
      <MatchBoard key={rec.version} rec={rec} canEdit={editable} idempotencyKey={randomUUID()} />
      {rec.approvalRequestId !== null ? (
        <RecordApprovalPanel
          {...approval}
          idempotencyKey={randomUUID()}
          reloadHref={path}
          title="Approval"
        />
      ) : null}
    </>,
    actions,
  );
}
