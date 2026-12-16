'use client';

import { useRouter } from 'next/navigation';
import { useState, type JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';

import { linkCreditAction, type ReturnActionState } from '../actions';

const newKey = () => globalThis.crypto.randomUUID();

export interface CreditDialogProps {
  returnId: string;
  version: number;
  options: readonly { id: string; label: string }[] | null;
}

export function CreditDialog({ returnId, version, options }: CreditDialogProps): JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [creditDocumentId, setCreditDocumentId] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<ReturnActionState | null>(null);

  async function link(): Promise<void> {
    if (pending) return;
    setPending(true);
    setProblem(null);
    try {
      const result = await linkCreditAction(returnId, version, creditDocumentId, newKey());
      if (result.done) {
        setProblem(null);
        setOpen(false);
        toast.success(result.done);
        router.refresh();
        return;
      }
      setProblem(result);
    } catch {
      setProblem({ key: newKey(), error: 'The server did not respond. Try again.' });
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setProblem(null);
      }}
      trigger={<Button variant="secondary">Link credit note</Button>}
      title="Link a credit note"
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        options !== null && options.length > 0 ? (
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={pending}>
                Keep it
              </Button>
            </DialogClose>
            <Button
              type="submit"
              form={`link-credit-${returnId}`}
              disabled={pending || creditDocumentId === ''}
              aria-busy={pending || undefined}
            >
              {pending ? 'Linking…' : 'Link credit note'}
            </Button>
          </>
        ) : (
          <DialogClose asChild>
            <Button variant="secondary">Close</Button>
          </DialogClose>
        )
      }
    >
      {options === null ? (
        <p>Ask Finance to link the credit note.</p>
      ) : options.length === 0 ? (
        <p>No credit note for this customer yet. Raise it on the invoice, then link it here.</p>
      ) : (
        <form
          id={`link-credit-${returnId}`}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void link();
          }}
        >
          <Select
            name="creditDocumentId"
            aria-label="Credit note"
            value={creditDocumentId}
            onChange={(event) => setCreditDocumentId(event.target.value)}
            disabled={pending}
            options={[
              { value: '', label: 'Choose a credit note' },
              ...options.map((option) => ({ value: option.id, label: option.label })),
            ]}
          />
        </form>
      )}
      {problem?.error ? (
        <Alert tone="error" role="alert">
          {problem.error}
          {problem.reload ? (
            <Button type="button" variant="secondary" onClick={() => router.refresh()}>
              Reload
            </Button>
          ) : null}
        </Alert>
      ) : null}
    </Dialog>
  );
}
