'use client';

import { useState, type JSX } from 'react';

import { ActionProblem } from '@/components/supply/action-problem';
import { Button } from '@/components/ui/button';
import { Radio, RadioGroup } from '@/components/ui/checkbox';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';

import { settleVendorReturnAction } from '../vendor-actions';
import type { ReturnActionState } from '../actions';
import { useReturnAction } from './return-action-dialogs';
import type { SettleOptions } from './vendor-return-actions';

export interface SettleDialogProps {
  returnId: string;
  version: number;
  options: SettleOptions;
  open: boolean;
  onClose: () => void;
}

export function SettleDialog({
  returnId,
  version,
  options,
  open,
  onClose,
}: SettleDialogProps): JSX.Element {
  const { pending, run, reload } = useReturnAction();
  const [settledBy, setSettledBy] = useState<'credit' | 'receipt'>('credit');
  const [creditDocumentId, setCreditDocumentId] = useState('');
  const [replacementReceiptId, setReplacementReceiptId] = useState('');
  const [problem, setProblem] = useState<ReturnActionState | null>(null);

  const credits = options.credits;
  const canSubmitCredit = credits !== null && credits.length > 0 && creditDocumentId !== '';
  const canSubmitReceipt = options.receipts.length > 0 && replacementReceiptId !== '';
  const canSubmit = settledBy === 'credit' ? canSubmitCredit : canSubmitReceipt;

  function settle(): void {
    if (!canSubmit) return;
    void run(
      (key) =>
        settleVendorReturnAction(
          returnId,
          version,
          settledBy === 'credit' ? { creditDocumentId } : { replacementReceiptId },
          key,
        ),
      setProblem,
      onClose,
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Settle this return"
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Keep it
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={`settle-return-${returnId}`}
            disabled={pending || !canSubmit}
            aria-busy={pending || undefined}
          >
            {pending ? 'Settling…' : 'Settle'}
          </Button>
        </>
      }
    >
      <form
        id={`settle-return-${returnId}`}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void settle();
        }}
      >
        <RadioGroup
          name="settledBy"
          aria-label="Settled by"
          value={settledBy}
          onValueChange={(next) => setSettledBy(next as 'credit' | 'receipt')}
        >
          <label>
            <Radio value="credit" /> Vendor credit note
          </label>
          <label>
            <Radio value="receipt" /> Replacement receipt
          </label>
        </RadioGroup>
        {settledBy === 'credit' ? (
          credits === null ? (
            <p>Ask Finance to link the credit note.</p>
          ) : credits.length === 0 ? (
            <p>No credit note from this vendor yet. Finance enters it under Payables.</p>
          ) : (
            <Field label="Credit note">
              {(control) => (
                <Select
                  {...control}
                  name="creditDocumentId"
                  value={creditDocumentId}
                  onChange={(event) => setCreditDocumentId(event.target.value)}
                  disabled={pending}
                  options={[
                    { value: '', label: 'Choose a credit note' },
                    ...credits.map((option) => ({ value: option.id, label: option.label })),
                  ]}
                />
              )}
            </Field>
          )
        ) : options.receipts.length === 0 ? (
          <p>No receipt of this order since the dispatch yet.</p>
        ) : (
          <Field label="Replacement receipt">
            {(control) => (
              <Select
                {...control}
                name="replacementReceiptId"
                value={replacementReceiptId}
                onChange={(event) => setReplacementReceiptId(event.target.value)}
                disabled={pending}
                options={[
                  { value: '', label: 'Choose a receipt' },
                  ...options.receipts.map((option) => ({ value: option.id, label: option.label })),
                ]}
              />
            )}
          </Field>
        )}
        <ActionProblem state={problem} onReload={reload} />
      </form>
    </Dialog>
  );
}
