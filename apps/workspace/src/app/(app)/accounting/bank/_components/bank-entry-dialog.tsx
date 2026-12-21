'use client';

import { CURRENCIES } from '@bos/contracts/constants';
import type { BankAccountSummaryDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { useActionState, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select, Textarea } from '@/components/ui/field';

import styles from '../bank.module.css';
import { recordBankEntryAction } from '../actions';
import type { ActionState } from '../_lib/state';

type EntryKind = 'transfer' | 'bank_charge' | 'interest' | 'cash_deposit' | 'cash_withdrawal';
type AccountChoice = { value: string; name: string };

function choices(
  accounts: readonly BankAccountSummaryDto[],
  kind: 'bank' | 'cash',
): AccountChoice[] {
  return accounts
    .filter((account) => account.kind === kind)
    .map((account) => ({ value: `${account.kind}:${account.id}`, name: account.name }));
}

export function BankEntryDialog(props: {
  accounts: readonly BankAccountSummaryDto[];
  idempotencyKey: string;
}): ReactNode {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    recordBankEntryAction,
    {
      key: props.idempotencyKey,
    },
  );
  const [kind, setKind] = useState<EntryKind>('transfer');
  const [currency, setCurrency] = useState('NPR');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const formId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);

  const fromChoices =
    kind === 'cash_deposit'
      ? choices(props.accounts, 'cash')
      : kind === 'transfer' || kind === 'bank_charge' || kind === 'cash_withdrawal'
        ? choices(props.accounts, 'bank')
        : [];
  const toChoices =
    kind === 'cash_withdrawal'
      ? choices(props.accounts, 'cash')
      : kind === 'transfer' || kind === 'interest' || kind === 'cash_deposit'
        ? choices(props.accounts, 'bank')
        : [];
  const showFrom = ['transfer', 'bank_charge', 'cash_deposit', 'cash_withdrawal'].includes(kind);
  const showTo = ['transfer', 'interest', 'cash_deposit', 'cash_withdrawal'].includes(kind);

  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      refreshOnDone
      triggerVariant="primary"
      triggerLabel="New bank entry"
      title="New bank entry"
      intro="Record money that moved without a bill or receipt. A second person confirms it."
      submitLabel="Record entry"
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
            <div className={styles.grid}>
              <Field label="Kind" error={state.errors?.kind}>
                {(control) => (
                  <Select
                    name="kind"
                    value={kind}
                    onChange={(event) => {
                      setKind(event.target.value as EntryKind);
                      setFrom('');
                      setTo('');
                    }}
                    {...control}
                  >
                    <option value="transfer">Transfer</option>
                    <option value="bank_charge">Bank charge</option>
                    <option value="interest">Interest</option>
                    <option value="cash_deposit">Cash deposit</option>
                    <option value="cash_withdrawal">Cash withdrawal</option>
                  </Select>
                )}
              </Field>
              {showFrom ? (
                <Field label="From account" error={state.errors?.from}>
                  {(control) => (
                    <Select
                      name="from"
                      value={from}
                      onChange={(event) => setFrom(event.target.value)}
                      {...control}
                    >
                      <option value="">Choose an account</option>
                      {fromChoices.map((account) => (
                        <option key={account.value} value={account.value}>
                          {account.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              ) : (
                <input type="hidden" name="from" value="" />
              )}
              {showTo ? (
                <Field label="To account" error={state.errors?.to}>
                  {(control) => (
                    <Select
                      name="to"
                      value={to}
                      onChange={(event) => setTo(event.target.value)}
                      {...control}
                    >
                      <option value="">Choose an account</option>
                      {toChoices.map((account) => (
                        <option key={account.value} value={account.value}>
                          {account.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              ) : (
                <input type="hidden" name="to" value="" />
              )}
              <Field label="Amount" error={state.errors?.amount}>
                {(control) => <Input name="amount" inputMode="decimal" required {...control} />}
              </Field>
              <Field label="Currency" error={state.errors?.currency}>
                {(control) => (
                  <Select
                    name="currency"
                    value={currency}
                    onChange={(event) => setCurrency(event.target.value)}
                    {...control}
                  >
                    {CURRENCIES.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Date" error={state.errors?.entryDate}>
                {(control) => (
                  <DatePicker
                    name="entryDate"
                    required
                    defaultValue={kathmanduDateString(new Date())}
                    {...control}
                  />
                )}
              </Field>
              <Field label="Reference" optional error={state.errors?.reference}>
                {(control) => <Input name="reference" maxLength={80} {...control} />}
              </Field>
            </div>
            <Field label="Memo" optional error={state.errors?.memo}>
              {(control) => <Textarea name="memo" rows={3} maxLength={300} {...control} />}
            </Field>
            {currency !== 'NPR' ? (
              <div className={styles.grid}>
                <Field label="Exchange rate" optional error={state.errors?.fxRate}>
                  {(control) => <Input name="fxRate" inputMode="decimal" {...control} />}
                </Field>
                <Field
                  label="Rate source"
                  optional
                  hint="Leave empty to use the rate of the entry date."
                  error={state.errors?.fxSource}
                >
                  {(control) => <Input name="fxSource" maxLength={60} {...control} />}
                </Field>
                <Field
                  label="Rate date"
                  optional
                  hint="Leave empty to use the rate of the entry date."
                  error={state.errors?.fxDate}
                >
                  {(control) => <DatePicker name="fxDate" {...control} />}
                </Field>
              </div>
            ) : null}
            <PendingLine pending={pending} words="Recording the entry" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
