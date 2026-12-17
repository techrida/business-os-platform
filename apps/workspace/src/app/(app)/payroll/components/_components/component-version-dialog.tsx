'use client';

import type { PayrollComponentDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Textarea } from '@/components/ui/field';

import { ResettableDialog } from '../../_components/resettable-dialog';
import { nameValueLines } from '../../_lib/params';
import { idleState } from '../../_lib/state';
import { addVersionAction } from '../actions';

function ComponentVersionDialogForm({
  component,
  onDoneClose,
}: {
  component: PayrollComponentDto;
  onDoneClose: () => void;
}) {
  const [state, formAction, pending] = useActionState(addVersionAction, idleState);
  const [key] = useState(() => crypto.randomUUID());
  const fields = state.status === 'error' ? state.fields : {};
  const done = state.status === 'done';
  const open = component.versions[0];
  const from = open?.effectiveFrom ?? '—';
  const formId = `payroll-version-${component.id}`;
  const usesFormula = component.calc === 'formula' || component.calc === 'table';
  return (
    <ResettableDialog
      triggerLabel="New version"
      title={`New version of ${component.code}`}
      intro={`The current version starts on ${from}. The new one must start later; the current one ends on the new start date.`}
      formId={formId}
      submitLabel="Save version"
      pending={pending}
      done={done}
      onDoneClose={onDoneClose}
    >
      {done ? (
        <p role="status">{state.message}</p>
      ) : (
        <form noValidate id={formId} action={formAction} style={{ display: 'grid', gap: 16 }}>
          <input type="hidden" name="componentId" value={component.id} />
          <input type="hidden" name="idempotencyKey" value={key} />
          {state.status === 'error' ? (
            <Alert tone="error" role="alert">
              {state.message}
            </Alert>
          ) : null}
          <Field label="Starts on" error={fields.effectiveFrom}>
            {(control) => (
              <DatePicker {...control} name="effectiveFrom" required validation="aria" />
            )}
          </Field>
          {usesFormula ? (
            <>
              <Field label="Formula" error={fields.formula}>
                {(control) => (
                  <Textarea
                    {...control}
                    name="formula"
                    rows={3}
                    maxLength={2000}
                    defaultValue={open?.formula ?? ''}
                  />
                )}
              </Field>
              <Field label="Parameters" error={fields.params}>
                {(control) => (
                  <Textarea
                    {...control}
                    name="params"
                    rows={3}
                    defaultValue={nameValueLines(open?.params ?? {})}
                  />
                )}
              </Field>
            </>
          ) : null}
        </form>
      )}
    </ResettableDialog>
  );
}

export function ComponentVersionDialog({ component }: { component: PayrollComponentDto }) {
  const [cycle, setCycle] = useState(0);
  return (
    <ComponentVersionDialogForm
      key={cycle}
      component={component}
      onDoneClose={() => setCycle((c) => c + 1)}
    />
  );
}
