'use client';

import type { StockReturnView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState, type JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { cancelReturnAction, type ReturnActionState } from '../actions';
import { dispatchVendorReturnAction } from '../vendor-actions';
import { SettleDialog } from './settle-dialog';

const newKey = () => globalThis.crypto.randomUUID();

function todayInKathmandu(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
}

function Problem({ state, onReload }: { state: ReturnActionState | null; onReload: () => void }) {
  if (!state?.error) return null;
  return (
    <Alert tone="error" role="alert">
      {state.error}
      {state.reload ? (
        <Button type="button" variant="secondary" onClick={onReload}>
          Reload
        </Button>
      ) : null}
    </Alert>
  );
}

export interface SettleOptions {
  credits: readonly { id: string; label: string }[] | null;
  receipts: readonly { id: string; label: string }[];
}

export interface VendorReturnActionsProps {
  view: StockReturnView;
  settleOptions?: SettleOptions | null;
}

export function VendorReturnActions({
  view,
  settleOptions,
}: VendorReturnActionsProps): JSX.Element {
  const router = useRouter();
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [dispatchedOn, setDispatchedOn] = useState(todayInKathmandu);
  const [dispatchProblem, setDispatchProblem] = useState<ReturnActionState | null>(null);
  const [settleOpen, setSettleOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [cancelProblem, setCancelProblem] = useState<ReturnActionState | null>(null);
  const [pending, setPending] = useState(false);

  const reload = () => router.refresh();

  async function dispatch(): Promise<void> {
    if (pending) return;
    setPending(true);
    setDispatchProblem(null);
    try {
      const result = await dispatchVendorReturnAction(
        view.id,
        view.version,
        dispatchedOn,
        newKey(),
      );
      if (result.done) {
        setDispatchProblem(null);
        setDispatchOpen(false);
        toast.success(result.done);
        router.refresh();
        return;
      }
      setDispatchProblem(result);
    } catch {
      setDispatchProblem({ key: newKey(), error: 'The server did not respond. Try again.' });
    } finally {
      setPending(false);
    }
  }

  async function cancel(): Promise<void> {
    if (pending) return;
    setPending(true);
    setCancelProblem(null);
    try {
      const result = await cancelReturnAction(view.id, view.version, reason, newKey());
      if (result.done) {
        setCancelProblem(null);
        setCancelOpen(false);
        toast.success(result.done);
        router.refresh();
        return;
      }
      setCancelProblem(result);
    } catch {
      setCancelProblem({ key: newKey(), error: 'The server did not respond. Try again.' });
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      {view.can.dispatch ? (
        <Dialog
          open={dispatchOpen}
          onOpenChange={(open) => {
            setDispatchOpen(open);
            if (open) setDispatchProblem(null);
          }}
          trigger={<Button disabled={pending}>Dispatch to vendor</Button>}
          title="Dispatch to the vendor"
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
                form={`dispatch-vendor-return-${view.id}`}
                disabled={pending}
                aria-busy={pending || undefined}
              >
                {pending ? 'Dispatching…' : 'Dispatch'}
              </Button>
            </>
          }
        >
          <form
            id={`dispatch-vendor-return-${view.id}`}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void dispatch();
            }}
          >
            <Field label="Dispatched on">
              {(control) => (
                <DatePicker
                  {...control}
                  name="dispatchedOn"
                  value={dispatchedOn}
                  onChange={setDispatchedOn}
                  validation="aria"
                  required
                />
              )}
            </Field>
            <p>The goods leave stock now. Finance is told the billed and unbilled value.</p>
            <Problem state={dispatchProblem} onReload={reload} />
          </form>
        </Dialog>
      ) : null}
      {view.can.settle ? (
        <>
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => setSettleOpen(true)}
          >
            Settle
          </Button>
          <SettleDialog
            returnId={view.id}
            version={view.version}
            options={settleOptions ?? { credits: null, receipts: [] }}
            open={settleOpen}
            onClose={() => setSettleOpen(false)}
          />
        </>
      ) : null}
      {view.can.cancel ? (
        <Dialog
          open={cancelOpen}
          onOpenChange={(open) => {
            setCancelOpen(open);
            if (open) setCancelProblem(null);
          }}
          trigger={
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          }
          title="Cancel this return?"
          tone="destructive"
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
                form={`cancel-vendor-return-${view.id}`}
                variant="secondary"
                disabled={pending}
                aria-busy={pending || undefined}
              >
                {pending ? 'Cancelling…' : 'Cancel return'}
              </Button>
            </>
          }
        >
          <form
            id={`cancel-vendor-return-${view.id}`}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void cancel();
            }}
          >
            <Field label="Reason">
              {(control) => (
                <Textarea
                  {...control}
                  name="reason"
                  value={reason}
                  maxLength={500}
                  onChange={(event) => setReason(event.target.value)}
                  required
                />
              )}
            </Field>
            <Problem state={cancelProblem} onReload={reload} />
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
