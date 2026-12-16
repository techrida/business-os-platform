'use client';

import type { CashAccountDto } from '@bos/contracts';
import { useActionState, useRef } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input, Select } from '@/components/ui/field';
import { Badge } from '@/components/ui/badge';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { money } from '@/lib/kernel-format';
import type { CurrencyChoice } from '@/lib/enabled-currencies';

import { IDLE, type ActionState } from '../action-state';
import { FormStatus } from '../ui';
import { useFormKey } from './use-form-key';
import styles from '../_components/settings.module.css';
import { createCashAccountAction, retireCashAccountAction } from './cash-actions';

function RetireCashButton(props: { account: CashAccountDto }) {
  const key = useRef<string | null>(null);
  return (
    <ConfirmDialog
      trigger={
        <Button
          type="button"
          variant="secondary"
          size="small"
          aria-label={`Retire ${props.account.name}`}
        >
          Retire
        </Button>
      }
      title={`Retire ${props.account.name}?`}
      description="The cash box stops being offered for new payments. It must have no book balance before it can be retired."
      confirmLabel="Retire cash account"
      onConfirm={async () => {
        key.current ??= crypto.randomUUID();
        const result = await retireCashAccountAction(
          props.account.id,
          props.account.version,
          key.current,
        );
        if (result.status === 'error') {
          toast.error(result.message);
          return false;
        }
        key.current = null;
        toast.success(result.message);
        return true;
      }}
    />
  );
}

export function CashAccountsManager(props: {
  accounts: readonly CashAccountDto[];
  currencies: readonly CurrencyChoice[];
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    createCashAccountAction,
    IDLE,
  );
  const key = useFormKey(props.idempotencyKey, state);
  const fields = state.status === 'error' ? (state.fields ?? {}) : {};
  const errors = state.fieldErrors ?? {};
  const active = props.accounts.filter((account) => account.status === 'active');
  const retired = props.accounts.filter((account) => account.status === 'retired');
  const rows = [...active, ...retired];

  return (
    <div className={styles.form}>
      <form noValidate action={formAction} className={styles.form} aria-label="Add a cash account">
        <input type="hidden" name="idempotencyKey" value={key} />
        <div className={styles.formRow}>
          <Field label="Name" error={errors.name}>
            {(control) => (
              <Input
                name="name"
                required
                maxLength={120}
                autoComplete="off"
                defaultValue={fields.name ?? ''}
                placeholder="Petty cash"
                {...control}
              />
            )}
          </Field>
          <Field label="Currency" error={errors.currency}>
            {(control) => (
              <Select
                name="currency"
                defaultValue={fields.currency ?? props.currencies[0]?.value ?? 'NPR'}
                {...control}
              >
                {props.currencies.map((currency) => (
                  <option key={currency.value} value={currency.value}>
                    {currency.value}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <div className={styles.actions}>
          <Button type="submit" disabled={pending}>
            Add cash account
          </Button>
          <FormStatus state={state} pending={pending} />
        </div>
      </form>
      {rows.length === 0 ? (
        <EmptyState title="No cash accounts yet" headingLevel={3} />
      ) : (
        <Table caption="Cash accounts" minWidth={480}>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Currency</Th>
              <Th align="end">Balance</Th>
              <Th>Status</Th>
              <Th align="end">
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((account) => (
              <tr key={account.id}>
                <Th scope="row">{account.name}</Th>
                <Td>{account.currency}</Td>
                <Td align="end" nowrap>
                  {money(account.balance, account.currency)}
                </Td>
                <Td>
                  {account.status === 'active' ? (
                    <Badge tone="success">Active</Badge>
                  ) : (
                    <Badge tone="neutral">Retired</Badge>
                  )}
                </Td>
                <Td align="end">
                  {account.status === 'active' ? <RetireCashButton account={account} /> : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
