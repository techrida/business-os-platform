'use client';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';

import { createFiscalYearAction } from '../actions';
import { initialPeriodFormState } from '../_lib/state';

const PATH = '/accounting/periods';

export interface CreateFiscalYearDialogProps {
  nextLabel: string;
  keySeed: string;
}

export function CreateFiscalYearDialog({ nextLabel, keySeed }: CreateFiscalYearDialogProps) {
  return (
    <TransactionFormDialog
      trigger="Create next fiscal year"
      primary
      title={`Create fiscal year ${nextLabel}`}
      description="Adds the 12 months of the year with their AD dates. Documents dated in these months are then checked against the month's status."
      submit="Create"
      successMessage="Fiscal year created"
      initial={initialPeriodFormState(`${keySeed}-create-fy`)}
      action={createFiscalYearAction}
      reloadHref={PATH}
    >
      {() => <input type="hidden" name="fiscalYear" value={nextLabel} />}
    </TransactionFormDialog>
  );
}
