'use client';

import type { GlConfigChangeDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

import { withdrawGlConfigChangeAction } from '../actions';
import { initialGlFormState } from '../_lib/state';

/** The Withdraw button of one pending chart change. The API decides whether the reader asked for it. */
export function WithdrawButton({ change }: { change: Pick<GlConfigChangeDto, 'id' | 'version'> }) {
  const [initial] = useState(() => initialGlFormState(crypto.randomUUID()));
  const [state, dispatch, pending] = useActionState(withdrawGlConfigChangeAction, initial);
  return (
    <form noValidate action={dispatch}>
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <input type="hidden" name="id" value={change.id} />
      <input type="hidden" name="expectedVersion" value={change.version} />
      {state.error ? (
        <Alert
          tone="error"
          role="alert"
          actions={state.reload ? <a href="/accounting/accounts">Reload this page</a> : null}
        >
          {state.error}
        </Alert>
      ) : null}
      <Button
        type="submit"
        variant="secondary"
        size="small"
        disabled={pending}
        aria-busy={pending || undefined}
      >
        Withdraw
      </Button>
    </form>
  );
}
