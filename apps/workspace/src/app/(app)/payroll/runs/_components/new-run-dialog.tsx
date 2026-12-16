'use client';

import { useState } from 'react';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Select } from '@/components/ui/field';

import { createPayrollRunAction } from '../_lib/actions';
import { initialPayrollRunFormState } from '../_lib/state';

export interface NewRunDialogProps {
  periods: readonly { id: string; name: string }[];
  idempotencyKey: string;
}

export function NewRunDialog({ periods, idempotencyKey }: NewRunDialogProps) {
  const [fiscalPeriodId, setFiscalPeriodId] = useState(periods[0]?.id ?? '');
  const [kind, setKind] = useState<'regular' | 'off_cycle'>('regular');
  const [isTrial, setIsTrial] = useState(false);
  return (
    <TransactionFormDialog
      trigger="New run"
      primary
      title="New payroll run"
      description="Uses the payroll inputs People locked for the month."
      submit="Create"
      successMessage="Payroll run created"
      initial={initialPayrollRunFormState(idempotencyKey)}
      action={createPayrollRunAction}
      reloadHref="/payroll/runs"
    >
      {(state) => (
        <>
          <Field label="Month" error={state.errors?.fiscalPeriodId}>
            {(control) => (
              <Select
                {...control}
                name="fiscalPeriodId"
                value={fiscalPeriodId}
                onChange={(event) => setFiscalPeriodId(event.target.value)}
              >
                {periods.map((period) => (
                  <option key={period.id} value={period.id}>
                    {period.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Kind" error={state.errors?.kind}>
            {(control) => (
              <Select
                {...control}
                name="kind"
                value={kind}
                onChange={(event) =>
                  setKind(event.target.value === 'off_cycle' ? 'off_cycle' : 'regular')
                }
              >
                <option value="regular">Regular</option>
                <option value="off_cycle">Off-cycle</option>
              </Select>
            )}
          </Field>
          <Field label="Trial run (cannot be paid or published)">
            {(control) => (
              <Checkbox
                {...control}
                name="isTrial"
                value="on"
                checked={isTrial}
                onCheckedChange={setIsTrial}
              />
            )}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}
