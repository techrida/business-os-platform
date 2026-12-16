'use client';

import type { PayrollRunDetailDto } from '@bos/contracts';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Textarea } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';

import { publishPayslipsAction, unpublishPayslipsAction } from '../../_lib/payslip-actions';
import { initialPayrollRunFormState } from '../../_lib/state';

export function PublishPanel(props: {
  run: PayrollRunDetailDto;
  canPublish: boolean;
  publishKey: string;
  unpublishKey: string;
}): React.JSX.Element {
  const { run, canPublish, publishKey, unpublishKey } = props;
  const reloadHref = `/payroll/runs/${run.id}`;
  return (
    <Panel
      title="Payslips to employees"
      description={`${run.publishedCount} of ${run.payslipCount} published`}
    >
      {run.isTrial ? (
        <p>Trial run. Its payslips cannot be published.</p>
      ) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canPublish && run.publishedCount < run.payslipCount ? (
            <TransactionFormDialog
              trigger="Publish payslips"
              primary
              title="Publish payslips"
              description="Each employee sees their own payslip under My record > Payslips and gets a notice. No amount is sent in the notice."
              submit="Publish"
              successMessage="Payslips published"
              initial={initialPayrollRunFormState(publishKey)}
              action={publishPayslipsAction}
              reloadHref={reloadHref}
            >
              {() => (
                <>
                  <input type="hidden" name="id" value={run.id} />
                  <input type="hidden" name="expectedVersion" value={run.version} />
                  <input type="hidden" name="idempotency-key" value={publishKey} />
                  <label>
                    <Checkbox name="notify" value="on" defaultChecked /> Also send an email
                  </label>
                </>
              )}
            </TransactionFormDialog>
          ) : null}
          {canPublish && run.publishedCount > 0 ? (
            <TransactionFormDialog
              trigger="Unpublish"
              destructive
              title="Unpublish payslips"
              description="Employees stop seeing these payslips at once."
              submit="Unpublish"
              successMessage="Payslips unpublished"
              initial={initialPayrollRunFormState(unpublishKey)}
              action={unpublishPayslipsAction}
              reloadHref={reloadHref}
            >
              {(state) => (
                <>
                  <input type="hidden" name="id" value={run.id} />
                  <input type="hidden" name="expectedVersion" value={run.version} />
                  <input type="hidden" name="idempotency-key" value={unpublishKey} />
                  <Field label="Reason" error={state.errors?.reason}>
                    {(control) => (
                      <Textarea {...control} name="reason" rows={3} maxLength={500} />
                    )}
                  </Field>
                </>
              )}
            </TransactionFormDialog>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
