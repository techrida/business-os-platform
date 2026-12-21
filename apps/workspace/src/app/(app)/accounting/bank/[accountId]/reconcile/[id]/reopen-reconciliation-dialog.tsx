'use client';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Field, Textarea } from '@/components/ui/field';

import { reopenReconciliationAction } from '../../../reconciliations/actions';
import { initialReconciliationFormState } from '../../../reconciliations/_lib/state';

export function ReopenReconciliationDialog({
  reconciliationId,
  expectedVersion,
  idempotencyKey,
  reloadHref,
}: {
  reconciliationId: string;
  expectedVersion: number;
  idempotencyKey: string;
  reloadHref: string;
}) {
  return (
    <TransactionFormDialog
      trigger="Reopen"
      title="Reopen this reconciliation"
      description="Give a reason to return the latest approved reconciliation to in progress."
      submit="Reopen"
      successMessage="Reconciliation reopened"
      initial={initialReconciliationFormState(idempotencyKey)}
      action={reopenReconciliationAction}
      reloadHref={reloadHref}
    >
      {(state) => (
        <>
          <input type="hidden" name="id" value={reconciliationId} />
          <input type="hidden" name="expectedVersion" value={expectedVersion} />
          <Field label="Reason" error={state.errors?.reason}>
            {(control) => <Textarea required maxLength={500} name="reason" {...control} />}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}
