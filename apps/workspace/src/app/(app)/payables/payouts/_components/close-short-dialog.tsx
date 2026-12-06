'use client';

import type { Currency } from '@bos/contracts';
import { useActionState, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { useNumberSystems } from '@/components/ui/number-system-context';
import { Field, Textarea } from '@/components/ui/field';

import { poMoney } from '../../../procurement/orders/_lib/model';
import styles from '../../payables.module.css';
import { closeShortAction } from '../actions';
import type { ActionState } from '../_lib/state';

/** Closes the unpaid remainder of a part-paid request. The page keys it on the request's `id:version`. */
export function CloseShortDialog(props: {
  requestId: string;
  expectedVersion: number;
  outstanding: string;
  currency: Currency;
  idempotencyKey: string;
}): ReactNode {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(closeShortAction, {
    key: props.idempotencyKey,
  });
  const [reason, setReason] = useState('');
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const numberSystems = useNumberSystems();
  const outstanding = poMoney(props.outstanding, props.currency, numberSystems);
  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      refreshOnDone
      triggerLabel="Close short"
      title="Close short"
      submitLabel="Close short"
      intro={`Close the unpaid remainder of ${outstanding}. The bill keeps its open amount; nothing more will be paid on this request.`}
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="requestId" value={props.requestId} />
            <input type="hidden" name="expectedVersion" value={props.expectedVersion} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {state.error ? (
              <Alert
                ref={summary}
                tabIndex={-1}
                tone="error"
                role="alert"
                actions={
                  state.reload ? (
                    <a href={`/payables/payment-requests/${props.requestId}`}>Reload this page</a>
                  ) : null
                }
              >
                {state.error}
              </Alert>
            ) : null}
            <Field label="Reason" error={state.errors?.['reason']}>
              {(control) => (
                <Textarea
                  name="reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={3}
                  maxLength={500}
                  required
                  {...control}
                />
              )}
            </Field>
            <PendingLine pending={pending} words="Closing the request" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
