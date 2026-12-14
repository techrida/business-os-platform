'use client';

import { useActionState, useId } from 'react';

import { ActionDialog, PendingLine } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Field, Textarea } from '@/components/ui/field';
import type { PostingExceptionDto } from '@bos/contracts';

import { ignoreExceptionAction } from './actions';
import type { ActionState } from '../books/action-state';

export function IgnoreDialog({
  exception,
  keySeed,
}: {
  exception: PostingExceptionDto;
  keySeed: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(ignoreExceptionAction, {
    key: keySeed,
  });
  const formId = useId();
  return (
    <ActionDialog
      title="Ignore this exception"
      intro="Give the reason this document will remain outside the books."
      triggerLabel="Ignore"
      formId={formId}
      submitLabel="Ignore"
      pending={pending}
      done={Boolean(state.done)}
      refreshOnDone
    >
      <form id={formId} action={action} noValidate style={{ display: 'grid', gap: 16 }}>
        <input type="hidden" name="id" value={exception.id} />
        <input type="hidden" name="expectedVersion" value={exception.attempts} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <Field label="Reason">
          {(control) => <Textarea {...control} name="reason" required maxLength={500} rows={3} />}
        </Field>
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
          <PendingLine pending={pending} words="Ignoring the exception" />
        )}
      </form>
    </ActionDialog>
  );
}
