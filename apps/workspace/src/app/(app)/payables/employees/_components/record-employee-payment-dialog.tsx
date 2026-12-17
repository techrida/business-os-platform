'use client';

import type { CompanyBankAccount } from '@bos/contracts';
import { PAYMENT_METHODS } from '@bos/contracts/constants';
import { kathmanduDateString } from '@bos/locale';
import { useActionState, useId, useRef, useState, type ReactNode } from 'react';

import {
  ActionDialog,
  PendingLine,
  useFocusOnProblem,
} from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import { accountLabel } from '@/lib/company-account-options';

import { methodLabel } from '../../../payments/_lib/status';
import formStyles from '../../../payments/new/payment-form.module.css';
import { DoneNote, PayoutProofPicker } from '../../_components/payout-proof-picker';
import styles from '../../payables.module.css';
import { recordEmployeePaymentAction } from '../actions';
import type { PayableGroup } from '../_lib/group';
import type { ActionState } from '../../payouts/_lib/state';

type Props = {
  group: PayableGroup;
  accounts: readonly CompanyBankAccount[];
  idempotencyKey: string;
};

/** A single employee and direction per payment, with every open item selected initially. */
export function RecordEmployeePaymentDialog(props: Props): ReactNode {
  const [generation, setGeneration] = useState(0);
  return (
    <EmployeePaymentForm
      key={generation}
      {...props}
      onDoneClosed={() => setGeneration((value) => value + 1)}
    />
  );
}

function EmployeePaymentForm({
  group,
  accounts,
  idempotencyKey,
  onDoneClosed,
}: Props & { onDoneClosed: () => void }) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    recordEmployeePaymentAction,
    { key: idempotencyKey },
  );
  const [uploading, setUploading] = useState(false);
  const [paidOn, setPaidOn] = useState(() => kathmanduDateString(new Date()));
  const [method, setMethod] = useState<string>('bank_transfer');
  const wrap = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrap, summary);
  const formId = useId();
  const open = group.items.filter((item) => item.status === 'open');
  const errors = state.errors ?? {};
  const availableMethods = PAYMENT_METHODS.filter(
    (paymentMethod) => paymentMethod !== 'cash' && paymentMethod !== 'cheque',
  );

  const triggerLabel = group.direction === 'pay' ? 'Record payment' : 'Record money received';
  return (
    <ActionDialog
      formId={formId}
      pending={pending}
      done={state.done !== undefined}
      blocked={uploading}
      refreshOnDone
      triggerVariant="primary"
      triggerLabel={triggerLabel}
      title={triggerLabel}
      submitLabel={triggerLabel}
      intro={
        group.direction === 'pay'
          ? `Record money you already paid to ${group.employeeName}. A second person confirms it before the claim shows paid.`
          : `Record money ${group.employeeName} paid back. A second person confirms it.`
      }
    >
      <div ref={wrap}>
        {state.done ? (
          <DoneNote text={state.done} onGone={onDoneClosed} />
        ) : (
          <form noValidate id={formId} action={formAction} className={styles.form}>
            <input type="hidden" name="direction" value={group.direction} />
            <input type="hidden" name="idempotencyKey" value={state.key} />
            {open.map((item) => (
              <input
                key={item.handoffId}
                type="hidden"
                name="availableHandoffIds"
                value={item.handoffId}
              />
            ))}
            {state.error ? (
              <Alert
                ref={summary}
                tabIndex={-1}
                tone="error"
                role="alert"
                actions={state.reload ? <a href="/payables/employees">Reload this page</a> : null}
              >
                {state.error}
              </Alert>
            ) : null}
            {open.map((item) => (
              <label key={item.handoffId} className={formStyles.proof}>
                <Checkbox
                  name="handoffIds"
                  value={item.handoffId}
                  defaultChecked
                  aria-label={`${item.sourceNumber} NPR ${item.amountNpr}`}
                />
                <span>
                  {item.sourceNumber} NPR {item.amountNpr}
                </span>
              </label>
            ))}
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
            <Field
              label="Account"
              error={errors['fromBankAccountId']}
              hint={accounts.length === 0 ? 'No active bank account in NPR.' : undefined}
            >
              {(control) => (
                <Select
                  name="fromBankAccountId"
                  defaultValue={accounts[0]?.id ?? ''}
                  disabled={accounts.length === 0}
                  {...control}
                >
                  {accounts.length === 0 ? <option value="">No active bank account</option> : null}
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {accountLabel('bank', account.id, accounts)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Method" error={errors['method']}>
              {(control) => (
                <Select
                  name="method"
                  value={method}
                  {...control}
                  onChange={(event) => setMethod(event.target.value)}
                >
                  {availableMethods.map((paymentMethod) => (
                    <option key={paymentMethod} value={paymentMethod}>
                      {methodLabel(paymentMethod)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Reference" optional error={errors['bankReference']}>
              {(control) => <Input name="bankReference" maxLength={80} {...control} />}
            </Field>
            <PayoutProofPicker
              endpoint="/payables/employees/proofs"
              ownerHeaderName="x-employee-id"
              ownerId={group.employeeId}
              optional
              pending={pending}
              error={errors['proofDocumentIds']}
              onUploadingChange={setUploading}
            />
            <PendingLine pending={pending} words="Recording the employee payment" />
          </form>
        )}
      </div>
    </ActionDialog>
  );
}
