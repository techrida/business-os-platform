'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { withdrawGlConfigChangeAction } from '../actions';
import { initialGlFormState } from '../_lib/state';

export function WithdrawButton({
  id,
  version,
  keySeed,
}: {
  id: string;
  version: number;
  keySeed: string;
}) {
  const [state, action, pending] = useActionState(
    withdrawGlConfigChangeAction,
    initialGlFormState(keySeed),
  );
  return (
    <form noValidate action={action}>
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="expectedVersion" value={version} />
      {state.error && <Alert tone="error" role="alert" title={state.error} />}
      <Button type="submit" variant="secondary" size="small" disabled={pending}>
        Withdraw
      </Button>
    </form>
  );
}
