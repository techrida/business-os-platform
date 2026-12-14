'use client';

import { useActionState, useId, useRef, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Field, Textarea } from '@/components/ui/field';
import type { BankEntryDto } from '@bos/contracts';

import styles from '../bank.module.css';
import { confirmBankEntryAction, reverseBankEntryAction } from '../actions';
import type { ActionState } from '../_lib/state';

export function EntryActions(props: { entry: BankEntryDto; idempotencyKey: string }): ReactNode {
  const recorded = props.entry.status === 'recorded';
  const action = recorded ? confirmBankEntryAction : reverseBankEntryAction;
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {
    key: props.idempotencyKey,
  });
  const formId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      refreshOnDone
      triggerLabel={recorded ? 'Confirm' : 'Reverse'}
      title={recorded ? 'Confirm' : 'Reverse'}
      intro={
        recorded
          ? 'Confirm that this money really moved. The entry gets its number and is posted to the books.'
          : "Reverse this entry. A reversing journal is posted on today's date."
      }
      submitLabel={recorded ? 'Confirm entry' : 'Reverse entry'}
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="entryId" value={props.entry.id} />
            <input type="hidden" name="expectedVersion" value={props.entry.version} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {state.error ? (
              <Alert ref={summary} tabIndex={-1} tone="error" role="alert">
                {state.error}
              </Alert>
            ) : null}
            {recorded ? (
              <Field
                label="Reason, only if nobody else can confirm"
                optional
                error={state.errors?.soleEligibleReason}
              >
                {(control) => (
                  <Textarea name="soleEligibleReason" rows={3} maxLength={500} {...control} />
                )}
              </Field>
            ) : (
              <Field label="Reason" error={state.errors?.reason}>
                {(control) => (
                  <Textarea name="reason" rows={3} maxLength={500} required {...control} />
                )}
              </Field>
            )}
            <PendingLine
              pending={pending}
              words={recorded ? 'Confirming the entry' : 'Reversing the entry'}
            />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
