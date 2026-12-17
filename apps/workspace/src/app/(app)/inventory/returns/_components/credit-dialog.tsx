'use client';

import { useState, type JSX } from 'react';

import { ActionProblem } from '@/components/supply/action-problem';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';

import { linkCreditAction, type ReturnActionState } from '../actions';
import { useReturnAction } from './return-action-dialogs';

export interface CreditDialogProps {
  returnId: string;
  version: number;
  options: readonly { id: string; label: string }[] | null;
}

export function CreditDialog({ returnId, version, options }: CreditDialogProps): JSX.Element {
  const { pending, run, reload } = useReturnAction();
  const [open, setOpen] = useState(false);
  const [creditDocumentId, setCreditDocumentId] = useState('');
  const [problem, setProblem] = useState<ReturnActionState | null>(null);

  const link = () =>
    run(
      (key) => linkCreditAction(returnId, version, creditDocumentId, key),
      setProblem,
      () => setOpen(false),
    );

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
      <ActionProblem state={problem} onReload={reload} />
    </Dialog>
  );
}
