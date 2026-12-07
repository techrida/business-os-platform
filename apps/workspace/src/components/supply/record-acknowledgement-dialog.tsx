'use client';

import { useActionState, useEffect, useId, useRef, useState } from 'react';

import { useFocusOnProblem, useRefreshAfterAction } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { guessMime } from '@/lib/kernel-ui';

import { recordAcknowledgementAction, type RecordAckState } from './record-acknowledgement-action';

export interface RecordAcknowledgementDialogProps {
  purchaseOrderId: string;
  versionNo: number;
  /** A UUID the server generated for this render. */
  idempotencyKey: string;
}

/**
 * Staff record the vendor's answer to the current purchase order version, with proof such as the vendor's email or a
 * signed copy (unit S07). Keyed on the render's idempotency key, so the refresh after a success starts a fresh form.
 */
export function RecordAcknowledgementDialog(props: RecordAcknowledgementDialogProps) {
  return <RecordForm key={props.idempotencyKey} {...props} />;
}

function RecordForm({
  purchaseOrderId,
  versionNo,
  idempotencyKey,
}: RecordAcknowledgementDialogProps) {
  const [state, formAction, pending] = useActionState<RecordAckState, FormData>(
    recordAcknowledgementAction,
    { key: idempotencyKey },
  );
  // Controlled: React 19 resets uncontrolled fields after every action, which would wipe them on a refusal.
  const [decision, setDecision] = useState('');
  const [promisedOn, setPromisedOn] = useState('');
  const [note, setNote] = useState('');
  const [proof, setProof] = useState<{ documentId: string; name: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | undefined>();
  const [open, setOpen] = useState(false);
  const refreshAfterAction = useRefreshAfterAction();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  useFocusOnProblem({ error: state.error, errors: state.fieldErrors }, formRef, summaryRef);

  // Saved: the dialog closes (derived, not set in an effect) and the refresh brings a new key, which remounts the form.
  useEffect(() => {
    if (state.saved) refreshAfterAction();
  }, [state, refreshAfterAction]);

  async function upload(file: File): Promise<void> {
    setUploading(true);
    setUploadError(undefined);
    // A replacement drops the earlier file at once: a failed upload must not leave it ready to record.
    setProof(null);
    try {
      const res = await fetch(
        `/procurement/orders/${encodeURIComponent(purchaseOrderId)}/acknowledgement-proof`,
        {
          method: 'POST',
          headers: {
            'content-type': guessMime(file.name, file.type),
            'x-file-name': encodeURIComponent(file.name),
          },
          body: file,
        },
      );
      if (res.status === 401) {
        // /auth/login is a Route Handler, not a page: it needs a real navigation.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = `/auth/login?returnTo=${encodeURIComponent(`/procurement/orders/${purchaseOrderId}`)}`;
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        documentId?: string;
        error?: { message?: string };
      };
      if (res.status !== 201 || typeof data.documentId !== 'string') {
        setUploadError(data.error?.message ?? 'The upload did not finish. Try again.');
        return;
      }
      setProof({ documentId: data.documentId, name: file.name });
    } catch {
      setUploadError('The upload was interrupted. Check your connection and try again.');
    } finally {
      setUploading(false);
    }
  }

  const busy = pending || uploading;

  return (
    <Dialog
      open={open && state.saved !== true}
      onOpenChange={setOpen}
      trigger={<Button>Record acknowledgement</Button>}
      title="Record acknowledgement"
      description={`Record the vendor's answer to version ${versionNo}, with proof such as their email or signed copy.`}
      size="small"
      locked={busy}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" form={formId} disabled={busy}>
            Record
          </Button>
        </>
      }
    >
      <form id={formId} ref={formRef} action={formAction} noValidate>
        <input type="hidden" name="purchaseOrderId" value={purchaseOrderId} />
        <input type="hidden" name="versionNo" value={versionNo} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <input type="hidden" name="evidenceDocumentId" value={proof?.documentId ?? ''} />
        {state.error ? (
          <Alert ref={summaryRef} tabIndex={-1} tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
        <Field label="Answer" error={state.fieldErrors?.decision}>
          {(control) => (
            <Select
              name="decision"
              required
              value={decision}
              onChange={(e) => setDecision(e.target.value)}
              {...control}
            >
              <option value="">Choose</option>
              <option value="acknowledged">Acknowledged</option>
              <option value="cannot_fulfil">Cannot fulfil</option>
            </Select>
          )}
        </Field>
        <Field label="Promised date" optional error={state.fieldErrors?.promisedOn}>
          {(control) => (
            <DatePicker
              name="promisedOn"
              value={promisedOn}
              onChange={setPromisedOn}
              {...control}
            />
          )}
        </Field>
        <Field
          label="Note"
          hint="Required when the vendor cannot fulfil the order."
          error={state.fieldErrors?.note}
        >
          {(control) => (
            <Textarea
              name="note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={1000}
              {...control}
            />
          )}
        </Field>
        <Field label="Proof" error={uploadError ?? state.fieldErrors?.evidenceDocumentId}>
          {(control) => (
            <div>
              <input
                ref={fileRef}
                type="file"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void upload(file);
                }}
              />
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => fileRef.current?.click()}
                {...control}
              >
                {uploading ? 'Uploading…' : 'Choose file'}
              </Button>
              {proof === null ? null : <span> {proof.name}</span>}
            </div>
          )}
        </Field>
        <p className="sr-only" role="status">
          {pending ? 'Recording' : ''}
        </p>
      </form>
    </Dialog>
  );
}
