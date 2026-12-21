'use client';

import type { PayrollManualInputKind } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { createManualInputAction } from '@/app/(app)/payroll-inputs/actions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { Field, Textarea } from '@/components/ui/field';
import { MoneyInput } from '@/components/ui/number-input';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';

export interface ManualInputFormProps {
  periods: { value: string; label: string }[];
  employees: EmployeeOption[];
}

export function ManualInputForm({ periods, employees }: ManualInputFormProps): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [employeeId, setEmployeeId] = useState('');
  const [periodId, setPeriodId] = useState(periods[0]?.value ?? '');
  const [kind, setKind] = useState<PayrollManualInputKind>('deduction');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);

  const submit = async () => {
    if (pending) return;
    setPending(true);
    try {
      const result = await createManualInputAction({
        employeeId,
        periodId,
        kind,
        amountNpr: amount,
        reason,
      });
      if (result.ok) {
        setOpen(false);
        setEmployeeId('');
        setAmount('');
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
      trigger={<Button>Add input</Button>}
      title="Add manual input"
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
          <Button disabled={pending} onClick={() => void submit()}>
            Add input
          </Button>
        </>
      }
    >
      <Field label="Employee">
        {(control) => (
          <EmployeePicker
            {...control}
            employees={employees}
            value={employeeId}
            onChange={setEmployeeId}
          />
        )}
      </Field>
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
      <Field label="Type">
        {(control) => (
          <Select
            {...control}
            name="kind"
            value={kind}
            options={[
              { value: 'deduction', label: 'Deduction' },
              { value: 'addition', label: 'Addition' },
            ]}
            onChange={(event) => setKind(event.target.value as PayrollManualInputKind)}
          />
        )}
      </Field>
      <Field label="Amount">
        {(control) => (
          <MoneyInput
            {...control}
            name="amountNpr"
            currency="NPR"
            value={amount}
            onValueChange={setAmount}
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
