'use client';

import { useActionState, useId } from 'react';

import { ActionDialog, PendingLine } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import type { PostingExceptionDto } from '@bos/contracts';

import { retryExceptionAction } from './actions';
import type { ActionState } from '../books/action-state';

export function RetryButton({
  exception,
  keySeed,
}: {
  exception: PostingExceptionDto;
  keySeed: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(retryExceptionAction, {
    key: keySeed,
  });
  const formId = useId();
  return (
    <ActionDialog
      title="Retry posting"
      intro="Try to post this document again using the current rules and accounts."
      triggerLabel="Retry"
      formId={formId}
      submitLabel="Retry"
      pending={pending}
      done={Boolean(state.done)}
      refreshOnDone
    >
      <form id={formId} action={action} noValidate>
        <input type="hidden" name="id" value={exception.id} />
        <input type="hidden" name="expectedVersion" value={exception.attempts} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        {state.error ? (
          <Alert
            tone="error"
            role="alert"
            actions={state.reload ? <a href="/accounting/exceptions">Reload this page</a> : null}
          >
            {state.error}
          </Alert>
        ) : null}
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <PendingLine pending={pending} words="Retrying the document" />
        )}
      </form>
    </ActionDialog>
  );
}
