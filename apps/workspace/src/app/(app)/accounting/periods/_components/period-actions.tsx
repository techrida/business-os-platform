'use client';

import type { FiscalPeriodDto } from '@bos/contracts';
import { useState } from 'react';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Field, Textarea } from '@/components/ui/field';

import { hardClosePeriodAction, softClosePeriodAction } from '../actions';
import { initialPeriodFormState } from '../_lib/state';
import styles from '../periods.module.css';
import { ReopenDialog } from './reopen-dialog';

const PATH = '/accounting/periods';

export interface PeriodActionsProps {
  period: FiscalPeriodDto;
}

export function PeriodActions({ period }: PeriodActionsProps) {
  const [soleReason, setSoleReason] = useState('');

  if (period.status === 'open') {
    return (
      <div className={styles.inline}>
        <TransactionFormDialog
          trigger="Soft close"
          title={`Soft close ${period.name}`}
          description={`New documents dated in ${period.name} are refused or moved, unless the person may post into a soft-closed month.`}
          submit="Soft close"
          successMessage="Month soft closed"
          initial={initialPeriodFormState(`${period.id}-soft-${period.version}`)}
          action={softClosePeriodAction}
          reloadHref={PATH}
        >
          {() => (
            <>
              <input type="hidden" name="id" value={period.id} />
              <input type="hidden" name="expectedVersion" value={period.version} />
            </>
          )}
        </TransactionFormDialog>
      </div>
    );
  }

  if (period.status === 'soft_closed') {
    return (
      <div className={styles.inline}>
        <ReopenDialog period={period} mode="reopen" />
        <TransactionFormDialog
          trigger="Hard close"
          destructive
          title={`Hard close ${period.name}`}
          description="A hard-closed month takes no documents at all. Reopening it needs the Founder's approval. Another person than the one who soft closed it must do this."
          submit="Hard close"
          successMessage="Month hard closed"
          initial={initialPeriodFormState(`${period.id}-hard-${period.version}`)}
          action={hardClosePeriodAction}
          reloadHref={PATH}
        >
          {(state) => (
            <>
              <input type="hidden" name="id" value={period.id} />
              <input type="hidden" name="expectedVersion" value={period.version} />
              <Field
                label="Reason you are closing it alone"
                hint="Only needed when nobody else may close periods."
                error={state.errors?.soleEligibleReason}
              >
                {(props) => (
                  <Textarea
                    {...props}
                    name="soleEligibleReason"
                    value={soleReason}
                    onChange={(event) => setSoleReason(event.target.value)}
                    maxLength={500}
                    rows={3}
                  />
                )}
              </Field>
            </>
          )}
        </TransactionFormDialog>
      </div>
    );
  }

  return (
    <div className={styles.inline}>
      <ReopenDialog period={period} mode="request" />
    </div>
  );
}
