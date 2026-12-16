'use client';

import { useActionState } from 'react';

import type { FxRevaluationRunStatus } from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

import type { ActionState } from '../../../sales-orders/_lib/state';
import { submitRevaluationAction } from '../actions';

export function RunActions({
  run,
  canRun,
  idempotencyKey,
}: {
  run: { id: string; status: FxRevaluationRunStatus; version: number };
  canRun: boolean;
  idempotencyKey: string;
}) {
  const initial: ActionState = { key: idempotencyKey };
  const [state, action, pending] = useActionState(submitRevaluationAction, initial);
  if (!canRun || run.status !== 'draft') return null;
  return (
    <div>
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
      <form noValidate action={action}>
        <input type="hidden" name="id" value={run.id} />
        <input type="hidden" name="expectedVersion" value={run.version} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <Button type="submit" disabled={pending}>
          {pending ? 'Submitting…' : 'Submit'}
        </Button>
      </form>
    </div>
  );
}
