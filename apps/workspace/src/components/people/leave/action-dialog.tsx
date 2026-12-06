'use client';

import { useActionState, useState, type ReactNode } from 'react';

import { IDLE, type ActionState } from '@/app/(app)/settings/action-state';
import { FormStatus } from '@/app/(app)/settings/ui';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';

// A dialog holding one Server Action form (P7 unit H11): it closes on success, keeps the typed values on a refusal,
// and toasts the answer from outside the dialog so the success toast still fires after it closes.

export interface ActionDialogProps {
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>;
  trigger: ReactNode;
  title: string;
  description?: string;
  submitLabel: string;
  formId: string;
  size?: 'small' | 'medium' | 'large';
  /** Posts a hidden `idempotencyKey`, the same across retries and replaced after a save succeeds. */
  idempotent?: boolean;
  children: (state: ActionState) => ReactNode;
}

export function ActionDialog({
  action,
  trigger,
  title,
  description,
  submitLabel,
  formId,
  size = 'medium',
  idempotent = false,
  children,
}: ActionDialogProps): React.JSX.Element {
  const [state, formAction, pending] = useActionState(action, IDLE);
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(() => (idempotent ? crypto.randomUUID() : ''));
  // Close and renew the key on a successful save, once per answer, while rendering (never in an effect).
  const [handled, setHandled] = useState(state);
  if (handled !== state) {
    setHandled(state);
    if (state.status === 'ok') {
      setOpen(false);
      if (idempotent) setKey(crypto.randomUUID());
    }
  }
  const summary =
    state.status === 'error' && Object.keys(state.fieldErrors ?? {}).length === 0
      ? state.message
      : null;
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        locked={pending}
        closeOnOutsideClick={false}
        trigger={trigger}
        title={title}
        description={description}
        size={size}
        footer={
          <>
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button type="submit" form={formId} disabled={pending}>
              {submitLabel}
            </Button>
          </>
        }
      >
        <form id={formId} noValidate aria-label={title} action={formAction}>
          {idempotent ? <input type="hidden" name="idempotencyKey" value={key} /> : null}
          {summary ? (
            <Alert tone="error" role="alert">
              {summary}
            </Alert>
          ) : null}
          {children(state)}
        </form>
      </Dialog>
      <FormStatus state={state} pending={pending} inline={false} />
    </>
  );
}
