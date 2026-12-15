'use client';

import { useActionState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';

import { createRunAction, type DepreciationActionState } from './actions';

export function RunForm({
  periods,
  idempotencyKey,
}: {
  periods: readonly { id: string; name: string }[];
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState<DepreciationActionState, FormData>(
    createRunAction,
    { key: idempotencyKey },
  );
  return (
    <form action={formAction} noValidate className="bos-inline-form">
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <Field label="Period" error={state.errors?.fiscalPeriodId}>
        {(control) => (
          <Select
            name="fiscalPeriodId"
            required
            disabled={pending || periods.length === 0}
            options={periods.map((period) => ({ value: period.id, label: period.name }))}
            {...control}
          />
        )}
      </Field>
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      <Button type="submit" disabled={pending || periods.length === 0}>
        {pending ? 'Starting' : 'Run'}
      </Button>
      <span className="sr-only" role="status">
        {pending ? 'Starting depreciation run' : ''}
      </span>
    </form>
  );
}
