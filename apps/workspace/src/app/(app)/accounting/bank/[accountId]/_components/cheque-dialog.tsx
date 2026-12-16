'use client';

import type { BankAccountSummaryDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { useActionState, useId, useRef, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input } from '@/components/ui/field';
import { Radio, RadioGroup } from '@/components/ui/checkbox';

import styles from '../../bank.module.css';
import { registerChequeAction } from '../../actions';
import type { ActionState } from '../../_lib/state';

export function ChequeDialog(props: {
  account: BankAccountSummaryDto;
  idempotencyKey: string;
}): ReactNode {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(registerChequeAction, {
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
      triggerLabel="Register cheque"
      title="Register cheque"
      intro="Register a cheque written from or received into this account."
      submitLabel="Register cheque"
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="bankAccountId" value={props.account.id} />
            <input type="hidden" name="currency" value={props.account.currency} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {state.error ? (
              <Alert ref={summary} tabIndex={-1} tone="error" role="alert">
                {state.error}
              </Alert>
            ) : null}
            <Field label="Direction" error={state.errors?.direction}>
              {(control) => (
                <RadioGroup
                  name="direction"
                  defaultValue="issued"
                  aria-label="Direction"
                  className={styles.actions}
                  {...control}
                >
                  <label>
                    <Radio value="issued" /> Issued
                  </label>
                  <label>
                    <Radio value="received" /> Received
                  </label>
                </RadioGroup>
              )}
            </Field>
            <Field label="Cheque number" error={state.errors?.chequeNo}>
              {(control) => <Input name="chequeNo" required maxLength={40} {...control} />}
            </Field>
            <Field label="Cheque date" error={state.errors?.chequeDate}>
              {(control) => (
                <DatePicker
                  name="chequeDate"
                  required
                  defaultValue={kathmanduDateString(new Date())}
                  {...control}
                />
              )}
            </Field>
            <Field label="Amount" error={state.errors?.amount}>
              {(control) => <Input name="amount" inputMode="decimal" required {...control} />}
            </Field>
            <Field label="Party" error={state.errors?.partyName}>
              {(control) => <Input name="partyName" maxLength={200} required {...control} />}
            </Field>
            <PendingLine pending={pending} words="Registering the cheque" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
