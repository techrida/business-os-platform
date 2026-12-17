'use client';

import { useActionState } from 'react';

import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { Field, Select } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';

import type { ActionState } from '../../sales-orders/_lib/state';
import { createRevaluationAction } from './actions';

export function RunForm({
  periods,
  idempotencyKey,
}: {
  periods: { id: string; name: string }[];
  idempotencyKey: string;
}) {
  const initial: ActionState = { key: idempotencyKey };
  const [state, action, pending] = useActionState(createRevaluationAction, initial);

  if (periods.length === 0) return <p>No month has ended yet.</p>;
  return (
    <Panel
      title="Prepare a revaluation"
      description="Choose the ended month to calculate its open foreign-currency balances."
    >
      <form noValidate action={action}>
        <input type="hidden" name="idempotencyKey" value={state.key} />
        {state.error ? (
          <Alert tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
        {state.done ? (
          <Alert tone="success" role="status">
            The revaluation was submitted for approval.
          </Alert>
        ) : null}
        <Field label="Period">
          {(control) => (
            <Select name="fiscalPeriodId" required defaultValue={periods[0]?.id ?? ''} {...control}>
              {periods.map((period) => (
                <option key={period.id} value={period.id}>
                  {period.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button type="submit" disabled={pending}>
          {pending ? 'Running…' : 'Run'}
        </Button>
      </form>
    </Panel>
  );
}
