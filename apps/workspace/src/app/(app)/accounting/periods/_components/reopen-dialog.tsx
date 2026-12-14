'use client';

import type { FiscalPeriodDto } from '@bos/contracts';
import { useState } from 'react';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Field, Textarea } from '@/components/ui/field';

import { reopenPeriodAction, requestPeriodReopenAction } from '../actions';
import { initialPeriodFormState } from '../_lib/state';

const PATH = '/accounting/periods';

export interface ReopenDialogProps {
  period: FiscalPeriodDto;
  mode: 'reopen' | 'request';
}

export function ReopenDialog({ period, mode }: ReopenDialogProps) {
  const [reason, setReason] = useState('');
  const isRequest = mode === 'request';

  return (
    <TransactionFormDialog
      trigger={isRequest ? 'Request reopen' : 'Reopen'}
      title={isRequest ? `Ask to reopen ${period.name}` : `Reopen ${period.name}`}
      description={
        isRequest
          ? 'The Founder approves the reopen. Until then the month stays hard closed.'
          : 'The month opens again for documents.'
      }
      submit={isRequest ? 'Send request' : 'Reopen'}
      successMessage={isRequest ? 'Reopen requested' : 'Month reopened'}
      initial={initialPeriodFormState(`${period.id}-${mode}-${period.version}`)}
      action={isRequest ? requestPeriodReopenAction : reopenPeriodAction}
      reloadHref={PATH}
    >
      {(state) => (
        <>
          <input type="hidden" name="id" value={period.id} />
          <input type="hidden" name="expectedVersion" value={period.version} />
          <Field label="Reason" error={state.errors?.reason}>
            {(props) => (
              <Textarea
                {...props}
                name="reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                required
                maxLength={500}
                rows={3}
              />
            )}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}
