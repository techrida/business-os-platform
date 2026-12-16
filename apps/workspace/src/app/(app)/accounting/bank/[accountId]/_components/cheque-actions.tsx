'use client';

import { useActionState, useId, useRef, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Textarea } from '@/components/ui/field';
import { Radio, RadioGroup } from '@/components/ui/checkbox';
import type { ChequeDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import styles from '../../bank.module.css';
import { bounceChequeAction, cancelChequeAction, clearChequeAction } from '../../actions';
import type { ActionState } from '../../_lib/state';

function ChequeCommand(props: {
  cheque: ChequeDto;
  accountId: string;
  keyValue: string;
  mode: 'clear' | 'cancel' | 'bounce';
}) {
  const action =
    props.mode === 'clear'
      ? clearChequeAction
      : props.mode === 'cancel'
        ? cancelChequeAction
        : bounceChequeAction;
  const label = props.mode === 'clear' ? 'Clear' : props.mode === 'cancel' ? 'Cancel' : 'Bounce';
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {
    key: props.keyValue,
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
      triggerLabel={label}
      title={label}
      intro={
        props.mode === 'bounce'
          ? 'The cheque bounced. A linked payment or receipt is reversed.'
          : `${label} this cheque in the register.`
      }
      submitLabel={
        props.mode === 'clear' ? 'Mark cleared' : props.mode === 'bounce' ? 'Mark bounced' : 'Save'
      }
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="chequeId" value={props.cheque.id} />
            <input type="hidden" name="expectedVersion" value={props.cheque.version} />
            <input type="hidden" name="accountId" value={props.accountId} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {state.error ? (
              <Alert ref={summary} tabIndex={-1} tone="error" role="alert">
                {state.error}
              </Alert>
            ) : null}
            {props.mode === 'clear' ? (
              <Field label="Cleared on" error={state.errors?.clearedOn}>
                {(control) => (
                  <DatePicker
                    name="clearedOn"
                    required
                    defaultValue={kathmanduDateString(new Date())}
                    {...control}
                  />
                )}
              </Field>
            ) : props.mode === 'cancel' ? (
              <>
                <Field label="Status" error={state.errors?.status}>
                  {(control) => (
                    <RadioGroup
                      name="status"
                      defaultValue="cancelled"
                      aria-label="Status"
                      className={styles.actions}
                      {...control}
                    >
                      <label>
                        <Radio value="cancelled" /> Cancelled
                      </label>
                      <label>
                        <Radio value="stale" /> Stale
                      </label>
                    </RadioGroup>
                  )}
                </Field>
                <Field label="Reason" error={state.errors?.reason}>
                  {(control) => (
                    <Textarea name="reason" rows={3} maxLength={500} required {...control} />
                  )}
                </Field>
              </>
            ) : (
              <Field label="Reason" error={state.errors?.reason}>
                {(control) => (
                  <Textarea name="reason" rows={3} maxLength={500} required {...control} />
                )}
              </Field>
            )}
            <PendingLine pending={pending} words={`${label}ing the cheque`} />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}

export function ChequeActions(props: {
  cheque: ChequeDto;
  accountId: string;
  canRecord: boolean;
  canConfirm: boolean;
  keys: { clear: string; cancel: string; bounce: string };
}): ReactNode {
  return (
    <div className={styles.actions}>
      {props.canRecord ? (
        <ChequeCommand
          cheque={props.cheque}
          accountId={props.accountId}
          keyValue={props.keys.clear}
          mode="clear"
        />
      ) : null}
      {props.canRecord ? (
        <ChequeCommand
          cheque={props.cheque}
          accountId={props.accountId}
          keyValue={props.keys.cancel}
          mode="cancel"
        />
      ) : null}
      {props.canConfirm ? (
        <ChequeCommand
          cheque={props.cheque}
          accountId={props.accountId}
          keyValue={props.keys.bounce}
          mode="bounce"
        />
      ) : null}
    </div>
  );
}
