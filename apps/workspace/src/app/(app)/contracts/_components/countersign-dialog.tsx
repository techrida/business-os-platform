'use client';

import type { SignatureRequestDto } from '@bos/contracts';
import { CONTRACT_CONSENT_TEXT_VERSION } from '@bos/contracts';
import { useActionState, useRef, useState, type FormEvent } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox, Radio, RadioGroup } from '@/components/ui/checkbox';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { SignaturePad } from '@bos/signature-pad';

import { countersignAction, type SigningActionState } from '../[id]/signing-actions';
import styles from './contracts.module.css';

export function CountersignDialog({
  contractId,
  request,
  signerId,
  idempotencyKey,
}: {
  contractId: string;
  request: SignatureRequestDto;
  signerId: string;
  idempotencyKey: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<SigningActionState, FormData>(
    async (previous, form) => {
      const result = await countersignAction(previous, form);
      if (result.saved) setOpen(false);
      return result;
    },
    { key: idempotencyKey },
  );
  const [method, setMethod] = useState<'typed' | 'drawn'>('typed');
  const [typedName, setTypedName] = useState('');
  const [consent, setConsent] = useState(false);
  const [png, setPng] = useState<Blob | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const signatureInput = useRef<HTMLInputElement>(null);
  const submitAgain = useRef(false);
  const busy = pending || uploading;
  const canSubmit = consent && (method === 'typed' ? typedName.trim() !== '' : png !== null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    if (submitAgain.current) {
      submitAgain.current = false;
      return;
    }
    if (method !== 'drawn' || signatureInput.current?.value) return;
    event.preventDefault();
    if (png === null) {
      setUploadError('Draw your signature before submitting.');
      return;
    }
    setUploading(true);
    setUploadError(null);
    try {
      const response = await fetch(
        '/contracts/' + contractId + '/signature?signerId=' + encodeURIComponent(signerId),
        {
          method: 'POST',
          headers: { 'content-type': 'image/png', 'x-file-name': 'signature.png' },
          body: png,
        },
      );
      const body = (await response.json()) as { documentId?: string; error?: { message?: string } };
      if (!response.ok || !body.documentId) {
        setUploadError(body.error?.message ?? 'The signature could not be uploaded.');
        return;
      }
      if (signatureInput.current) signatureInput.current.value = body.documentId;
      submitAgain.current = true;
      formRef.current?.requestSubmit();
    } catch {
      setUploadError('The signature could not be uploaded.');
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
            Countersign
          </Button>
        }
        title="Countersign"
        size="medium"
        locked={busy}
        footer={
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" form="countersign-form" disabled={busy || !canSubmit}>
              {busy ? 'Signing…' : 'Sign contract'}
            </Button>
          </>
        }
      >
        <form
          id="countersign-form"
          ref={formRef}
          noValidate
          action={action}
          onSubmit={(event) => void submit(event)}
          className={styles.form}
        >
          <input type="hidden" name="contractId" value={contractId} />
          <input type="hidden" name="requestId" value={request.id} />
          <input type="hidden" name="idempotencyKey" value={state.key} />
          <input type="hidden" name="consentTextVersion" value={CONTRACT_CONSENT_TEXT_VERSION} />
          <input type="hidden" name="documentSha256" value={request.documentSha256} />
          <input type="hidden" name="method" value={method} />
          <input ref={signatureInput} type="hidden" name="signatureDocumentId" value="" />
          <RadioGroup
            value={method}
            onValueChange={(value) => {
              setMethod(value as 'typed' | 'drawn');
              if (signatureInput.current) signatureInput.current.value = '';
            }}
            aria-label="Signature method"
          >
            <label>
              <Radio value="typed" />
              Type your name
            </label>
            <label>
              <Radio value="drawn" />
              Draw your signature
            </label>
          </RadioGroup>
          {method === 'typed' ? (
            <Field label="Type your name">
              {(control) => (
                <Input
                  {...control}
                  name="typedName"
                  maxLength={200}
                  required
                  value={typedName}
                  onChange={(event) => setTypedName(event.target.value)}
                />
              )}
            </Field>
          ) : (
            <Field label="Signature">
              {() => (
                <SignaturePad
                  onChange={(value) => {
                    setPng(value);
                    if (signatureInput.current) signatureInput.current.value = '';
                  }}
                  disabled={busy}
                />
              )}
            </Field>
          )}
          <label className={styles.consent}>
            <Checkbox name="consent" value="on" checked={consent} onCheckedChange={setConsent} />I
            have read and agree to this contract
          </label>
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
          {state.saved ? (
            <Alert tone="success" role="status">
              {state.saved}
            </Alert>
          ) : null}
        </form>
      </Dialog>
    </>
  );
}
