'use client';

import { useRouter } from 'next/navigation';
import { useState, type JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Radio, RadioGroup } from '@/components/ui/checkbox';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';

import { settleVendorReturnAction } from '../vendor-actions';
import type { ReturnActionState } from '../actions';
import type { SettleOptions } from './vendor-return-actions';

const newKey = () => globalThis.crypto.randomUUID();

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
  const router = useRouter();
  const [settledBy, setSettledBy] = useState<'credit' | 'receipt'>('credit');
  const [creditDocumentId, setCreditDocumentId] = useState('');
  const [replacementReceiptId, setReplacementReceiptId] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<ReturnActionState | null>(null);

  const credits = options.credits;
  const canSubmitCredit = credits !== null && credits.length > 0 && creditDocumentId !== '';
  const canSubmitReceipt = options.receipts.length > 0 && replacementReceiptId !== '';
  const canSubmit = settledBy === 'credit' ? canSubmitCredit : canSubmitReceipt;

  async function settle(): Promise<void> {
    if (pending || !canSubmit) return;
    setPending(true);
    setProblem(null);
    try {
      const result = await settleVendorReturnAction(
        returnId,
        version,
        settledBy === 'credit' ? { creditDocumentId } : { replacementReceiptId },
        newKey(),
      );
      if (result.done) {
        setProblem(null);
        onClose();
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
      </form>
    </Dialog>
  );
}
