'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import type { StockTransferView } from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import type { ActionState } from '../../../procurement/orders/_lib/state';
import { cancelStockTransferAction, dispatchStockTransferAction } from '../actions';

function Problem({ state }: { state: ActionState | undefined }) {
  const router = useRouter();
  if (!state?.error) return null;
  return (
    <Alert tone="error" role="alert">
      {state.error}
      {state.reload ? (
        <Button type="button" variant="secondary" onClick={() => router.refresh()}>
          Reload
        </Button>
      ) : null}
    </Alert>
  );
}

export function TransferActions({ view, today }: { view: StockTransferView; today: string }) {
  const router = useRouter();
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [dispatchedOn, setDispatchedOn] = useState(today);
  const [dispatchPending, setDispatchPending] = useState(false);
  const [dispatchProblem, setDispatchProblem] = useState<ActionState>();
  const [dispatchKey, setDispatchKey] = useState('');
  const [cancelProblem, setCancelProblem] = useState<ActionState>();
  const [cancelKey, setCancelKey] = useState('');

  async function dispatch() {
    if (dispatchPending) return false;
    setDispatchPending(true);
    const key = dispatchKey || globalThis.crypto.randomUUID();
    setDispatchKey(key);
    try {
      const result = await dispatchStockTransferAction(view.id, view.version, dispatchedOn, key);
      setDispatchKey(result.key);
      if (result.done) {
        setDispatchProblem(undefined);
        toast.success(result.done);
        setDispatchOpen(false);
        router.refresh();
        return;
      }
      setDispatchProblem(result);
      return false;
    } catch {
      setDispatchProblem({ key, error: 'The server did not respond. Try again.' });
      return false;
    } finally {
      setDispatchPending(false);
    }
  }

  async function cancel() {
    const key = cancelKey || globalThis.crypto.randomUUID();
    setCancelKey(key);
    try {
      const result = await cancelStockTransferAction(view.id, view.version, key);
      setCancelKey(result.key);
      if (result.done) {
        setCancelProblem(undefined);
        toast.success(result.done);
        router.refresh();
        return;
      }
      setCancelProblem(result);
      return false;
    } catch {
      setCancelProblem({ key, error: 'The server did not respond. Try again.' });
      return false;
    }
  }

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {view.can.dispatch ? (
        <Dialog
          open={dispatchOpen}
          onOpenChange={setDispatchOpen}
          trigger={<Button>Dispatch</Button>}
          title="Dispatch this transfer?"
          description={
            view.fromWarehouseId === view.toWarehouseId
              ? 'The stock moves to its new locations now.'
              : `The stock leaves ${view.fromWarehouseCode} and is in transit until ${view.toWarehouseCode} receives it.`
          }
          locked={dispatchPending}
          closeOnOutsideClick={false}
          footer={
            <>
              <DialogClose asChild>
                <Button variant="secondary" disabled={dispatchPending}>
                  Keep as draft
                </Button>
              </DialogClose>
              <Button
                disabled={dispatchPending}
                aria-busy={dispatchPending || undefined}
                onClick={() => void dispatch()}
              >
                {dispatchPending ? 'Dispatching…' : 'Dispatch'}
              </Button>
            </>
          }
        >
          <Field label="Date" error={dispatchProblem?.errors?.dispatchedOn}>
            {(control) => (
              <DatePicker
                {...control}
                name="dispatchedOn"
                value={dispatchedOn}
                onChange={setDispatchedOn}
                required
              />
            )}
          </Field>
          <Problem state={dispatchProblem} />
        </Dialog>
      ) : null}
      {view.can.cancel ? (
        <ConfirmDialog
          trigger={<Button variant="secondary">Cancel</Button>}
          title="Cancel this transfer?"
          description="Nothing has moved. The draft is kept in the list as cancelled."
          confirmLabel="Cancel transfer"
          destructive
          onConfirm={cancel}
        >
          <Problem state={cancelProblem} />
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
