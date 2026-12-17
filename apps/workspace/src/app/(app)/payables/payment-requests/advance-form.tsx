'use client';

import type { AdvanceOrderOptionDto, CompanyBankAccount } from '@bos/contracts';
import { useActionState, useId, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/field';
import { MoneyInput } from '@/components/ui/number-input';
import { useNumberSystems } from '@/components/ui/number-system-context';
import { PageHeader } from '@/components/ui/page';
import { bankAccountOptions } from '@/lib/company-account-options';
import { money } from '@/lib/kernel-format';

import type { ActionState } from '../../procurement/orders/_lib/state';
import styles from '../payables.module.css';
import { createAdvanceRequestAction } from './advance-actions';

export function AdvanceRequestForm(props: {
  orders: readonly AdvanceOrderOptionDto[];
  bankAccounts: readonly CompanyBankAccount[];
  idempotencyKey: string;
}): React.JSX.Element {
  const numberSystems = useNumberSystems();
  const eligible = props.orders.filter((order) => order.advanceLeft !== '0.00');
  const [purchaseOrderId, setPurchaseOrderId] = useState(eligible[0]?.id ?? '');
  const [fromBankAccountId, setFromBankAccountId] = useState('');
  const [advanceAmount, setAdvanceAmount] = useState('');
  const [state, action, pending] = useActionState<ActionState, FormData>(
    createAdvanceRequestAction,
    {
      key: props.idempotencyKey,
    },
  );
  const formId = useId();
  const order = eligible.find((option) => option.id === purchaseOrderId);
  const accountOptions = order
    ? bankAccountOptions(props.bankAccounts, {
        currency: order.currency,
        currentId: fromBankAccountId,
      })
    : [];
  const errors = state.errors ?? {};

  function chooseOrder(nextId: string) {
    const next = eligible.find((option) => option.id === nextId);
    setPurchaseOrderId(nextId);
    const currentAccount = props.bankAccounts.find((account) => account.id === fromBankAccountId);
    if (!next || currentAccount?.currency !== next.currency) {
      setFromBankAccountId('');
    }
  }

  const orderHint = order
    ? `${order.advancePercent}% of ${money(order.approvedTotal, order.currency, numberSystems)} may be advanced; ${money(order.advanceLeft, order.currency, numberSystems)} is left.`
    : undefined;

  return (
    <>
      <PageHeader
        title="New advance request"
        description="Pay a vendor before the bill, against an issued purchase order. The order sets how much may be paid in advance."
        actions={
          <>
            <LinkButton href="/payables/payment-requests" variant="secondary">
              Cancel
            </LinkButton>
            <Button type="submit" form={formId} disabled={pending}>
              {pending ? 'Creating draft advance' : 'Create draft advance'}
            </Button>
          </>
        }
      />
      <form id={formId} action={action} noValidate className={styles.form}>
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <input type="hidden" name="vendorPartyId" value={order?.vendorId ?? ''} />
        <input type="hidden" name="currency" value={order?.currency ?? ''} />
        {state.error ? (
          <Alert
            tone="error"
            role="alert"
            title={state.reload ? 'This page is out of date' : 'Nothing was saved'}
          >
            {state.error}
          </Alert>
        ) : null}
        <div className={styles.lineFields}>
          <Field label="Purchase order" error={errors.purchaseOrderId} hint={orderHint}>
            {(control) => (
              <Select
                name="purchaseOrderId"
                value={purchaseOrderId}
                required
                onChange={(event) => chooseOrder(event.target.value)}
                {...control}
              >
                <option value="">Choose a purchase order</option>
                {eligible.map((option) => (
                  <option value={option.id} key={option.id}>
                    {`${option.number} · ${option.vendorName}`}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Amount" error={errors.advanceAmount}>
            {(control) => (
              <MoneyInput
                name="advanceAmount"
                currency={order?.currency ?? 'NPR'}
                value={advanceAmount}
                onValueChange={setAdvanceAmount}
                required
                {...control}
              />
            )}
          </Field>
          <Field label="Pay from" error={errors.fromBankAccountId}>
            {(control) => (
              <Select
                name="fromBankAccountId"
                value={fromBankAccountId}
                required
                onChange={(event) => setFromBankAccountId(event.target.value)}
                {...control}
              >
                <option value="">Choose the bank account to pay from</option>
                {accountOptions.map((account) => (
                  <option value={account.id} key={account.id}>
                    {account.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <p role="status" className="sr-only" aria-live="polite">
          {pending ? 'Creating the draft advance' : ''}
        </p>
      </form>
    </>
  );
}
