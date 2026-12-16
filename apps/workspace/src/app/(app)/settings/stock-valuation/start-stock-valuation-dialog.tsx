'use client';

import { useState } from 'react';

import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';

import { startStockValuationAction } from './actions';
import { initialStockValuationFormState } from './_lib/state';

export function StartStockValuationDialog({ version, today }: { version: number; today: string }) {
  const [initial] = useState(() => initialStockValuationFormState(globalThis.crypto.randomUUID()));

  return (
    <TransactionFormDialog
      trigger="Set start date"
      primary
      title="Set the stock valuation start date"
      description="The date can be set once and never changed."
      submit="Set start date"
      successMessage="Stock valuation started"
      initial={initial}
      action={startStockValuationAction}
      reloadHref="/settings/stock-valuation"
      destructive
      focusHeadingOnDone
    >
      {(state) => (
        <>
          <input type="hidden" name="expectedVersion" value={version} />
          <Field label="Start date" error={state.errors?.startDate}>
            {(control) => (
              <DatePicker
                {...control}
                name="startDate"
                defaultValue={today}
                required
                validation="aria"
                invalid={state.errors?.startDate !== undefined}
              />
            )}
          </Field>
          <div>
            <Checkbox
              id="stock-valuation-confirm"
              name="confirm"
              value="on"
              aria-invalid={state.errors?.confirm ? true : undefined}
              aria-describedby={state.errors?.confirm ? 'stock-valuation-confirm-error' : undefined}
            />{' '}
            <label htmlFor="stock-valuation-confirm">
              I understand this date cannot be changed
            </label>
            {state.errors?.confirm ? (
              <p id="stock-valuation-confirm-error" role="alert">
                {state.errors.confirm}
              </p>
            ) : null}
          </div>
        </>
      )}
    </TransactionFormDialog>
  );
}
