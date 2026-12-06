'use client';

import { useActionState, useEffect, useId, useRef, useState } from 'react';

import { useFocusOnProblem, useRefreshAfterAction } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { resolveHoldAction, type HoldActionState } from './hold-actions';
import styles from './hold-card.module.css';

export interface ResolveHoldDialogProps {
  invoiceId: string;
  holdId: string;
  expectedVersion: number;
  /** A UUID the server generated for this render. */
  idempotencyKey: string;
  reloadHref: string;
}

/**
 * Resolve the invoice's open hold with a note saying how it ended. Keyed on the render's idempotency key, so the
 * refresh after a success starts a fresh form instead of keeping "done".
 */
export function ResolveHoldDialog(props: ResolveHoldDialogProps) {
  return <ResolveHoldForm key={props.idempotencyKey} {...props} />;
}

function ResolveHoldForm({
  invoiceId,
  holdId,
  expectedVersion,
  idempotencyKey,
  reloadHref,
}: ResolveHoldDialogProps) {
  const [state, formAction, pending] = useActionState<HoldActionState, FormData>(
    resolveHoldAction,
    { key: idempotencyKey },
  );
  // Controlled: React 19 resets uncontrolled fields after every action, which would wipe them on a refusal.
  const [resolution, setResolution] = useState('');
  const refreshAfterAction = useRefreshAfterAction();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, formRef, summaryRef);
  useEffect(() => {
    if (state.done) toast.success(state.message ?? 'Hold resolved.', { id: state.key });
    else if (state.error || state.errors) toast.error('Check the resolution');
  }, [state]);

  return (
    <Dialog
      trigger={<Button variant="secondary">Resolve</Button>}
      title="Resolve the hold"
      description={
        state.done
          ? undefined
          : 'Say how it ended, for example a credit note or the customer agreed. Reminders resume from the next step due.'
      }
      size="small"
      locked={pending}
      closeOnOutsideClick={false}
      onOpenChange={(open) => {
        if (!open && state.done) refreshAfterAction();
      }}
      footer={
        state.done ? (
          <DialogClose asChild>
            <Button>Done</Button>
          </DialogClose>
        ) : (
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" form={formId} disabled={pending}>
              {pending ? 'Saving' : 'Resolve'}
            </Button>
          </>
        )
      }
    >
      {state.done ? null : (
        <form id={formId} ref={formRef} action={formAction} noValidate className={styles.form}>
          <input type="hidden" name="invoiceId" value={invoiceId} />
          <input type="hidden" name="holdId" value={holdId} />
          <input type="hidden" name="expectedVersion" value={String(expectedVersion)} />
          <input type="hidden" name="idempotencyKey" value={state.key} />
          {state.error ? (
            <Alert
              ref={summaryRef}
              tabIndex={-1}
              tone="error"
              role="alert"
              actions={state.reload ? <a href={reloadHref}>Reload this invoice</a> : null}
            >
              {state.error}
            </Alert>
          ) : null}
          <Field label="Resolution" error={state.errors?.resolution}>
            {(control) => (
              <Textarea
                name="resolution"
                value={resolution}
                onChange={(e) => setResolution(e.target.value)}
                rows={3}
                maxLength={1000}
                {...control}
              />
            )}
          </Field>
          <p className="sr-only" role="status">
            {pending ? 'Saving' : ''}
          </p>
        </form>
      )}
    </Dialog>
  );
}
