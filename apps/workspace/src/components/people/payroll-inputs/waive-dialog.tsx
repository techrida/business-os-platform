'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { waiveExceptionAction } from '@/app/(app)/payroll-inputs/actions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

export interface WaiveDialogProps {
  registerId: string;
  exceptionId: string;
  expectedVersion: number;
}

export function WaiveDialog({
  registerId,
  exceptionId,
  expectedVersion,
}: WaiveDialogProps): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);

  const submit = async () => {
    if (pending) return;
    setPending(true);
    try {
      const result = await waiveExceptionAction(registerId, exceptionId, expectedVersion, reason);
      if (result.ok) {
        setOpen(false);
        setReason('');
        toast.success('Done');
        router.refresh();
      } else {
        toast.error(result.error);
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="secondary" size="small">
          Waive
        </Button>
      }
      title="Waive this blocker"
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
          <Button disabled={pending} onClick={() => void submit()}>
            Waive
          </Button>
        </>
      }
    >
      <Field label="Reason">
        {(control) => (
          <Textarea
            {...control}
            name="reason"
            required
            maxLength={2000}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        )}
      </Field>
    </Dialog>
  );
}
