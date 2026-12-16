'use client';

import type { PayrollComponentDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { ActionDialog } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Radio, RadioGroup } from '@/components/ui/checkbox';
import { Field, Input } from '@/components/ui/field';

import { idleState } from '../../_lib/state';
import { updateComponentAction } from '../actions';

export function ComponentEditDialog({ component }: { component: PayrollComponentDto }) {
  const [state, formAction, pending] = useActionState(updateComponentAction, idleState);
  const [key] = useState(() => crypto.randomUUID());
  const fields = state.status === 'error' ? state.fields : {};
  const done = state.status === 'done';
  const formId = `payroll-component-edit-${component.id}`;
  return (
    <ActionDialog
      triggerLabel="Edit"
      title={`Edit ${component.code}`}
      intro="The code, kind and way of working out stay as they are. Retired components leave every new calculation."
      formId={formId}
      submitLabel="Save"
      pending={pending}
      done={done}
      refreshOnDone
    >
      {done ? (
        <p role="status">{state.message}</p>
      ) : (
        <form noValidate id={formId} action={formAction} style={{ display: 'grid', gap: 16 }}>
          <input type="hidden" name="componentId" value={component.id} />
          <input type="hidden" name="expectedVersion" value={component.version} />
          <input type="hidden" name="idempotencyKey" value={key} />
          {state.status === 'error' ? (
            <Alert tone="error" role="alert">
              {state.message}
            </Alert>
          ) : null}
          <Field label="Name" error={fields.name}>
            {(control) => (
              <Input
                {...control}
                name="name"
                required
                maxLength={120}
                defaultValue={component.name}
              />
            )}
          </Field>
          <Field label="Tags" error={fields.tags}>
            {(control) => (
              <Input {...control} name="tags" defaultValue={component.tags.join(', ')} />
            )}
          </Field>
          <Field label="Order" error={fields.sort}>
            {(control) => (
              <Input
                {...control}
                name="sort"
                type="number"
                min={0}
                step={1}
                defaultValue={String(component.sort)}
                inputMode="numeric"
              />
            )}
          </Field>
          <Field label="Status" error={fields.status}>
            {(control) => (
              <RadioGroup
                {...control}
                name="status"
                defaultValue={component.status}
                aria-label="Status"
              >
                <label>
                  <Radio value="active" /> Active
                </label>
                <label>
                  <Radio value="retired" /> Retired
                </label>
              </RadioGroup>
            )}
          </Field>
        </form>
      )}
    </ActionDialog>
  );
}
