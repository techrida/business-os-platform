'use client';

import type { PayrollRunDetailDto } from '@bos/contracts';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Alert } from '@/components/ui/alert';
import { Field, Textarea } from '@/components/ui/field';

import {
  calculatePayrollRunAction,
  cancelPayrollRunAction,
  submitPayrollRunAction,
  supersedePayrollRunAction,
} from '../../_lib/actions';
import { initialPayrollRunFormState } from '../../_lib/state';

export function RunActions({ run }: { run: PayrollRunDetailDto }) {
  const reloadHref = `/payroll/runs/${run.id}`;
  const key = (suffix: string) => `${run.version}-${suffix}`;
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {(run.status === 'draft' || run.status === 'calculated') && !run.calculating ? (
        <TransactionFormDialog
          trigger="Calculate"
          primary
          title={`Calculate ${run.periodName}`}
          description="Works out every payslip from the locked inputs, the salaries in force and the payroll settings. It runs in the background."
          submit="Calculate"
          successMessage="Calculation started"
          initial={initialPayrollRunFormState(key('calculate'))}
          action={calculatePayrollRunAction}
          reloadHref={reloadHref}
        >
          {() => (
            <>
              <input type="hidden" name="id" value={run.id} />
              <input type="hidden" name="expectedVersion" value={run.version} />
            </>
          )}
        </TransactionFormDialog>
      ) : null}
      {run.status === 'calculated' ? (
        <TransactionFormDialog
          trigger="Submit"
          primary
          title="Submit for approval"
          description="Finance and then the Founder approve the run. You cannot approve a run you prepared."
          submit="Submit"
          successMessage="Sent for approval"
          initial={initialPayrollRunFormState(key('submit'))}
          action={submitPayrollRunAction}
          reloadHref={reloadHref}
          blocked={run.blockers > 0}
        >
          {() => (
            <>
              <input type="hidden" name="id" value={run.id} />
              <input type="hidden" name="expectedVersion" value={run.version} />
              {run.blockers > 0 ? <Alert tone="warning">Fix the problems first.</Alert> : null}
            </>
          )}
        </TransactionFormDialog>
      ) : null}
      {(run.status === 'draft' || run.status === 'calculated') && (
        <TransactionFormDialog
          trigger="Cancel run"
          destructive
          title="Cancel this payroll run"
          description="A cancelled run stays in the history and frees the month for a new run."
          submit="Cancel run"
          successMessage="Run cancelled"
          initial={initialPayrollRunFormState(key('cancel'))}
          action={cancelPayrollRunAction}
          reloadHref={reloadHref}
        >
          {(state) => (
            <>
              <input type="hidden" name="id" value={run.id} />
              <input type="hidden" name="expectedVersion" value={run.version} />
              <Field label="Reason" error={state.errors?.reason}>
                {(control) => <Textarea {...control} name="reason" rows={3} maxLength={500} />}
              </Field>
            </>
          )}
        </TransactionFormDialog>
      )}
      {run.status === 'locked' && run.paidCount === 0 ? (
        <TransactionFormDialog
          trigger="Replace"
          destructive
          title="Replace this locked run"
          description={`After approval the run's posting is reversed and version ${run.runVersion + 1} starts as a draft.`}
          submit="Replace"
          successMessage="Replacement sent for approval"
          initial={initialPayrollRunFormState(key('replace'))}
          action={supersedePayrollRunAction}
          reloadHref={reloadHref}
        >
          {(state) => (
            <>
              <input type="hidden" name="id" value={run.id} />
              <input type="hidden" name="expectedVersion" value={run.version} />
              <Field label="Reason" error={state.errors?.reason}>
                {(control) => <Textarea {...control} name="reason" rows={3} maxLength={500} />}
              </Field>
            </>
          )}
        </TransactionFormDialog>
      ) : null}
    </div>
  );
}
