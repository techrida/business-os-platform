'use client';

import { runAccrualAction } from '@/app/(app)/leave/admin/actions';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/field';

import { ActionDialog } from './action-dialog';
import styles from './leave.module.css';

/** `value` is 'YYYY-MM-DD..YYYY-MM-DD'. */
export interface AccrualPeriodOption {
  value: string;
  label: string;
}

export interface RunAccrualDialogProps {
  periods: readonly AccrualPeriodOption[];
}

export function RunAccrualDialog({ periods }: RunAccrualDialogProps): React.JSX.Element {
  return (
    <ActionDialog
      action={runAccrualAction}
      trigger={<Button>Run accrual</Button>}
      title="Run accrual"
      description="Adds the days each rule earns for the period. Running a period again adds only what is missing."
      submitLabel="Run"
      formId="run-accrual-form"
      size="small"
    >
      {(state) => (
        <div className={styles.fields}>
          <Field label="Period" error={state.fieldErrors?.period}>
            {(control) => (
              <Select
                {...control}
                name="period"
                defaultValue={state.fields?.period ?? periods[0]?.value ?? ''}
                options={periods.map((p) => ({ value: p.value, label: p.label }))}
              />
            )}
          </Field>
        </div>
      )}
    </ActionDialog>
  );
}
