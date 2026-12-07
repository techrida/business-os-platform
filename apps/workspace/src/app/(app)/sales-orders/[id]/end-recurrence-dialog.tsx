'use client';

import { useState } from 'react';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Field, Textarea } from '@/components/ui/field';

import { endRecurrenceAction, type RecurrenceActionState } from './recurrence-actions';

/** Stop a recurring order from billing more periods. Periods already invoiced or paid stay as they are. */
export function EndRecurrenceDialog({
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
  const [reason, setReason] = useState('');
  return (
    <TransactionFormDialog<RecurrenceActionState>
      trigger="End recurrence"
      destructive
      title="End this recurrence?"
      description="Periods that are not yet billed are cancelled and no more are added. Periods already invoiced stay. This is final."
      submit="End recurrence"
      successMessage="Recurrence ended"
      initial={{ key: idempotencyKey }}
      action={endRecurrenceAction}
      reloadHref={reloadHref}
    >
      {(state) => (
        <>
          <input type="hidden" name="salesOrderId" value={salesOrderId} />
          <input type="hidden" name="expectedVersion" value={expectedVersion} />
          <Field label="Reason for ending" error={state.errors?.reason}>
            {(control) => (
              <Textarea
                {...control}
                name="reason"
                rows={4}
                maxLength={1000}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                required
              />
            )}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}
