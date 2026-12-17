'use client';

import type { CashAccountDto, CompanyBankAccount } from '@bos/contracts';
import { PAYMENT_METHODS } from '@bos/contracts/constants';
import { kathmanduDateString } from '@bos/locale';
import { useActionState, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import type { PaymentRequestDetail } from '@/lib/api-payables';
import { accountLabel } from '@/lib/company-account-options';

import { methodLabel } from '../../../payments/_lib/status';
import formStyles from '../../../payments/new/payment-form.module.css';
import { DoneNote, PayoutProofPicker } from '../../_components/payout-proof-picker';
import styles from '../../payables.module.css';
import { recordPaymentAction } from '../actions';
import type { ActionState } from '../_lib/state';

type Line = { id: string; lineNo: number; label: string; left: string };
type Props = {
  request: PaymentRequestDetail;
  lines: readonly Line[];
  accounts: readonly CompanyBankAccount[];
  cashAccounts?: readonly CashAccountDto[];
  idempotencyKey: string;
};

/**
 * `Record payment` on a payment request. The dialog is not keyed by the page: recording does not change the request,
 * so the done text stays up through the page's re-render. Closing a done dialog starts a fresh form.
 */
export function RecordPaymentDialog(props: Props): ReactNode {
  const [generation, setGeneration] = useState(0);
  return (
    <RecordPaymentForm
      key={generation}
      {...props}
      onDoneClosed={() => setGeneration((g) => g + 1)}
    />
  );
}

function RecordPaymentForm({
  request,
  lines,
  accounts,
  cashAccounts = [],
  idempotencyKey,
  onDoneClosed,
}: Props & { onDoneClosed: () => void }) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(recordPaymentAction, {
    key: idempotencyKey,
  });
  const [uploading, setUploading] = useState(false);
  const [paidOn, setPaidOn] = useState(() => kathmanduDateString(new Date()));
  const [chequeDate, setChequeDate] = useState(paidOn);
  const [method, setMethod] = useState<string>('bank_transfer');
  const [cashAccountId, setCashAccountId] = useState('');
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const usable = accounts.filter(
    (account) => account.currency === request.currency && account.status === 'active',
  );
  const usableCashAccounts = cashAccounts.filter(
    (account) => account.currency === request.currency && account.status === 'active',
  );
  const open = lines.filter((line) => Number(line.left) > 0);
  const errors = state.errors ?? {};

  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      blocked={uploading || (method === 'cash' && usableCashAccounts.length === 0)}
      refreshOnDone
      triggerVariant="primary"
      triggerLabel="Record payment"
      title="Record payment"
      submitLabel="Record payment"
      intro="Record money you already paid at the bank. A second person confirms it before the bill is marked paid."
    >
      <div ref={wrap}>
        {state.done ? (
          <DoneNote text={state.done} onGone={onDoneClosed} />
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="requestId" value={request.id} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {state.error ? (
              <Alert
                ref={summary}
                tabIndex={-1}
                tone="error"
                role="alert"
                actions={
                  state.reload ? (
                    <a href={`/payables/payment-requests/${request.id}`}>Reload this page</a>
                  ) : null
                }
              >
                {state.error}
              </Alert>
            ) : null}
            <Field label="Paid on" error={errors['paidOn']}>
              {(control) => (
                <DatePicker
                  {...control}
                  name="paidOn"
                  required
                  value={paidOn}
                  onChange={setPaidOn}
                />
              )}
            </Field>
            {method === 'cash' ? (
              <Field
                label="Cash account"
                error={errors['fromCashAccountId']}
                hint={
                  usableCashAccounts.length === 0
                    ? `No cash account in ${request.currency}.`
                    : undefined
                }
              >
                {(control) => (
                  <Select
                    name="fromCashAccountId"
                    disabled={usableCashAccounts.length === 0}
                    value={
                      usableCashAccounts.some((account) => account.id === cashAccountId)
                        ? cashAccountId
                        : (usableCashAccounts[0]?.id ?? '')
                    }
                    {...control}
                    onChange={(event) => setCashAccountId(event.target.value)}
                  >
                    {usableCashAccounts.length === 0 ? (
                      <option value="">No cash account</option>
                    ) : null}
                    {usableCashAccounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ) : (
              <Field label="From account" error={errors['fromBankAccountId']}>
                {(control) => (
                  <Select
                    name="fromBankAccountId"
                    defaultValue={
                      usable.some((a) => a.id === request.fromBankAccountId)
                        ? request.fromBankAccountId
                        : (usable[0]?.id ?? '')
                    }
                    {...control}
                  >
                    {usable.map((account) => (
                      <option key={account.id} value={account.id}>
                        {accountLabel('bank', account.id, accounts)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
            <Field label="Method" error={errors['method']}>
              {(control) => (
                <Select
                  name="method"
                  value={method}
                  {...control}
                  onChange={(event) => {
                    const nextMethod = event.target.value;
                    setMethod(nextMethod);
                    if (nextMethod === 'cheque') setChequeDate(paidOn);
                  }}
                >
                  {PAYMENT_METHODS.map((paymentMethod) => (
                    <option key={paymentMethod} value={paymentMethod}>
                      {methodLabel(paymentMethod)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {method === 'cheque' ? (
              <>
                <Field label="Cheque number" error={errors['chequeNo']}>
                  {(control) => <Input name="chequeNo" maxLength={40} {...control} />}
                </Field>
                <Field label="Cheque date" error={errors['chequeDate']}>
                  {(control) => (
                    <DatePicker
                      {...control}
                      name="chequeDate"
                      required
                      value={chequeDate}
                      onChange={setChequeDate}
                    />
                  )}
                </Field>
              </>
            ) : null}
            <Field label="Reference" error={errors['bankReference']}>
              {(control) => <Input name="bankReference" maxLength={80} {...control} />}
            </Field>
            <fieldset className={styles.form}>
              <legend>Amount</legend>
              {errors['lines'] ? (
                <p role="alert" className={formStyles.status}>
                  {errors['lines']}
                </p>
              ) : null}
              {open.map((line) => (
                <Field
                  key={line.id}
                  label={`Amount for ${line.label}`}
                  hint={`Left to pay: ${line.left}`}
                  error={errors[`amount.${line.id}`]}
                >
                  {(control) => (
                    <Input
                      name={`amount.${line.id}`}
                      inputMode="decimal"
                      defaultValue={line.left}
                      {...control}
                    />
                  )}
                </Field>
              ))}
            </fieldset>
            <PayoutProofPicker
              endpoint="/payables/payouts/proofs"
              ownerHeaderName="x-payment-request-id"
              ownerId={request.id}
              pending={pending}
              error={errors['proofDocumentIds']}
              onUploadingChange={setUploading}
            />
            <PendingLine pending={pending} words="Recording the payment" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
