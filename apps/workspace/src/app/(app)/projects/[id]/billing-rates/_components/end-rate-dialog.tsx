'use client';

// Ends an open project billing rate on a chosen day, with a reason (P7 C22).
import { EndBillingRateBodySchema, type BillingRateDto } from '@bos/contracts';
import { useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { endBillingRateAction } from '../actions';

function kathmanduToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function EndRateDialog({ projectId, rate }: { projectId: string; rate: BillingRateDto }) {
  const [open, setOpen] = useState(false);
  const [effectiveTo, setEffectiveTo] = useState(kathmanduToday);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  return (
    <ConfirmDialog
      trigger={
        <Button size="small" variant="secondary">
          End rate
        </Button>
      }
      title="End this rate?"
      description={`The rate that started on ${rate.effectiveFrom} ends on the day you choose. Time already billed is not changed.`}
      confirmLabel="End rate"
      destructive
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setEffectiveTo(kathmanduToday());
        setReason('');
        setError('');
        setMessage('');
      }}
      onConfirm={async () => {
        const parsed = EndBillingRateBodySchema.safeParse({
          effectiveTo,
          endReason: reason.trim(),
          expectedVersion: rate.version,
        });
        if (!parsed.success) {
          setError('Enter a reason for ending the rate.');
          return false;
        }
        const result = await endBillingRateAction(projectId, rate.id, parsed.data);
        if (result.status !== 'ok') {
          setMessage(result.message);
          return false;
        }
        toast.success(result.message);
        return true;
      }}
    >
      <Field label="To">
        {(control) => (
          <DatePicker
            {...control}
            name="effectiveTo"
            required
            value={effectiveTo}
            onChange={(iso) => setEffectiveTo(iso)}
          />
        )}
      </Field>
      <Field label="Reason" error={error || undefined}>
        {(control) => (
          <Textarea
            {...control}
            required
            value={reason}
            maxLength={500}
            onChange={(event) => {
              setReason(event.currentTarget.value);
              setError('');
            }}
          />
        )}
      </Field>
      {message ? (
        <Alert tone="error" role="alert">
          {message}
        </Alert>
      ) : null}
    </ConfirmDialog>
  );
}
