'use client';

import type { StockReturnView } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState, type JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import {
  authoriseReturnAction,
  cancelReturnAction,
  receiveReturnAction,
  type ReturnActionState,
} from '../actions';
import { VendorReturnActions, type SettleOptions } from './vendor-return-actions';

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

export function ReturnActions({
  view,
  settleOptions,
}: {
  view: StockReturnView;
  settleOptions?: SettleOptions | null;
}): JSX.Element {
  if (view.kind === 'vendor') {
    return <VendorReturnActions view={view} settleOptions={settleOptions ?? null} />;
  }
  return <CustomerReturnActions view={view} />;
}

function CustomerReturnActions({ view }: { view: StockReturnView }): JSX.Element {
  const router = useRouter();
  const [authoriseProblem, setAuthoriseProblem] = useState<ReturnActionState | null>(null);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [receivedOn, setReceivedOn] = useState(todayInKathmandu);
  const [receiveProblem, setReceiveProblem] = useState<ReturnActionState | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [cancelProblem, setCancelProblem] = useState<ReturnActionState | null>(null);
  const [pending, setPending] = useState(false);

  const reload = () => router.refresh();

  async function authorise(): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    setAuthoriseProblem(null);
    try {
      const result = await authoriseReturnAction(view.id, view.version, newKey());
      if (result.done) {
        setAuthoriseProblem(null);
        toast.success(result.done);
        router.refresh();
        return true;
      }
      setAuthoriseProblem(result);
      return false;
    } catch {
      setAuthoriseProblem({ key: newKey(), error: 'The server did not respond. Try again.' });
      return false;
    } finally {
      setPending(false);
    }
  }

  async function receive(): Promise<void> {
    if (pending) return;
    setPending(true);
    setReceiveProblem(null);
    try {
      const result = await receiveReturnAction(view.id, view.version, receivedOn, newKey());
      if (result.done) {
        setReceiveProblem(null);
        setReceiveOpen(false);
        toast.success(result.done);
        router.refresh();
        return;
      }
      setReceiveProblem(result);
    } catch {
      setReceiveProblem({ key: newKey(), error: 'The server did not respond. Try again.' });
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
      {view.can.authorise ? (
        <ConfirmDialog
          trigger={<Button disabled={pending}>Authorise</Button>}
          title="Authorise this return?"
          description="An RMA number is issued and the customer may send the goods back."
          confirmLabel="Authorise"
          onConfirm={authorise}
        >
          <Problem state={authoriseProblem} onReload={reload} />
        </ConfirmDialog>
      ) : null}
      {view.can.receive ? (
        <Dialog
          open={receiveOpen}
          onOpenChange={(open) => {
            setReceiveOpen(open);
            if (open) setReceiveProblem(null);
          }}
          trigger={<Button disabled={pending}>Receive</Button>}
          title="Receive the returned goods"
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
                form={`receive-return-${view.id}`}
                disabled={pending}
                aria-busy={pending || undefined}
              >
                {pending ? 'Receiving…' : 'Receive'}
              </Button>
            </>
          }
        >
          <form
            id={`receive-return-${view.id}`}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void receive();
            }}
          >
            <Field label="Received on">
              {(control) => (
                <DatePicker
                  {...control}
                  name="receivedOn"
                  value={receivedOn}
                  onChange={setReceivedOn}
                  validation="aria"
                  required
                />
              )}
            </Field>
            <p>The goods go to the Quarantine location until you decide each line.</p>
            <Problem state={receiveProblem} onReload={reload} />
          </form>
        </Dialog>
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
                form={`cancel-return-${view.id}`}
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
            id={`cancel-return-${view.id}`}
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
