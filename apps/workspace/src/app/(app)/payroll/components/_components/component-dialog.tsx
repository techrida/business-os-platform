'use client';

import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { todayInKathmandu } from '@/components/settings/number-format';

import { ResettableDialog } from '../../_components/resettable-dialog';
import { idleState } from '../../_lib/state';
import { createComponentAction } from '../actions';

function ComponentDialogForm({ onDoneClose }: { onDoneClose: () => void }) {
  const [state, formAction, pending] = useActionState(createComponentAction, idleState);
  const [key] = useState(() => crypto.randomUUID());
  const fields = state.status === 'error' ? state.fields : {};
  const done = state.status === 'done';
  const today = todayInKathmandu();
  return (
    <ResettableDialog
      triggerLabel="New component"
      title="New payroll component"
      intro="The code is the name formulas use, for example BASIC. It cannot change later."
      formId="payroll-component-new"
      submitLabel="Add component"
      pending={pending}
      done={done}
      onDoneClose={onDoneClose}
    >
      {done ? (
        <p role="status">{state.message}</p>
      ) : (
        <form
          noValidate
          id="payroll-component-new"
          action={formAction}
          style={{ display: 'grid', gap: 16 }}
        >
          <input type="hidden" name="idempotencyKey" value={key} />
          {state.status === 'error' ? (
            <Alert tone="error" role="alert">
              {state.message}
            </Alert>
          ) : null}
          <Field label="Code" hint="Capital letters, digits and _" error={fields.code}>
            {(control) => (
              <Input {...control} name="code" required maxLength={30} autoCapitalize="characters" />
            )}
          </Field>
          <Field label="Name" error={fields.name}>
            {(control) => <Input {...control} name="name" required maxLength={120} />}
          </Field>
          <Field label="Kind" error={fields.kind}>
            {(control) => (
              <Select {...control} name="kind" defaultValue="earning">
                <option value="earning">Earning</option>
                <option value="deduction">Deduction</option>
                <option value="employer_contribution">Employer contribution</option>
                <option value="recovery">Recovery</option>
              </Select>
            )}
          </Field>
          <Field label="Worked out by" error={fields.calc}>
            {(control) => (
              <Select {...control} name="calc" defaultValue="fixed">
                <option value="fixed">Fixed amount</option>
                <option value="formula">Formula</option>
                <option value="input">Monthly input</option>
                <option value="table">Band table</option>
              </Select>
            )}
          </Field>
          <Field label="Tags" hint="Separate with commas, for example taxable" error={fields.tags}>
            {(control) => <Input {...control} name="tags" />}
          </Field>
          <Field label="Order" error={fields.sort}>
            {(control) => (
              <Input
                {...control}
                name="sort"
                type="number"
                min={0}
                step={1}
                defaultValue="0"
                inputMode="numeric"
              />
            )}
          </Field>
          <Field label="Starts on" error={fields.effectiveFrom}>
            {(control) => (
              <DatePicker
                {...control}
                name="effectiveFrom"
                required
                defaultValue={today}
                validation="aria"
              />
            )}
          </Field>
          <Field
            label="Formula"
            hint="Leave empty for a fixed amount or a monthly input. Example: round(BASIC * percent / 100, 2)"
            error={fields.formula}
          >
            {(control) => <Textarea {...control} name="formula" rows={3} maxLength={2000} />}
          </Field>
          <Field label="Parameters" hint="One per line: name = value" error={fields.params}>
            {(control) => <Textarea {...control} name="params" rows={3} />}
          </Field>
        </form>
      )}
    </ResettableDialog>
  );
}

export function ComponentDialog() {
  const [cycle, setCycle] = useState(0);
  return <ComponentDialogForm key={cycle} onDoneClose={() => setCycle((c) => c + 1)} />;
}
