'use client';

import type { DeliveryOrderView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import {
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { EvidenceUpload } from '@/components/ui/evidence-upload';
import { Field, Input } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import type { ActionState } from '../../../../procurement/orders/_lib/state';
import { acknowledgeDeliveryOrderAction } from '../../actions';
import { DELIVERIES_PATH } from '../../_lib/model';

export function RecordDeliveryDialog({
  view,
  idempotencyKey,
}: {
  view: DeliveryOrderView;
  idempotencyKey: string;
}) {
  const router = useRouter();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const [uploadBlocked, setUploadBlocked] = useState(false);
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    acknowledgeDeliveryOrderAction,
    { key: idempotencyKey },
  );
  const [actionPending, startTransition] = useTransition();

  useEffect(() => {
    if (state.done) {
      toast.success('Delivery recorded.');
      // This response arrives through useActionState after the submit event has completed.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOpen(false);
      router.refresh();
    }
  }, [state.done, router]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || actionPending || uploadBlocked) return;
    const form = formRef.current;
    if (!form) return;
    const data = new FormData(form);
    startTransition(() => formAction(data));
  }

  const errors = state.errors ?? {};
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<Button>Record delivery</Button>}
      title="Record delivery"
      locked={pending || actionPending || uploadBlocked}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending || actionPending || uploadBlocked}>
              Keep it open
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            disabled={pending || actionPending || uploadBlocked}
            aria-busy={pending || actionPending || uploadBlocked || undefined}
          >
            {pending || actionPending ? 'Recording…' : 'Record delivery'}
          </Button>
        </>
      }
    >
      <form ref={formRef} id={formId} noValidate onSubmit={(event) => void submit(event)}>
        <input type="hidden" name="id" value={view.id} />
        <input type="hidden" name="expectedVersion" value={view.version} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <Field label="Received by" error={errors.receivedByName}>
          {(control) => <Input {...control} name="receivedByName" maxLength={120} required />}
        </Field>
        <EvidenceUpload
          endpoint={`${DELIVERIES_PATH}/${view.id}/signed-note`}
          name="ackDocumentId"
          label="Signed delivery note"
          hint="A photo or scan of the note the customer signed (PDF, JPEG or PNG)."
          error={errors.signedNote}
          allowedMimeTypes={['application/pdf', 'image/jpeg', 'image/png']}
          allowedTypesLabel="PDF, JPEG or PNG"
          onBlockingChange={setUploadBlocked}
        />
        {state.error ? (
          <Alert tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
      </form>
    </Dialog>
  );
}
