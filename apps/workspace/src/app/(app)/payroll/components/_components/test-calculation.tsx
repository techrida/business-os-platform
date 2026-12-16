'use client';

import {
  PAYROLL_FORMULA_INPUTS,
  type PayrollComponentDto,
  type PayrollComponentKind,
} from '@bos/contracts';
import { useActionState } from 'react';

import { ActionDialog } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Disclosure } from '@/components/ui/disclosure';
import { Field, Input } from '@/components/ui/field';
import { Table, Td, Th } from '@/components/ui/table';
import { todayInKathmandu } from '@/components/settings/number-format';
import { money } from '@/lib/kernel-format';

import { idleState } from '../../_lib/state';
import { testCalculationAction } from '../actions';

const KIND_LABELS: Record<PayrollComponentKind, string> = {
  earning: 'Earning',
  deduction: 'Deduction',
  employer_contribution: 'Employer contribution',
  recovery: 'Recovery',
};

export function TestCalculation({ components }: { components: PayrollComponentDto[] }) {
  const [state, formAction, pending] = useActionState(testCalculationAction, idleState);
  const fields = state.status === 'error' ? state.fields : {};
  const amounts = components.filter(
    (component) =>
      component.status === 'active' && (component.calc === 'fixed' || component.calc === 'input'),
  );
  const result = state.status === 'calculated' ? state.result : undefined;
  return (
    <ActionDialog
      triggerLabel="Test calculation"
      title="Test calculation"
      intro="Nothing is saved. Enter sample figures for one employee to see what each component works out to."
      formId="payroll-test-calculation"
      submitLabel="Calculate"
      pending={pending}
      done={false}
      refreshOnDone
    >
      <form
        noValidate
        id="payroll-test-calculation"
        action={formAction}
        style={{ display: 'grid', gap: 16 }}
      >
        <Field label="Date" error={fields.asOf}>
          {(control) => (
            <DatePicker
              {...control}
              name="asOf"
              required
              defaultValue={todayInKathmandu()}
              validation="aria"
            />
          )}
        </Field>
        {amounts.map((component) => (
          <Field
            key={component.id}
            label={`${component.code} ${component.name}`}
            error={fields[`amount.${component.id}`]}
          >
            {(control) => (
              <Input
                {...control}
                name={`amount.${component.id}`}
                inputMode="decimal"
                autoComplete="off"
              />
            )}
          </Field>
        ))}
        <Disclosure title="Monthly inputs">
          <div style={{ display: 'grid', gap: 12 }}>
            {PAYROLL_FORMULA_INPUTS.map((name) => (
              <Field
                key={name}
                label={name.replaceAll('_', ' ')}
                optional
                error={fields[`input.${name}`]}
              >
                {(control) => (
                  <Input
                    {...control}
                    name={`input.${name}`}
                    inputMode="decimal"
                    autoComplete="off"
                  />
                )}
              </Field>
            ))}
          </div>
        </Disclosure>
        {state.status === 'error' && state.fields.formula ? (
          <Alert tone="error" role="alert">
            {state.fields.formula}
          </Alert>
        ) : null}
        {result ? (
          <>
            <Table caption="Test calculation result" minWidth={520}>
              <thead>
                <tr>
                  <Th>Component</Th>
                  <Th>Kind</Th>
                  <Th align="end">Amount</Th>
                  <Th>Values used</Th>
                </tr>
              </thead>
              <tbody>
                {result.lines.map((line) => (
                  <tr key={line.componentId}>
                    <Td>{line.code}</Td>
                    <Td>{KIND_LABELS[line.kind]}</Td>
                    <Td align="end">{money(line.amount, 'NPR')}</Td>
                    <Td>
                      {Object.entries(line.inputs)
                        .map(([name, value]) => `${name} = ${value}`)
                        .join(', ') || '—'}
                    </Td>
                  </tr>
                ))}
                {(
                  [
                    ['Gross pay', result.gross],
                    ['Deductions', result.deductions],
                    ['Net pay', result.net],
                  ] as [string, string][]
                ).map(([label, amount]) => (
                  <tr key={label}>
                    <Td colSpan={2}>{label}</Td>
                    <Td align="end">{money(amount, 'NPR')}</Td>
                    <Td />
                  </tr>
                ))}
              </tbody>
            </Table>
            {result.usesExample ? (
              <p>Uses example settings that the accountant has not signed off yet.</p>
            ) : null}
          </>
        ) : null}
      </form>
    </ActionDialog>
  );
}
