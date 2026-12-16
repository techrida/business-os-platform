'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { reopenRegisterAction } from '@/app/(app)/payroll-inputs/actions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';

export interface ReopenDialogProps {
  registerId: string;
  expectedVersion: number;
  canReopenPeriod: boolean;
}

export function ReopenDialog({
  registerId,
  expectedVersion,
  canReopenPeriod,
}: ReopenDialogProps): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<'register_only' | 'period_and_register'>('register_only');
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);

  const submit = async () => {
    if (pending) return;
    setPending(true);
    try {
      const result = await reopenRegisterAction(registerId, expectedVersion, scope, reason);
      if (result.ok) {
        setOpen(false);
        setReason('');
        toast.success('Reopen request sent for approval');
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
      trigger={<Button variant="secondary">Ask to reopen</Button>}
      title="Ask to reopen"
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
          <Button disabled={pending} onClick={() => void submit()}>
            Send request
          </Button>
        </>
      }
    >
      <Field label="What to reopen">
        {(control) => (
          <Select
            {...control}
            name="scope"
            value={scope}
            options={[
              { value: 'register_only', label: 'Only the payroll inputs' },
              ...(canReopenPeriod
                ? [
                    {
                      value: 'period_and_register',
                      label: 'The attendance period and the payroll inputs',
                    },
                  ]
                : []),
            ]}
            onChange={(event) =>
              setScope(event.target.value as 'register_only' | 'period_and_register')
            }
          />
        )}
      </Field>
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
