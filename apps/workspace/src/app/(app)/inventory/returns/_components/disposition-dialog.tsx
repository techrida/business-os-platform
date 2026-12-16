'use client';

import type { StockReturnDisposition, StockReturnLineView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState, type JSX } from 'react';

import { LocationPicker } from '@/components/supply/warehouse-picker';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox, Radio, RadioGroup } from '@/components/ui/checkbox';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';

import { disposeLineAction, type ReturnActionState } from '../actions';

const newKey = () => globalThis.crypto.randomUUID();

export interface DispositionDialogProps {
  returnId: string;
  version: number;
  warehouseId: string;
  line: StockReturnLineView;
  open: boolean;
  onClose: () => void;
}

export function DispositionDialog({
  returnId,
  version,
  warehouseId,
  line,
  open,
  onClose,
}: DispositionDialogProps): JSX.Element {
  const router = useRouter();
  const [disposition, setDisposition] = useState<StockReturnDisposition>(() =>
    line.disposition === 'return_to_vendor' ? 'return_to_vendor' : 'restock',
  );
  const [toLocationId, setToLocationId] = useState<string | null>(line.locationId);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<ReturnActionState | null>(null);

  async function save(): Promise<void> {
    if (pending) return;
    setPending(true);
    setProblem(null);
    try {
      const result = await disposeLineAction(
        returnId,
        line.id,
        version,
        disposition,
        disposition === 'restock' ? toLocationId : null,
        newKey(),
      );
      if (result.done) {
        setProblem(null);
        toast.success(result.done);
        onClose();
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
      title={`Decide: ${line.itemCode} ${line.itemName}`}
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
            form={`dispose-line-${line.id}`}
            disabled={pending}
            aria-busy={pending || undefined}
          >
            {pending ? 'Saving…' : 'Save decision'}
          </Button>
        </>
      }
    >
      <form
        id={`dispose-line-${line.id}`}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <RadioGroup
          name="decision"
          aria-label="Decision"
          value={disposition}
          onValueChange={(next) => setDisposition(next as StockReturnDisposition)}
        >
          <label>
            <Radio value="restock" /> Restock
          </label>
          <label>
            <Radio value="scrap" /> Scrap
          </label>
          <label>
            <Radio value="return_to_vendor" /> Return to vendor
          </label>
        </RadioGroup>
        {disposition === 'restock' ? (
          <LocationPicker
            name="toLocationId"
            label="Restock into"
            warehouseId={warehouseId}
            kinds={['storage']}
            value={toLocationId}
            onChange={setToLocationId}
            disabled={pending}
          />
        ) : null}
        {disposition === 'scrap' ? (
          <p>
            A scrap adjustment is created as a draft. An accountant adds evidence and submits it for
            approval; the stock leaves only when it is approved.
          </p>
        ) : null}
        {disposition === 'return_to_vendor' ? (
          <p>The goods stay in quarantine until a return to the vendor is opened.</p>
        ) : null}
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

export interface DecideButtonProps {
  returnId: string;
  version: number;
  warehouseId: string;
  line: StockReturnLineView;
}

/** The Decide button of one return line, with the dialog it opens. */
export function DecideButton({
  returnId,
  version,
  warehouseId,
  line,
}: DecideButtonProps): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Decide
      </Button>
      <DispositionDialog
        returnId={returnId}
        version={version}
        warehouseId={warehouseId}
        line={line}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
