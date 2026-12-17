'use client';

import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';

import { reverseRunAction, submitRunAction, type DepreciationActionState } from '../actions';

export function RunActions({
  run,
  canRun,
  idempotencyKey,
}: {
  run: {
    id: string;
    status: 'draft' | 'pending_approval' | 'posted' | 'reversed';
    version: number;
  };
  canRun: boolean;
  idempotencyKey: string;
}) {
  const [submitState, submitAction, submitting] = useActionState<DepreciationActionState, FormData>(
    submitRunAction,
    { key: idempotencyKey },
  );
  const [reverseState, reverseAction, reversing] = useActionState<
    DepreciationActionState,
    FormData
  >(reverseRunAction, { key: idempotencyKey });
  const [open, setOpen] = useState(false);

  return (
    <div className="bos-action-stack">
      {canRun && run.status === 'draft' ? (
        <form action={submitAction} noValidate>
          <input type="hidden" name="id" value={run.id} />
          <input type="hidden" name="expectedVersion" value={run.version} />
          <input type="hidden" name="idempotencyKey" value={submitState.key} />
          {submitState.error ? (
            <Alert tone="error" role="alert">
              {submitState.error}
            </Alert>
          ) : null}
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Submitting' : 'Submit'}
          </Button>
          <span className="sr-only" role="status">
            {submitting ? 'Submitting run for approval' : ''}
          </span>
        </form>
      ) : null}
      {canRun && run.status === 'posted' ? (
        <Dialog
          trigger={<Button variant="secondary">Reverse</Button>}
          open={open}
          onOpenChange={setOpen}
          title="Reverse depreciation run"
          description="The reversal is recorded in the books and this run cannot be changed again."
          size="small"
          locked={reversing}
          closeOnOutsideClick={false}
          footer={
            reverseState.done ? (
              <DialogClose asChild>
                <Button>Done</Button>
              </DialogClose>
            ) : (
              <>
                <DialogClose asChild>
                  <Button variant="secondary" disabled={reversing}>
                    Cancel
                  </Button>
                </DialogClose>
                <Button type="submit" form="reverse-run-form" disabled={reversing}>
                  {reversing ? 'Reversing' : 'Reverse run'}
                </Button>
              </>
            )
          }
        >
          <form id="reverse-run-form" action={reverseAction} noValidate>
            <input type="hidden" name="id" value={run.id} />
            <input type="hidden" name="expectedVersion" value={run.version} />
            <input type="hidden" name="idempotencyKey" value={reverseState.key} />
            {reverseState.error ? (
              <Alert tone="error" role="alert">
                {reverseState.error}
              </Alert>
            ) : null}
            {reverseState.done ? (
              <Alert tone="success" role="status">
                Run reversed.
              </Alert>
            ) : null}
            {!reverseState.done ? (
              <Field label="Reason" error={reverseState.errors?.reason}>
                {(control) => (
                  <Textarea name="reason" required rows={3} maxLength={500} {...control} />
                )}
              </Field>
            ) : null}
            <span className="sr-only" role="status">
              {reversing ? 'Reversing run' : ''}
            </span>
          </form>
        </Dialog>
      ) : null}
    </div>
  );
}
