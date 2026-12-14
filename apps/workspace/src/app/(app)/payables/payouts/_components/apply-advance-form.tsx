'use client';

import type { VendorAdvanceDto } from '@bos/contracts';
import { useActionState, useId, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { MoneyInput } from '@/components/ui/number-input';
import { useNumberSystems } from '@/components/ui/number-system-context';
import { money } from '@/lib/kernel-format';
import type { PaymentRequestItem } from '@/lib/api-payables';

import styles from '../../payables.module.css';
import { applyVendorAdvanceAction } from '../advance-actions';
import type { ActionState } from '../_lib/state';

export function ApplyAdvanceForm(props: {
  advance: VendorAdvanceDto;
  bills: readonly PaymentRequestItem[];
  idempotencyKey: string;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<ActionState, FormData>(applyVendorAdvanceAction, {
    key: props.idempotencyKey,
  });
  const [amount, setAmount] = useState('');
  const formId = useId();
  const numberSystems = useNumberSystems();
  const errors = state.errors ?? {};
  return state.done ? (
    <p role="status">{state.done}</p>
  ) : (
    <form id={formId} action={action} noValidate className={styles.form}>
      <input type="hidden" name="advanceItemId" value={props.advance.openItemId} />
      <input type="hidden" name="payoutId" value={props.advance.payoutId} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {state.error ? (
        <Alert
          tone="error"
          role="alert"
          actions={
            state.reload ? (
              <a href={`/payables/payouts/${props.advance.payoutId}`}>Reload this page</a>
            ) : null
          }
        >
          {state.error}
        </Alert>
      ) : null}
      <Field label="Bill" error={errors.billOpenItemId}>
        {(control) => (
          <Select name="billOpenItemId" defaultValue="" required {...control}>
            <option value="">Choose a bill</option>
            {props.bills.map((item) => (
              <option key={item.openItemId} value={item.openItemId}>
                {`${item.billNumber ?? item.vendorInvoiceNo} · ${money(item.availableAmount, item.currency, numberSystems)} left`}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field
        label="Amount"
        hint={`Up to ${money(props.advance.outstanding, props.advance.currency, numberSystems)} from this advance.`}
        error={errors.amount}
      >
        {(control) => (
          <MoneyInput
            name="amount"
            currency={props.advance.currency}
            value={amount}
            onValueChange={setAmount}
            required
            {...control}
          />
        )}
      </Field>
      <Button type="submit" disabled={pending}>
        {pending ? 'Setting against bill' : 'Set against bill'}
      </Button>
    </form>
  );
}
