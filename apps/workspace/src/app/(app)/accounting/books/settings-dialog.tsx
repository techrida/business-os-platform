'use client';

import { useActionState, useId } from 'react';

import { ActionDialog, PendingLine } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input } from '@/components/ui/field';
import type { GlBooksDto } from '@bos/contracts';

import { updateBooksAction } from './actions';
import type { ActionState } from './action-state';

export function BooksSettingsDialog({ books, keySeed }: { books: GlBooksDto; keySeed: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(updateBooksAction, {
    key: keySeed,
  });
  const formId = useId();
  return (
    <ActionDialog
      title="Books settings"
      intro="Set the start date and rounding tolerance used by the books."
      triggerLabel="Settings"
      formId={formId}
      submitLabel="Save"
      pending={pending}
      done={Boolean(state.done)}
      refreshOnDone
    >
      <form id={formId} action={action} noValidate style={{ display: 'grid', gap: 16 }}>
        <input type="hidden" name="expectedVersion" value={books.version} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <Field
          label="Books start date"
          hint={books.state === 'live' ? 'Fixed once the books are open.' : undefined}
        >
          {(control) => (
            <DatePicker
              {...control}
              name="booksStartDate"
              defaultValue={books.booksStartDate ?? undefined}
              disabled={books.state === 'live'}
            />
          )}
        </Field>
        <Field label="Rounding tolerance (NPR)">
          {(control) => (
            <Input
              {...control}
              name="roundingToleranceNpr"
              defaultValue={books.roundingToleranceNpr}
              inputMode="decimal"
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
          <PendingLine pending={pending} words="Saving books settings" />
        )}
      </form>
    </ActionDialog>
  );
}
