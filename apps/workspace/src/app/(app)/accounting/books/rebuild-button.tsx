'use client';

import { useActionState, useId } from 'react';

import { ActionDialog, PendingLine } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { startRebuildAction } from './actions';
import type { ActionState } from './action-state';

export function RebuildButton({
  version,
  running,
  keySeed,
}: {
  version: number;
  running: boolean;
  keySeed: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(startRebuildAction, {
    key: keySeed,
  });
  const formId = useId();
  if (running) return <Button disabledReason="A rebuild is running">Rebuild</Button>;
  return (
    <ActionDialog
      title="Rebuild the books"
      intro="Rebuilds a new trial generation from the source documents. The last finished generation stays available while this runs."
      triggerLabel="Rebuild"
      triggerVariant="secondary"
      formId={formId}
      submitLabel="Rebuild"
      pending={pending}
      done={Boolean(state.done)}
      refreshOnDone
    >
      <form id={formId} action={action} noValidate>
        <input type="hidden" name="expectedVersion" value={version} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        {state.error ? (
          <Alert
            tone="error"
            role="alert"
            actions={state.reload ? <a href="/accounting/books">Reload this page</a> : null}
          >
            {state.error}
          </Alert>
        ) : null}
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <PendingLine pending={pending} words="Rebuilding the books" />
        )}
      </form>
    </ActionDialog>
  );
}
