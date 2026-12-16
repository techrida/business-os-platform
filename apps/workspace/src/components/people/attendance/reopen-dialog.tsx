'use client';

import type { AttendancePeriodDto, PeriodReopenScopeValue } from '@bos/contracts';
import { useState } from 'react';

import { requestReopenAction } from '@/app/(app)/attendance/periods/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';

import { PERIOD_REOPEN_SCOPE_LABELS } from '../labels/attendance-periods';

export interface ReopenDialogProps {
  period: AttendancePeriodDto;
  scopes: readonly PeriodReopenScopeValue[];
  onDone: () => void;
}

export function ReopenDialog({ period, scopes, onDone }: ReopenDialogProps): React.JSX.Element {
  const [scope, setScope] = useState<PeriodReopenScopeValue>(scopes[0] ?? 'period_and_register');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [key] = useState(() => crypto.randomUUID());

  const send = async () => {
    if (pending) return;
    setPending(true);
    setMessage('');
    const result = await requestReopenAction({
      id: period.id,
      expectedVersion: period.version,
      scope,
      reason,
      key,
    });
    setPending(false);
    if (result.ok) {
      toast.success(result.message);
      onDone();
    } else setMessage(result.message);
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onDone();
      }}
      title={`Ask to reopen ${period.label}`}
      footer={
        <Button onClick={() => void send()} disabled={pending}>
          Send
        </Button>
      }
    >
      {message ? (
        <Alert tone="error" role="alert">
          {message}
        </Alert>
      ) : null}
      <Field label="What to reopen">
        {(control) => (
          <Select
            {...control}
            name="scope"
            options={scopes.map((value) => ({
              value,
              label: PERIOD_REOPEN_SCOPE_LABELS[value],
            }))}
            value={scope}
            onChange={(event) => setScope(event.target.value as PeriodReopenScopeValue)}
          />
        )}
      </Field>
      <Field label="Reason">
        {(control) => (
          <Textarea
            {...control}
            name="reason"
            maxLength={2000}
            required
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        )}
      </Field>
    </Dialog>
  );
}
