'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';

import type { DeliveryOrderView } from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import type { ActionState } from '../../../procurement/orders/_lib/state';
import { cancelDeliveryOrderAction, releaseDeliveryOrderAction } from '../actions';
import { DispatchDialog } from '../[id]/_components/dispatch-dialog';
import { RecordDeliveryDialog } from '../[id]/_components/record-delivery-dialog';

const newKey = () => globalThis.crypto.randomUUID();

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

export function DeliveryActions({
  view,
  today,
  dispatchKey,
  ackKey,
}: {
  view: DeliveryOrderView;
  today: string;
  dispatchKey: string;
  ackKey: string;
}) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [releaseKey, setReleaseKey] = useState(newKey);
  const [cancelKey, setCancelKey] = useState(newKey);
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelProblem, setCancelProblem] = useState<ActionState | undefined>();
  const [releaseProblem, setReleaseProblem] = useState<ActionState | undefined>();
  const [dispatchBlocked, setDispatchBlocked] = useState(false);
  const onBlocked = useCallback(() => setDispatchBlocked(true), []);

  async function handleRelease() {
    try {
      const result = await releaseDeliveryOrderAction(view.id, view.version, releaseKey);
      setReleaseKey(result.key);
      if (result.done) {
        setReleaseProblem(undefined);
        toast.success(result.done);
        router.refresh();
        return;
      }
      setReleaseProblem(result);
    } catch {
      setReleaseProblem({ key: releaseKey, error: 'The server did not respond. Try again.' });
    }
    return false;
  }

  async function handleCancel() {
    if (cancelPending) return;
    setCancelPending(true);
    try {
      const result = await cancelDeliveryOrderAction(view.id, view.version, reason, cancelKey);
      setCancelKey(result.key);
      if (result.done) {
        setCancelProblem(undefined);
        toast.success(result.done);
        router.refresh();
        return;
      }
      setCancelProblem(result);
    } catch {
      setCancelProblem({ key: cancelKey, error: 'The server did not respond. Try again.' });
    } finally {
      setCancelPending(false);
    }
  }

  return (
    <>
      {view.can.openReturn ? (
        <LinkButton href={`/inventory/returns/new?deliveryOrderId=${view.id}`} variant="secondary">
          Return
        </LinkButton>
      ) : null}
      {dispatchBlocked ? (
        <Alert tone="error" role="alert" title="Dispatch is blocked: the order is on hold" />
      ) : null}
      {view.can.dispatch ? (
        <DispatchDialog
          view={view}
          today={today}
          idempotencyKey={dispatchKey}
          onBlocked={onBlocked}
        />
      ) : null}
      {view.can.acknowledge ? <RecordDeliveryDialog view={view} idempotencyKey={ackKey} /> : null}
      {view.can.release ? (
        <ConfirmDialog
          trigger={<Button variant="secondary">Release</Button>}
          title="Release the reserved stock?"
          description="The stock and serial numbers go back to the shelf and the delivery order returns to draft. Its number stays."
          confirmLabel="Release"
          onConfirm={handleRelease}
        >
          <Problem state={releaseProblem} />
        </ConfirmDialog>
      ) : null}
      {view.can.cancel ? (
        <Dialog
          trigger={<Button variant="secondary">Cancel</Button>}
          title="Cancel this delivery order?"
          tone="destructive"
          locked={cancelPending}
          closeOnOutsideClick={false}
          footer={
            <>
              <DialogClose asChild>
                <Button variant="secondary" disabled={cancelPending}>
                  Keep it
                </Button>
              </DialogClose>
              <Button
                disabled={cancelPending}
                aria-busy={cancelPending || undefined}
                onClick={() => void handleCancel()}
              >
                {cancelPending ? 'Cancelling…' : 'Cancel delivery order'}
              </Button>
            </>
          }
        >
          <Field label="Reason" error={cancelProblem?.errors?.reason ?? cancelProblem?.error}>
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
          <Problem state={cancelProblem} />
        </Dialog>
      ) : null}
    </>
  );
}
