'use client';

import { useId, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from '@/components/ui/toast';

import { markPayrollAccountAction } from './cash-actions';

export function PayrollAccountSwitch(props: {
  id: string;
  name: string;
  isPayrollAccount: boolean;
}) {
  const labelId = useId();
  const [checked, setChecked] = useState(props.isPayrollAccount);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  return (
    <div>
      <span id={labelId} className="sr-only">
        Payroll account: {props.name}
      </span>
      <Checkbox
        aria-labelledby={labelId}
        checked={checked}
        disabled={pending}
        onCheckedChange={(next) => {
          const previous = checked;
          setChecked(next);
          setPending(true);
          setError('');
          void markPayrollAccountAction(props.id, next, crypto.randomUUID())
            .then((result) => {
              if (result.status === 'error') {
                setChecked(previous);
                setError(result.message);
              } else {
                toast.success(result.message);
              }
            })
            .catch(() => {
              setChecked(previous);
              setError('The platform did not respond. Try again in a moment.');
            })
            .finally(() => setPending(false));
        }}
      />
      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
    </div>
  );
}
