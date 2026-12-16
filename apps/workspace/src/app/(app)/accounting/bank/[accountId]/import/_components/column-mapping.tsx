'use client';

import type { BankImportDateFormat, BankImportProfileDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Radio, RadioGroup } from '@/components/ui/checkbox';
import { Field, Input, Select } from '@/components/ui/field';

import styles from '../../../bank.module.css';
import { saveColumnsAction } from '../actions';
import type { ActionState } from '../../../../../procurement/orders/_lib/state';

const DATE_FORMATS: readonly { value: BankImportDateFormat; label: string }[] = [
  { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD' },
  { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY' },
  { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY' },
  { value: 'DD-MMM-YYYY', label: 'DD-MMM-YYYY' },
];

const defaultValue = (column: number | undefined): string =>
  column === undefined ? '' : String(column + 1);

export function ColumnMapping({
  accountId,
  profile,
  idempotencyKey,
}: {
  accountId: string;
  profile: BankImportProfileDto | null;
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(saveColumnsAction, {
    key: idempotencyKey,
  });
  const [amountStyle, setAmountStyle] = useState<'two_columns' | 'signed'>(
    profile?.amountStyle ?? 'two_columns',
  );
  const [dateFormat, setDateFormat] = useState<BankImportDateFormat>(
    profile?.dateFormat === 'YYYY-MM-DD' ||
      profile?.dateFormat === 'DD/MM/YYYY' ||
      profile?.dateFormat === 'MM/DD/YYYY' ||
      profile?.dateFormat === 'DD-MMM-YYYY'
      ? profile.dateFormat
      : 'DD/MM/YYYY',
  );
  const map = profile?.columnMap;

  return (
    <form noValidate action={formAction} className={styles.form}>
      <input type="hidden" name="accountId" value={accountId} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {state.error ? (
        <Alert
          tone="error"
          role="alert"
          actions={state.reload ? <a href="?">Reload this page</a> : null}
        >
          {state.error}
        </Alert>
      ) : null}
      {state.errors?.columnMap ? (
        <Alert tone="error" role="alert">
          {state.errors.columnMap}
        </Alert>
      ) : null}

      <div className={styles.grid}>
        <Field label="Header rows" error={state.errors?.headerRows}>
          {(control) => (
            <Input
              name="headerRows"
              inputMode="numeric"
              defaultValue={String(profile?.headerRows ?? 1)}
              {...control}
            />
          )}
        </Field>
        <Field label="Date format" error={state.errors?.dateFormat}>
          {(control) => (
            <Select
              name="dateFormat"
              value={dateFormat}
              onChange={(event) => setDateFormat(event.target.value as BankImportDateFormat)}
              {...control}
            >
              {DATE_FORMATS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>

      <Field label="Amounts" error={state.errors?.amountStyle}>
        {(control) => (
          <RadioGroup
            name="amountStyle"
            value={amountStyle}
            onValueChange={(value) => setAmountStyle(value as 'two_columns' | 'signed')}
            className={styles.actions}
            {...control}
          >
            <label>
              <Radio value="two_columns" /> Money out and money in in two columns
            </label>
            <label>
              <Radio value="signed" /> One amount column, minus for money out
            </label>
          </RadioGroup>
        )}
      </Field>

      <div className={styles.grid}>
        <Field label="Date column" error={state.errors?.txnDate}>
          {(control) => (
            <Input
              name="txnDate"
              inputMode="numeric"
              defaultValue={defaultValue(map?.txnDate)}
              {...control}
            />
          )}
        </Field>
        <Field label="Value date column" optional error={state.errors?.valueDate}>
          {(control) => (
            <Input
              name="valueDate"
              inputMode="numeric"
              defaultValue={defaultValue(map?.valueDate)}
              {...control}
            />
          )}
        </Field>
        <Field label="Description column" error={state.errors?.description}>
          {(control) => (
            <Input
              name="description"
              inputMode="numeric"
              defaultValue={defaultValue(map?.description)}
              {...control}
            />
          )}
        </Field>
        <Field label="Reference column" optional error={state.errors?.reference}>
          {(control) => (
            <Input
              name="reference"
              inputMode="numeric"
              defaultValue={defaultValue(map?.reference)}
              {...control}
            />
          )}
        </Field>
        {amountStyle === 'two_columns' ? (
          <>
            <Field label="Money out column" error={state.errors?.debit}>
              {(control) => (
                <Input
                  name="debit"
                  inputMode="numeric"
                  defaultValue={defaultValue(map?.debit)}
                  {...control}
                />
              )}
            </Field>
            <Field label="Money in column" error={state.errors?.credit}>
              {(control) => (
                <Input
                  name="credit"
                  inputMode="numeric"
                  defaultValue={defaultValue(map?.credit)}
                  {...control}
                />
              )}
            </Field>
          </>
        ) : (
          <Field label="Amount column" error={state.errors?.amount}>
            {(control) => (
              <Input
                name="amount"
                inputMode="numeric"
                defaultValue={defaultValue(map?.amount)}
                {...control}
              />
            )}
          </Field>
        )}
        <Field label="Balance column" optional error={state.errors?.balance}>
          {(control) => (
            <Input
              name="balance"
              inputMode="numeric"
              defaultValue={defaultValue(map?.balance)}
              {...control}
            />
          )}
        </Field>
      </div>

      <div className={styles.actions}>
        <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
          Save columns
        </Button>
      </div>
      <p className={styles.note} role="status">
        {pending ? 'Saving columns' : ''}
      </p>
    </form>
  );
}
