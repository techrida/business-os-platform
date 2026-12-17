'use client';

import type { NumberSystems } from '@bos/locale';
import { useActionState, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Field, Input } from '@/components/ui/field';
import type { CompanyBankAccount } from '@bos/contracts';
import type { Payout } from '@/lib/api-payouts';

import { poMoney } from '../../../procurement/orders/_lib/model';
import styles from '../../payables.module.css';
import { createPayoutBatchAction } from '../actions';
import type { ActionState } from '../_lib/state';

export function NewBatchDialog({
  payouts,
  accounts,
  idempotencyKey,
  numberSystems,
}: {
  payouts: readonly Payout[];
  accounts: readonly CompanyBankAccount[];
  idempotencyKey: string;
  numberSystems: NumberSystems;
}): ReactNode {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    createPayoutBatchAction,
    {
      key: idempotencyKey,
    },
  );
  const activeAccounts = useMemo(
    () => accounts.filter((account) => account.status === 'active'),
    [accounts],
  );
  const [accountId, setAccountId] = useState(activeAccounts[0]?.id ?? '');
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const eligible = payouts.filter(
    (payout) =>
      payout.status === 'recorded' &&
      payout.method === 'bank_transfer' &&
      payout.batchId === null &&
      payout.fromBankAccountId === accountId,
  );

  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      refreshOnDone
      triggerLabel="New batch"
      triggerVariant="primary"
      title="New payment batch"
      intro="Choose recorded bank transfers from one active company account. The API checks eligibility again when you save."
      submitLabel="Create batch"
    >
      <div ref={wrap}>
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {state.error ? (
              <Alert ref={summary} tabIndex={-1} tone="error" role="alert">
                {state.error}
              </Alert>
            ) : null}
            <Field label="Paying account" error={state.errors?.fromBankAccountId}>
              {(control) => (
                <select
                  {...control}
                  name="fromBankAccountId"
                  required
                  value={accountId}
                  onChange={(event) => setAccountId(event.currentTarget.value)}
                >
                  <option value="">Choose an account</option>
                  {activeAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name} · {account.bankName} · {account.currency} · {account.last4}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <fieldset className={styles.lineGroup}>
              <legend>Payments eligible for this account</legend>
              {eligible.length === 0 ? (
                <p>No unbatched bank transfers are available for this account.</p>
              ) : (
                <div className={styles.form}>
                  {eligible.map((payout) => (
                    <label key={payout.id}>
                      <Input type="checkbox" name="payoutIds" value={payout.id} />{' '}
                      {payout.payeeName ?? 'Payee not named'} ·{' '}
                      {payout.paymentRequestNumber ?? 'Payment'} ·{' '}
                      {poMoney(payout.amount, payout.currency, numberSystems)}
                    </label>
                  ))}
                </div>
              )}
              {state.errors?.payoutIds ? (
                <p className={styles.fieldError}>{state.errors.payoutIds}</p>
              ) : null}
            </fieldset>
            <PendingLine pending={pending} words="Creating the batch" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
