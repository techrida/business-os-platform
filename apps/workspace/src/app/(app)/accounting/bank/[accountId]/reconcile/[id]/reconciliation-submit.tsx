'use client';

import { useActionState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';

import { submitReconciliationAction } from '../../../reconciliations/actions';
import type { ReconciliationFormState } from '../../../reconciliations/_lib/state';

export function ReconciliationSubmit({
  reconciliationId,
  expectedVersion,
  difference,
  idempotencyKey,
  reloadHref,
}: {
  reconciliationId: string;
  expectedVersion: number;
  difference: string;
  idempotencyKey: string;
  reloadHref: string;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<ReconciliationFormState, FormData>(
    submitReconciliationAction,
    { key: idempotencyKey },
  );
  const handledKey = useRef<string | null>(null);

  useEffect(() => {
    if (state.done && handledKey.current !== state.key) {
      handledKey.current = state.key;
      toast.success('Reconciliation submitted for approval');
      router.refresh();
    }
  }, [router, state.done, state.key]);

  return (
    <form noValidate action={action}>
      <input type="hidden" name="id" value={reconciliationId} />
      <input type="hidden" name="expectedVersion" value={expectedVersion} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {state.error ? (
        <Alert
          tone="error"
          role="alert"
          actions={state.reload ? <a href={reloadHref}>Reload this page</a> : null}
        >
          {state.error}
        </Alert>
      ) : null}
      <Button
        type="submit"
        disabled={pending}
        disabledReason={
          difference !== '0.00' ? 'The difference must be 0.00 to submit.' : undefined
        }
      >
        Submit
      </Button>
    </form>
  );
}
