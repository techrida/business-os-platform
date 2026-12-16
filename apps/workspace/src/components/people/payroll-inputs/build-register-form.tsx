'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { buildRegisterAction } from '@/app/(app)/payroll-inputs/actions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';

export interface BuildRegisterFormProps {
  periods: { value: string; label: string }[];
}

export function BuildRegisterForm({ periods }: BuildRegisterFormProps): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [periodId, setPeriodId] = useState(periods[0]?.value ?? '');
  const [pending, setPending] = useState(false);

  const submit = async () => {
    if (pending || periodId === '') return;
    setPending(true);
    try {
      const result = await buildRegisterAction(periodId);
      if (result.ok) {
        setOpen(false);
        router.push(`/payroll-inputs/${result.id}`);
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
      trigger={<Button>Build</Button>}
      title="Build payroll inputs"
      footer={
        periods.length === 0 ? (
          <DialogClose asChild>
            <Button variant="secondary">Close</Button>
          </DialogClose>
        ) : (
          <>
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button disabled={pending} onClick={() => void submit()}>
              Build
            </Button>
          </>
        )
      }
    >
      {periods.length === 0 ? (
        <p>No locked period is waiting for a register.</p>
      ) : (
        <Field label="Attendance period">
          {(control) => (
            <Select
              {...control}
              name="periodId"
              value={periodId}
              options={periods}
              onChange={(event) => setPeriodId(event.target.value)}
            />
          )}
        </Field>
      )}
    </Dialog>
  );
}
