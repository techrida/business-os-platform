'use client';

import { useActionState, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Field, Input, Textarea } from '@/components/ui/field';
import type { PayoutBatchDetail } from '@/lib/api-payout-batches';

import { poMoney } from '../../../procurement/orders/_lib/model';
import styles from '../../payables.module.css';
import { confirmPayoutBatchAction } from '../actions';
import type { ActionState } from '../_lib/state';

export function ConfirmBatchDialog({
  batch,
  isPreparer,
  idempotencyKey,
}: {
  batch: PayoutBatchDetail;
  isPreparer: boolean;
  idempotencyKey?: string;
}): ReactNode {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    confirmPayoutBatchAction,
    {
      key: idempotencyKey ?? batch.id,
    },
  );
  const [outcomes, setOutcomes] = useState<Record<string, 'paid' | 'failed'>>({});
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
      triggerLabel="Confirm the batch"
      triggerVariant="primary"
      title="Confirm the batch"
      intro="Record the bank's outcome for every payment. Only paid rows receive payment numbers and settle their bills."
      submitLabel="Confirm the batch"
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
            {batch.payouts.map((payout) => {
              const outcome = outcomes[payout.id] ?? 'paid';
              return (
                <fieldset className={styles.lineGroup} key={payout.id}>
                  <legend>
                    {payout.payeeName ?? 'Payee not named'} ·{' '}
                    {poMoney(payout.amount, payout.currency)}
                  </legend>
                  <input type="hidden" name="payoutId" value={payout.id} />
                  <Field label="Outcome" error={state.errors?.[`outcome.${payout.id}`]}>
                    {(control) => (
                      <select
                        {...control}
                        name={`outcome.${payout.id}`}
                        value={outcome}
                        onChange={(event) =>
                          setOutcomes((current) => ({
                            ...current,
                            [payout.id]: event.currentTarget.value === 'failed' ? 'failed' : 'paid',
                          }))
                        }
                      >
                        <option value="paid">Paid</option>
                        <option value="failed">Failed</option>
                      </select>
                    )}
                  </Field>
                  <Field
                    label="Bank reference"
                    optional
                    error={state.errors?.[`${payout.id}.bankReference`]}
                  >
                    {(control) => (
                      <Input {...control} name={`bankReference.${payout.id}`} maxLength={80} />
                    )}
                  </Field>
                  <Field
                    label="Reason it failed"
                    error={state.errors?.[`${payout.id}.failureReason`]}
                    optional={outcome !== 'failed'}
                  >
                    {(control) => (
                      <Textarea
                        {...control}
                        name={`failureReason.${payout.id}`}
                        rows={2}
                        maxLength={300}
                        required={outcome === 'failed'}
                      />
                    )}
                  </Field>
                </fieldset>
              );
            })}
            {isPreparer ? (
              <Field label="Reason if you are the only eligible confirmer" optional>
                {(control) => (
                  <Textarea {...control} name="soleEligibleReason" rows={2} maxLength={500} />
                )}
              </Field>
            ) : null}
            <PendingLine pending={pending} words="Confirming the batch" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
