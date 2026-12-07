'use client';

import { useActionState, useEffect, useId, useRef, useState } from 'react';

import { useFocusOnProblem, useRefreshAfterAction } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { sendReminderAction, type ReminderActionState } from './reminder-actions';
import styles from '../_components/promise-card.module.css';

interface Props {
  invoiceId: string;
  idempotencyKey: string;
  reloadHref: string;
}

export function SendReminderDialog(props: Props) {
  return <SendReminderForm key={props.idempotencyKey} {...props} />;
}
function SendReminderForm({ invoiceId, idempotencyKey, reloadHref }: Props) {
  const [state, action, pending] = useActionState<ReminderActionState, FormData>(
    sendReminderAction,
    { key: idempotencyKey },
  );
  const [reason, setReason] = useState('');
  const [open, setOpen] = useState(false);
  const refresh = useRefreshAfterAction();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, formRef, summaryRef);
  useEffect(() => {
    if (state.done) {
      toast.success(state.message ?? 'Reminder sent.', { id: state.key });
      refresh();
    }
  }, [state, refresh]);
  return (
    <Dialog
      trigger={<Button variant="secondary">Send reminder now</Button>}
      open={open && !state.done}
      onOpenChange={setOpen}
      title="Send a payment reminder"
      description="The customer’s billing contacts and portal users get one email about this invoice."
      size="small"
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" form={formId} disabled={pending}>
            {pending ? 'Sending…' : 'Send'}
          </Button>
        </>
      }
    >
      <form id={formId} action={action} noValidate className={styles.form} ref={formRef}>
        <input type="hidden" name="invoiceId" value={invoiceId} />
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
        {state.needReason ? (
          <Field label="Reason" hint="This invoice is on hold. Give a reason to send anyway.">
            {(control) => (
              <Textarea
                {...control}
                name="overrideReason"
                maxLength={1000}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
          </Field>
        ) : null}
      </form>
    </Dialog>
  );
}
