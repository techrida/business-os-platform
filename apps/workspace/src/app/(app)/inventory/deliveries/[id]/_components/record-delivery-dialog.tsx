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
  const [documentId, setDocumentId] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    acknowledgeDeliveryOrderAction,
    { key: idempotencyKey },
  );
  const [uploading, setUploading] = useState(false);
  const [actionPending, startTransition] = useTransition();

  useEffect(() => {
    if (state.done) {
      toast.success('Delivery recorded.');
      setOpen(false);
      router.refresh();
    }
  }, [state.done, router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || actionPending || uploading) return;
    const fileInput = event.currentTarget.elements.namedItem('signedNote');
    const file = fileInput instanceof HTMLInputElement ? fileInput.files?.[0] : undefined;
    setUploadError('');
    let uploadedId = documentId;
    if (uploadedId === '' && file !== undefined) {
      setUploading(true);
      try {
        const response = await fetch(`${DELIVERIES_PATH}/${view.id}/signed-note`, {
          method: 'POST',
          body: file,
          headers: {
            'content-type': file.type,
            'x-file-name': encodeURIComponent(file.name),
          },
        });
        const body = (await response.json().catch(() => null)) as {
          documentId?: unknown;
          error?: { message?: unknown };
        } | null;
        if (response.status !== 201 || typeof body?.documentId !== 'string') {
          setUploadError(
            typeof body?.error?.message === 'string'
              ? body.error.message
              : 'The file could not be uploaded. Try again.',
          );
          return;
        }
        uploadedId = body.documentId;
        setDocumentId(uploadedId);
      } catch {
        setUploadError('The file could not be uploaded. Try again.');
        return;
      } finally {
        setUploading(false);
      }
    }
    const form = formRef.current;
    if (!form) return;
    const data = new FormData(form);
    data.set('ackDocumentId', uploadedId);
    startTransition(() => formAction(data));
  }

  const errors = state.errors ?? {};
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<Button>Record delivery</Button>}
      title="Record delivery"
      locked={pending || actionPending || uploading}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending || actionPending || uploading}>
              Keep it open
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            disabled={pending || actionPending || uploading}
            aria-busy={pending || actionPending || uploading || undefined}
          >
            {uploading ? 'Uploading…' : pending || actionPending ? 'Recording…' : 'Record delivery'}
          </Button>
        </>
      }
    >
      <form ref={formRef} id={formId} noValidate onSubmit={(event) => void submit(event)}>
        <input type="hidden" name="id" value={view.id} />
        <input type="hidden" name="expectedVersion" value={view.version} />
        <input type="hidden" name="ackDocumentId" value={documentId} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <Field label="Received by" error={errors.receivedByName}>
          {(control) => <Input {...control} name="receivedByName" maxLength={120} required />}
        </Field>
        <Field
          label="Signed delivery note"
          hint="A photo or scan of the note the customer signed (PDF, JPEG or PNG)."
          error={errors.signedNote}
        >
          {(control) => (
            <input
              {...control}
              type="file"
              name="signedNote"
              accept="application/pdf,image/jpeg,image/png"
              disabled={documentId !== ''}
            />
          )}
        </Field>
        {documentId ? <p>The signed note is uploaded and ready to record.</p> : null}
        {uploadError ? (
          <Alert tone="error" role="alert">
            {uploadError}
          </Alert>
        ) : null}
        {state.error ? (
          <Alert tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
      </form>
    </Dialog>
  );
}
