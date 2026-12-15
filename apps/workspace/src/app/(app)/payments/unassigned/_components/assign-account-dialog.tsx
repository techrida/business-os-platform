'use client';

import { useActionState, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Field, Select } from '@/components/ui/field';
import type { BankAccountSummaryDto, UnassignedDepositDto } from '@bos/contracts';

import { assignDepositAction } from '../actions';
import type { ActionState } from '../../../accounting/bank/_lib/state';

export function AssignAccountDialog(props: {
  deposit: UnassignedDepositDto;
  accounts: readonly BankAccountSummaryDto[];
  idempotencyKey: string;
}): ReactNode {
  const currencyAccounts = props.accounts.filter(
    (account) => account.currency === props.deposit.currency,
  );
  const [account, setAccount] = useState(
    currencyAccounts[0] ? `${currencyAccounts[0].kind}:${currencyAccounts[0].id}` : '',
  );
  const [state, formAction, pending] = useActionState<ActionState, FormData>(assignDepositAction, {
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
      blocked={currencyAccounts.length === 0}
      refreshOnDone
      triggerLabel="Pick the account"
      title="Pick the account"
      intro={
        'Which account did this receipt land in? The amount moves there from "bank not yet known".'
      }
      submitLabel="Save"
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction}>
            <input type="hidden" name="paymentId" value={props.deposit.paymentId} />
            <input type="hidden" name="expectedVersion" value={props.deposit.version} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {state.error ? (
              <Alert ref={summary} tabIndex={-1} tone="error" role="alert">
                {state.error}
              </Alert>
            ) : null}
            {currencyAccounts.length === 0 ? (
              <p>No account in {props.deposit.currency}. Add one in Settings first.</p>
            ) : (
              <Field label="Account" error={state.errors?.account}>
                {(control) => (
                  <Select
                    name="account"
                    value={account}
                    onChange={(event) => setAccount(event.target.value)}
                    {...control}
                  >
                    {currencyAccounts.map((item) => (
                      <option key={`${item.kind}:${item.id}`} value={`${item.kind}:${item.id}`}>
                        {item.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
            <PendingLine pending={pending} words="Assigning the receipt" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
