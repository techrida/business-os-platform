'use client';

import type { DeliveryOrderView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useId, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import type { ActionState } from '../../../../procurement/orders/_lib/state';
import { dispatchDeliveryOrderAction } from '../../actions';

export function DispatchDialog({
  view,
  today,
  idempotencyKey,
  onBlocked,
}: {
  view: DeliveryOrderView;
  today: string;
  idempotencyKey: string;
  onBlocked: () => void;
}) {
  const router = useRouter();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [dispatchedOn, setDispatchedOn] = useState(today);
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    dispatchDeliveryOrderAction,
    { key: idempotencyKey },
  );

  useEffect(() => {
    if (state.done) {
      toast.success(state.done);
      // This response arrives through useActionState after the submit event has completed.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOpen(false);
      router.refresh();
    } else if (state.error === 'Dispatch is blocked: the order is on hold') {
      onBlocked();
      // This response arrives through useActionState after the submit event has completed.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOpen(false);
    }
  }, [state.done, state.error, onBlocked, router]);

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<Button>Dispatch</Button>}
      title="Dispatch this delivery order?"
      description="The reserved stock leaves the warehouse at cost and the delivery note is prepared."
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Keep it reserved
            </Button>
          </DialogClose>
          <Button type="submit" form={formId} disabled={pending} aria-busy={pending || undefined}>
            {pending ? 'Dispatching…' : 'Dispatch'}
          </Button>
        </>
      }
    >
      <form id={formId} action={formAction} noValidate>
        <input type="hidden" name="id" value={view.id} />
        <input type="hidden" name="expectedVersion" value={view.version} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <Field label="Dispatch date" error={state.errors?.dispatchedOn}>
          {(control) => (
            <DatePicker
              {...control}
              name="dispatchedOn"
              value={dispatchedOn}
              onChange={setDispatchedOn}
              max={today}
              required
            />
          )}
        </Field>
        <Field
          label="Carrier note"
          hint="Optional: vehicle, driver or courier reference."
          error={state.errors?.carrierNote}
        >
          {(control) => <Textarea {...control} name="carrierNote" maxLength={500} />}
        </Field>
        {state.error ? (
          <Alert tone="error" role="alert">
            {state.error}
            {state.reload ? (
              <Button type="button" variant="secondary" onClick={() => router.refresh()}>
                Reload
              </Button>
            ) : null}
          </Alert>
        ) : null}
      </form>
    </Dialog>
  );
}
