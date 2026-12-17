'use client';

import { useActionState, useId } from 'react';

import { ActionDialog, PendingLine } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { startTrialAction } from './actions';
import type { ActionState } from './action-state';

export function StartTrialButton({ version, keySeed }: { version: number; keySeed: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(startTrialAction, {
    key: keySeed,
  });
  const formId = useId();
  return (
    <ActionDialog
      title="Start the trial"
      intro="Build a trial generation from the accounting documents. You can rebuild it while the books remain in trial."
      triggerLabel="Start trial"
      triggerVariant="primary"
      formId={formId}
      submitLabel="Start trial"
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
          <PendingLine pending={pending} words="Starting the trial" />
        )}
      </form>
    </ActionDialog>
  );
}
