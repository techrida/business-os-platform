'use client';

import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

import { createRuleSetAction } from './actions';
import { initialRulesFormState } from './_lib/state';

export interface CreateDraftButtonProps {
  from: 'template' | 'active';
  label: string;
}

export function CreateDraftButton({ from, label }: CreateDraftButtonProps) {
  const [initialKey] = useState(() => crypto.randomUUID());
  const [state, formAction, pending] = useActionState(
    createRuleSetAction,
    initialRulesFormState(initialKey),
  );
  return (
    <form noValidate action={formAction}>
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <input type="hidden" name="from" value={from} />
      <Button type="submit" disabled={pending}>
        {label}
      </Button>
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
    </form>
  );
}
