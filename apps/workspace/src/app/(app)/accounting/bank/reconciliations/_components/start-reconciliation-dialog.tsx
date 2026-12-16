'use client';

import type { CompanyBankAccount } from '@bos/contracts';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';

import { startReconciliationAction } from '../actions';
import { initialReconciliationFormState } from '../_lib/state';

export function StartReconciliationDialog({
  accounts,
  idempotencyKey,
}: {
  accounts: CompanyBankAccount[];
  idempotencyKey: string;
}) {
  return (
    <TransactionFormDialog
      trigger="Start reconciliation"
      primary
      title="Start a reconciliation"
      description="Choose the bank account, statement date and closing balance."
      submit="Start"
      successMessage="Reconciliation started"
      initial={initialReconciliationFormState(idempotencyKey)}
      action={startReconciliationAction}
      reloadHref="/accounting/bank/reconciliations"
    >
      {(state) => (
        <>
          <Field label="Bank account" error={state.errors?.bankAccountId}>
            {(control) => (
              <Select name="bankAccountId" required defaultValue="" {...control}>
                <option value="" disabled>
                  Choose a bank account
                </option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} ({account.currency})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Statement date" error={state.errors?.asOfDate}>
            {(control) => <DatePicker name="asOfDate" required {...control} />}
          </Field>
          <Field label="Statement balance" error={state.errors?.statementBalance}>
            {(control) => (
              <Input name="statementBalance" inputMode="decimal" required {...control} />
            )}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}
