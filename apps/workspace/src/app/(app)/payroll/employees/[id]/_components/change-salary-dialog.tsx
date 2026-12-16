'use client';

import type { EmployeeSalaryDto, SalaryStructureDto } from '@bos/contracts';
import { useState } from 'react';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { todayInKathmandu } from '@/components/settings/number-format';

import { changeSalaryAction } from '../../../_lib/salary-actions';
import { initialSalaryFormState } from '../../../_lib/salary-state';

export interface ChangeSalaryDialogProps {
  employeeId: string;
  structures: readonly SalaryStructureDto[];
  components: readonly { id: string; code: string; name: string }[];
  current: EmployeeSalaryDto | null;
  idempotencyKey: string;
}

export function ChangeSalaryDialog({
  employeeId,
  structures,
  components,
  current,
  idempotencyKey,
}: ChangeSalaryDialogProps) {
  const activeStructures = structures.filter((structure) => structure.status === 'active');
  const initialStructureId =
    current !== null && activeStructures.some((structure) => structure.id === current.structureId)
      ? current.structureId
      : (activeStructures[0]?.id ?? '');

  const amountsFor = (structureId: string): Record<string, string> => {
    const structure = activeStructures.find((item) => item.id === structureId);
    const amounts: Record<string, string> = {};
    for (const component of structure?.components ?? []) {
      const existing = current?.amounts.find(
        (line) => line.componentId === component.componentId,
      )?.amount;
      amounts[component.componentId] = existing ?? component.defaultAmount ?? '';
    }
    return amounts;
  };

  const [structureId, setStructureId] = useState(initialStructureId);
  const [amounts, setAmounts] = useState<Record<string, string>>(() =>
    amountsFor(initialStructureId),
  );
  const [effectiveFrom, setEffectiveFrom] = useState(todayInKathmandu());
  const chosen = activeStructures.find((structure) => structure.id === structureId);
  const labelOf = (componentId: string): string => {
    const component = components.find((item) => item.id === componentId);
    if (component === undefined) return componentId;
    const label = `${component.code} ${component.name}`.trim();
    return label === '' ? componentId : label;
  };
  return (
    <TransactionFormDialog
      trigger="Change salary"
      primary
      title="Change salary"
      description="A salary change waits for Finance, then the Founder."
      submit="Send for approval"
      successMessage="Salary change sent for approval"
      initial={initialSalaryFormState(idempotencyKey)}
      action={changeSalaryAction}
      reloadHref={`/payroll/employees/${employeeId}`}
    >
      {(state) => (
        <>
          <input type="hidden" name="employeeId" value={employeeId} />
          <Field
            label="From"
            hint="The first day the new salary applies."
            error={state.errors?.effectiveFrom}
          >
            {(control) => (
              <DatePicker
                {...control}
                name="effectiveFrom"
                value={effectiveFrom}
                onChange={setEffectiveFrom}
                validation="aria"
              />
            )}
          </Field>
          <Field label="Salary structure" error={state.errors?.structureId}>
            {(control) => (
              <Select
                {...control}
                name="structureId"
                value={structureId}
                onChange={(event) => {
                  const next = event.target.value;
                  setStructureId(next);
                  setAmounts(amountsFor(next));
                }}
              >
                {activeStructures.map((structure) => (
                  <option key={structure.id} value={structure.id}>
                    {structure.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {(chosen?.components ?? []).map((component, index) => (
            <div key={component.componentId}>
              <input
                type="hidden"
                name={`amount:${index}:componentId`}
                value={component.componentId}
              />
              <Field
                label={labelOf(component.componentId)}
                error={state.errors?.[`amount:${index}:amount`]}
              >
                {(control) => (
                  <Input
                    {...control}
                    name={`amount:${index}:amount`}
                    inputMode="decimal"
                    value={amounts[component.componentId] ?? ''}
                    onChange={(event) =>
                      setAmounts((previous) => ({
                        ...previous,
                        [component.componentId]: event.target.value,
                      }))
                    }
                  />
                )}
              </Field>
            </div>
          ))}
          {state.errors?.amounts ? (
            <Alert tone="error" role="alert">
              {state.errors.amounts}
            </Alert>
          ) : null}
          <Field
            label="Reason"
            hint="Say why. Do not write amounts here."
            error={state.errors?.reason}
          >
            {(control) => (
              <Textarea {...control} name="reason" rows={3} maxLength={500} />
            )}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}
