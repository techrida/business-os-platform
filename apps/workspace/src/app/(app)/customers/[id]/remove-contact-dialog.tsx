'use client';

import type { PartyContactDto } from '@bos/contracts';
import { useActionState, useEffect, useId, useRef } from 'react';

import { removeContactAction } from '@/components/p2/customers/actions';
import type { RemoveContactState } from '@/components/p2/customers/form-state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';

const KEEP_PRIMARY = 'Choose another primary contact first.';

/**
 * Confirms removing one contact of a customer (C31). The main contact cannot be removed: the dialog says so and keeps
 * the button off. A removed contact leaves the list, while records that already name them keep their name.
 */
export function RemoveContactDialog({
  contact,
  customerId,
  open,
  onOpenChange,
}: {
  contact: Pick<PartyContactDto, 'id' | 'fullName' | 'isPrimary' | 'version'>;
  customerId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [state, formAction, pending] = useActionState<RemoveContactState, FormData>(
    removeContactAction,
    {},
  );
  const formId = useId();
  // The latest name and close callback, read when a new answer arrives (only that should toast and close).
  const latest = useRef({ name: contact.fullName, onOpenChange });
  useEffect(() => {
    latest.current = { name: contact.fullName, onOpenChange };
  });
  useEffect(() => {
    if (state.done) {
      toast.success(`${latest.current.name} was removed.`);
      latest.current.onOpenChange(false);
    }
  }, [state]);

  return (
    <Dialog
      title="Remove contact"
      tone="destructive"
      open={open}
      onOpenChange={onOpenChange}
      locked={pending}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            disabled={pending}
            disabledReason={contact.isPrimary ? KEEP_PRIMARY : undefined}
          >
            {pending ? 'Removing' : 'Remove contact'}
          </Button>
        </>
      }
    >
      <form id={formId} action={formAction} noValidate>
        <input type="hidden" name="customerId" value={customerId} />
        <input type="hidden" name="contactId" value={contact.id} />
        <input type="hidden" name="expectedVersion" value={contact.version} />
        {contact.isPrimary ? (
          <Alert tone="error">{KEEP_PRIMARY}</Alert>
        ) : state.error ? (
          <Alert tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
        <p>
          {`${contact.fullName} will no longer be offered for new quotations, invoices or reminders. Records that already name them keep their name.`}
        </p>
      </form>
    </Dialog>
  );
}
