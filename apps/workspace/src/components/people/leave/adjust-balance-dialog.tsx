'use client';

import { kathmanduDateString } from '@bos/locale';

import { adjustBalanceAction } from '@/app/(app)/leave/admin/actions';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { Field, Select, Textarea } from '@/components/ui/field';
import { DecimalInput } from '@/components/ui/number-input';

import { ActionDialog } from './action-dialog';
import styles from './leave.module.css';

export interface AdjustBalanceDialogProps {
  /** One item when opened from an employee page. */
  employees: readonly EmployeeOption[];
  types: readonly { id: string; name: string }[];
  years: readonly { id: string; label: string; startDate: string; endDate: string }[];
  defaultYearId: string;
}

const KINDS = [
  { value: 'opening', label: 'Opening balance' },
  { value: 'adjustment', label: 'Adjustment' },
  { value: 'comp_credit', label: 'Compensatory credit' },
] as const;
// DecimalInput takes no minus sign, so the direction carries it (the action makes Remove negative).
const DIRECTIONS = [
  { value: 'add', label: 'Add' },
  { value: 'remove', label: 'Remove' },
] as const;

export function AdjustBalanceDialog({
  employees,
  types,
  years,
  defaultYearId,
}: AdjustBalanceDialogProps): React.JSX.Element {
  const only = employees.length === 1 ? employees[0] : undefined;
  return (
    <ActionDialog
      action={adjustBalanceAction}
      trigger={<Button>Adjust balance</Button>}
      title="Adjust balance"
      submitLabel="Save"
      formId="adjust-balance-form"
      idempotent
    >
      {(state) => {
        const kept = state.status === 'error' ? (state.fields ?? {}) : {};
        const errors = state.fieldErrors ?? {};
        return (
          <div className={styles.fields}>
            {only ? (
              <>
                <input type="hidden" name="employeeId" value={only.id} />
                <p>{`Employee: ${only.name}`}</p>
              </>
            ) : (
              <Field label="Employee" error={errors.employeeId}>
                {(control) => (
                  <EmployeePicker
                    name="employeeId"
                    labelledBy={control['aria-labelledby']}
                    describedBy={control['aria-describedby']}
                    invalid={control['aria-invalid'] === true}
                    employees={employees}
                    defaultValue={kept.employeeId ?? ''}
                  />
                )}
              </Field>
            )}
            <Field label="Leave type" error={errors.leaveTypeId}>
              {(control) => (
                <Select
                  {...control}
                  name="leaveTypeId"
                  defaultValue={kept.leaveTypeId ?? types[0]?.id ?? ''}
                  options={types.map((t) => ({ value: t.id, label: t.name }))}
                />
              )}
            </Field>
            <Field label="Leave year" error={errors.leaveYearId}>
              {(control) => (
                <Select
                  {...control}
                  name="leaveYearId"
                  defaultValue={kept.leaveYearId ?? defaultYearId}
                  options={years.map((y) => ({ value: y.id, label: y.label }))}
                />
              )}
            </Field>
            <Field label="Kind" error={errors.entryKind}>
              {(control) => (
                <Select
                  {...control}
                  name="entryKind"
                  defaultValue={kept.entryKind ?? 'adjustment'}
                  options={KINDS}
                />
              )}
            </Field>
            <Field label="Direction">
              {(control) => (
                <Select
                  {...control}
                  name="direction"
                  defaultValue={kept.direction ?? 'add'}
                  options={DIRECTIONS}
                />
              )}
            </Field>
            <Field label="Days" error={errors.days}>
              {(control) => (
                <DecimalInput
                  {...control}
                  name="days"
                  intDigits={4}
                  scale={2}
                  defaultValue={kept.days ?? ''}
                />
              )}
            </Field>
            <Field label="Date" error={errors.effectiveDate}>
              {(control) => (
                <DatePicker
                  {...control}
                  name="effectiveDate"
                  validation="aria"
                  defaultValue={kept.effectiveDate ?? kathmanduDateString(new Date())}
                />
              )}
            </Field>
            <Field label="Reason" error={errors.note}>
              {(control) => (
                <Textarea {...control} name="note" rows={3} defaultValue={kept.note ?? ''} />
              )}
            </Field>
          </div>
        );
      }}
    </ActionDialog>
  );
}
