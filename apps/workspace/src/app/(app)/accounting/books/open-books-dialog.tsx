'use client';

import { useActionState, useId, useState } from 'react';

import { ActionDialog, PendingLine } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Field, Input } from '@/components/ui/field';
import { OPEN_BOOKS_CONFIRM_TEXT } from '@bos/contracts';

import { openBooksAction } from './actions';
import type { ActionState } from './action-state';

export function OpenBooksDialog({ version, keySeed }: { version: number; keySeed: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(openBooksAction, {
    key: keySeed,
  });
  const [confirm, setConfirm] = useState('');
  const formId = useId();
  return (
    <ActionDialog
      title="Open the books"
      intro="After this, a correction is a reversal. Type OPEN THE BOOKS to continue."
      triggerLabel="Open the books"
      triggerVariant="primary"
      formId={formId}
      submitLabel="Open the books"
      pending={pending}
      blocked={confirm !== OPEN_BOOKS_CONFIRM_TEXT}
      done={Boolean(state.done)}
      refreshOnDone
    >
      <form id={formId} action={action} noValidate style={{ display: 'grid', gap: 16 }}>
        <input type="hidden" name="expectedVersion" value={version} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <Field label="Confirm">
          {(control) => (
            <Input
              {...control}
              name="confirmText"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              autoComplete="off"
            />
          )}
        </Field>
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
          <PendingLine pending={pending} words="Opening the books" />
        )}
      </form>
    </ActionDialog>
  );
}
