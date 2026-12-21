'use client';

import type { PeriodReopenScopeValue } from '@bos/contracts';
import { type ReactNode, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';

import { PERIOD_REOPEN_SCOPE_LABELS } from './labels/attendance-periods';

export type ReopenSubmitResult = { ok: true; message?: string } | { ok: false; message: string };

export interface ReopenPeriodDialogProps {
  title: string;
  scopes: readonly PeriodReopenScopeValue[];
  scopeLabels?: Readonly<Record<PeriodReopenScopeValue, string>>;
  submitLabel: string;
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  showCancel?: boolean;
  errorMode: 'inline' | 'toast';
  onSubmit: (input: {
    scope: PeriodReopenScopeValue;
    reason: string;
  }) => Promise<ReopenSubmitResult>;
  onSuccess?: () => void;
}

export function ReopenPeriodDialog({
  title,
  scopes,
  scopeLabels = PERIOD_REOPEN_SCOPE_LABELS,
  submitLabel,
  trigger,
  open: controlledOpen,
  onOpenChange,
  showCancel = false,
  errorMode,
  onSubmit,
  onSuccess,
}: ReopenPeriodDialogProps): React.JSX.Element {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = onOpenChange ?? setUncontrolledOpen;
  const [scope, setScope] = useState<PeriodReopenScopeValue>(scopes[0] ?? 'period_and_register');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);

  const send = async () => {
    if (pending) return;
    setPending(true);
    setMessage('');
    try {
      const result = await onSubmit({ scope, reason });
      if (result.ok) {
        if (controlledOpen === undefined) {
          setOpen(false);
          setReason('');
        }
        if (result.message) toast.success(result.message);
        onSuccess?.();
      } else if (errorMode === 'toast') {
        toast.error(result.message);
      } else {
        setMessage(result.message);
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
      title={title}
      footer={
        <>
          {showCancel ? (
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
          ) : null}
          <Button onClick={() => void send()} disabled={pending}>
            {submitLabel}
          </Button>
        </>
      }
    >
      {errorMode === 'inline' && message ? (
        <Alert tone="error" role="alert">
          {message}
        </Alert>
      ) : null}
      <Field label="What to reopen">
        {(control) => (
          <Select
            {...control}
            name="scope"
            options={scopes.map((value) => ({ value, label: scopeLabels[value] }))}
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
