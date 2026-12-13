'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import type { DeliveryOrderView } from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import type { ActionState } from '../../../procurement/orders/_lib/state';
import { cancelDeliveryOrderAction, releaseDeliveryOrderAction } from '../actions';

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

export function DeliveryActions({ view }: { view: DeliveryOrderView }) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [cancelProblem, setCancelProblem] = useState<ActionState | undefined>();
  const [releaseProblem, setReleaseProblem] = useState<ActionState | undefined>();

  return (
    <>
      {view.can.release ? (
        <ConfirmDialog
          trigger={<Button variant="secondary">Release</Button>}
          title="Release the reserved stock?"
          description="The stock and serial numbers go back to the shelf and the delivery order returns to draft. Its number stays."
          confirmLabel="Release"
          onConfirm={async () => {
            const result = await releaseDeliveryOrderAction(view.id, view.version, newKey());
            if (result.done) {
              toast.success(result.done);
              router.refresh();
              return;
            }
            setReleaseProblem(result);
            return false;
          }}
        >
          <Problem state={releaseProblem} />
        </ConfirmDialog>
      ) : null}
      {view.can.cancel ? (
        <Dialog
          trigger={<Button variant="secondary">Cancel</Button>}
          title="Cancel this delivery order?"
          tone="destructive"
          closeOnOutsideClick={false}
          footer={
            <>
              <DialogClose asChild>
                <Button variant="secondary">Keep it</Button>
              </DialogClose>
              <Button
                onClick={() => {
                  void cancelDeliveryOrderAction(view.id, view.version, reason, newKey()).then(
                    (result) => {
                      if (result.done) {
                        toast.success(result.done);
                        router.refresh();
                        return;
                      }
                      setCancelProblem(result);
                    },
                  );
                }}
              >
                Cancel delivery order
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
