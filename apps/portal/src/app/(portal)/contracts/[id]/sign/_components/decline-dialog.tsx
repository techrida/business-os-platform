'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Field, Textarea } from '@/components/portal/field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';

import { declineAction } from '../actions';
import styles from '../sign.module.css';

export function DeclineDialog({ contractId }: { contractId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const result = await declineAction(contractId, reason);
      if (result.ok) {
        setOpen(false);
        router.refresh();
      } else {
        setError(result.error);
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="secondary" onClick={() => setOpen(true)}>
          Decline
        </Button>
      }
      title="Decline this contract?"
      description="Your reason will be shared with the contract owner."
      tone="destructive"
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
            form="decline-contract-form"
            variant="destructive"
            disabled={pending}
          >
            {pending ? 'Declining…' : 'Decline'}
          </Button>
        </>
      }
    >
      <form
        id="decline-contract-form"
        noValidate
        className={styles.form}
        onSubmit={(event) => void submit(event)}
      >
        <Field label="Reason">
          {(control) => (
            <Textarea
              {...control}
              maxLength={1000}
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          )}
        </Field>
        {error ? (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        ) : null}
      </form>
    </Dialog>
  );
}
