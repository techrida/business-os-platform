'use client';

import { useState } from 'react';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Field, Input } from '@/components/ui/field';

import { renewRecurrenceAction, type RecurrenceActionState } from './recurrence-actions';

/** Add periods after the last one of a recurring order. The new lines are dated like the existing ones. */
export function RenewDialog({
  salesOrderId,
  expectedVersion,
  idempotencyKey,
  reloadHref,
}: {
  salesOrderId: string;
  expectedVersion: number;
  idempotencyKey: string;
  reloadHref: string;
}) {
  const [periods, setPeriods] = useState('12');
  return (
    <TransactionFormDialog<RecurrenceActionState>
      trigger="Renew"
      title="Renew this recurrence?"
      description="New periods are added after the last one, billed at the same amount. The order total grows by the new periods."
      submit="Renew"
      successMessage="Recurrence renewed"
      initial={{ key: idempotencyKey }}
      action={renewRecurrenceAction}
      reloadHref={reloadHref}
    >
      {(state) => (
        <>
          <input type="hidden" name="salesOrderId" value={salesOrderId} />
          <input type="hidden" name="expectedVersion" value={expectedVersion} />
          <Field label="Number of periods" error={state.errors?.termPeriods}>
            {(control) => (
              <Input
                {...control}
                name="termPeriods"
                inputMode="numeric"
                maxLength={2}
                value={periods}
                onChange={(e) => setPeriods(e.target.value.replace(/\D/g, ''))}
                required
              />
            )}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}
