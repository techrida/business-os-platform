'use client';

import type { PayrollComponentDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { ActionDialog } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Textarea } from '@/components/ui/field';

import { nameValueLines } from '../../_lib/params';
import { idleState } from '../../_lib/state';
import { addVersionAction } from '../actions';

export function ComponentVersionDialog({ component }: { component: PayrollComponentDto }) {
  const [state, formAction, pending] = useActionState(addVersionAction, idleState);
  const [key] = useState(() => crypto.randomUUID());
  const fields = state.status === 'error' ? state.fields : {};
  const done = state.status === 'done';
  const open = component.versions[0];
  const from = open?.effectiveFrom ?? '—';
  const formId = `payroll-version-${component.id}`;
  const usesFormula = component.calc === 'formula' || component.calc === 'table';
  return (
    <ActionDialog
      triggerLabel="New version"
      title={`New version of ${component.code}`}
      intro={`The current version starts on ${from}. The new one must start later; the current one ends on the new start date.`}
      formId={formId}
      submitLabel="Save version"
      pending={pending}
      done={done}
      refreshOnDone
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
    </ActionDialog>
  );
}
