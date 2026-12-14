'use client';

import type { ContractDto } from '@bos/contracts';
import { useActionState, useState, type FormEvent } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input } from '@/components/ui/field';

import { recordSignedCopyAction, type SigningActionState } from '../[id]/signing-actions';
import styles from './contracts.module.css';

export function SignedCopyDialog({
  contract,
  idempotencyKey,
}: {
  contract: ContractDto;
  idempotencyKey: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<SigningActionState, FormData>(
    async (previous, form) => {
      const result = await recordSignedCopyAction(previous, form);
      if (result.saved) setOpen(false);
      return result;
    },
    { key: idempotencyKey },
  );
  const [documentId, setDocumentId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const busy = pending || uploading;
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    if (documentId !== '') return;
    event.preventDefault();
    setUploadError('Choose a signed copy file.');
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const response = await fetch(
        '/contracts/' +
          contract.id +
          '/signed-copy-file?versionId=' +
          encodeURIComponent(contract.currentVersion.id),
        {
          method: 'POST',
          headers: { 'content-type': file.type, 'x-file-name': encodeURIComponent(file.name) },
          body: file,
        },
      );
      const body = (await response.json()) as {
        documentId?: string;
        error?: { message?: string };
      };
      if (!response.ok || !body.documentId) {
        setUploadError(body.error?.message ?? 'The signed copy could not be uploaded.');
        return;
      }
      setDocumentId(body.documentId);
    } catch {
      setUploadError('The signed copy could not be uploaded.');
    } finally {
      setUploading(false);
    }
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        trigger={
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Record signed copy
          </Button>
        }
        title="Record signed copy"
        description="Upload the copy everyone signed. It is checked for viruses before it is kept."
        size="medium"
        locked={busy}
        footer={
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" form="signed-copy-form" disabled={busy || documentId === ''}>
              {busy ? 'Recording…' : 'Record signed copy'}
            </Button>
          </>
        }
      >
        <form
          id="signed-copy-form"
          noValidate
          action={action}
          onSubmit={(event) => void onSubmit(event)}
          className={styles.form}
        >
          <input type="hidden" name="contractId" value={contract.id} />
          <input type="hidden" name="versionId" value={contract.currentVersion.id} />
          <input type="hidden" name="expectedVersion" value={contract.currentVersion.version} />
          <input type="hidden" name="idempotencyKey" value={state.key} />
          <input type="hidden" name="documentId" value={documentId} />
          <Field label="Signed copy" hint="PDF, PNG, or JPEG">
            {(control) => (
              <Input
                {...control}
                type="file"
                accept="application/pdf,image/png,image/jpeg"
                onChange={(event) => void upload(event.currentTarget.files?.[0])}
              />
            )}
          </Field>
          {documentId ? (
            <p className={styles.status}>File uploaded and waiting to be recorded.</p>
          ) : null}
          <Field label="Signed on">
            {(control) => <DatePicker {...control} name="signedOn" required validation="aria" />}
          </Field>
          <Field label="Signed by" hint="Names of everyone who signed">
            {(control) => <Input {...control} name="signerNames" maxLength={400} required />}
          </Field>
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
      {state.saved ? (
        <p className={styles.status} role="status">
          {state.saved}
        </p>
      ) : null}
    </>
  );
}
