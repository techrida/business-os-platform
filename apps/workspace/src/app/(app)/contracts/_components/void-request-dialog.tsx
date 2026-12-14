'use client';

import type { SignatureRequestDto } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';

import { voidRequestAction, type SigningActionState } from '../[id]/signing-actions';
import styles from './contracts.module.css';

export function VoidRequestDialog({
  contractId,
  request,
  idempotencyKey,
}: {
  contractId: string;
  request: SignatureRequestDto;
  idempotencyKey: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<SigningActionState, FormData>(
    async (previous, form) => {
      const result = await voidRequestAction(previous, form);
      if (result.saved) setOpen(false);
      return result;
    },
    { key: idempotencyKey },
  );
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        trigger={
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Void request
          </Button>
        }
        title="Void request"
        description="The signers will no longer be able to sign this request."
        tone="destructive"
        footer={
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" form="void-signature-form" disabled={pending}>
              {pending ? 'Voiding…' : 'Void request'}
            </Button>
          </>
        }
      >
        <form id="void-signature-form" noValidate action={action} className={styles.form}>
          <input type="hidden" name="contractId" value={contractId} />
          <input type="hidden" name="requestId" value={request.id} />
          <input type="hidden" name="expectedVersion" value={request.version} />
          <input type="hidden" name="idempotencyKey" value={state.key} />
          <Field label="Reason">
            {(control) => <Textarea {...control} name="reason" maxLength={1000} required />}
          </Field>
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
