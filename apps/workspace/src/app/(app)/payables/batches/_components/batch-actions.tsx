'use client';

import { useActionState, useId, useRef, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import type { PayoutBatchDetail } from '@/lib/api-payout-batches';

import styles from '../../payables.module.css';
import { cancelPayoutBatchAction, exportPayoutBatchAction } from '../actions';
import type { ActionState } from '../_lib/state';
import { ConfirmBatchDialog } from './confirm-batch-dialog';

function BatchCommand({
  batch,
  label,
  intro,
  action,
  idempotencyKey,
}: {
  batch: PayoutBatchDetail;
  label: string;
  intro: string;
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  idempotencyKey: string;
}): ReactNode {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {
    key: idempotencyKey,
  });
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();

  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      refreshOnDone
      triggerLabel={label}
      triggerVariant="secondary"
      title={label}
      intro={intro}
      submitLabel={label}
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="batchId" value={batch.id} />
            <input type="hidden" name="expectedVersion" value={batch.version} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {state.error ? (
              <Alert ref={summary} tabIndex={-1} tone="error" role="alert">
                {state.error}
              </Alert>
            ) : null}
            <p>{intro}</p>
            <PendingLine pending={pending} words={`${label}…`} />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}

export function BatchActions({
  batch,
  canRecord,
  canConfirm,
  isPreparer,
  keys,
}: {
  batch: PayoutBatchDetail;
  canRecord: boolean;
  canConfirm: boolean;
  isPreparer: boolean;
  keys: { export: string; confirm: string; cancel: string };
}): ReactNode {
  const actions: ReactNode[] = [];
  if (batch.status === 'draft' && canRecord && batch.payoutIdsWithoutProof.length === 0) {
    actions.push(
      <BatchCommand
        key="export"
        batch={batch}
        label="Export bank file"
        intro="Create the bank file for the payments in this batch. Exporting does not confirm that the bank paid them."
        action={exportPayoutBatchAction}
        idempotencyKey={keys.export}
      />,
    );
  }
  if (batch.status === 'exported' && canConfirm) {
    actions.push(
      <ConfirmBatchDialog
        key="confirm"
        batch={batch}
        isPreparer={isPreparer}
        idempotencyKey={keys.confirm}
      />,
    );
  }
  if ((batch.status === 'draft' || batch.status === 'exported') && canRecord) {
    actions.push(
      <BatchCommand
        key="cancel"
        batch={batch}
        label="Cancel batch"
        intro="Cancel this batch and return its payments to the unbatched list."
        action={cancelPayoutBatchAction}
        idempotencyKey={keys.cancel}
      />,
    );
  }
  return actions.length === 0 ? null : <div className={styles.headActions}>{actions}</div>;
}
