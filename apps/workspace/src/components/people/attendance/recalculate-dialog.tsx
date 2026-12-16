'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

import { recalculateAction } from '@/app/(app)/attendance/admin/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import styles from './attendance-admin.module.css';

export interface RecalculateDialogProps {
  defaultFrom: string;
  defaultTo: string;
  today: string;
}

export function RecalculateDialog({
  defaultFrom,
  defaultTo,
  today,
}: RecalculateDialogProps): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(defaultTo);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function send() {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      const result = await recalculateAction({ from, to });
      if (result.ok) {
        toast.success(result.message);
        setOpen(false);
        router.refresh();
      } else {
        setMessage(result.message);
      }
    } catch {
      setMessage('Attendance could not be recalculated. Try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      trigger={<Button>Recalculate</Button>}
      open={open}
      onOpenChange={setOpen}
      title="Recalculate attendance"
      locked={pending}
      footer={
        <Button onClick={() => void send()} disabled={pending}>
          Recalculate
        </Button>
      }
    >
      {message ? (
        <Alert tone="error" role="alert">
          {message}
        </Alert>
      ) : null}
      <Field label="From">
        {(control) => (
          <DatePicker
            {...control}
            name="from"
            max={today}
            value={from}
            onChange={setFrom}
          />
        )}
      </Field>
      <Field label="To">
        {(control) => (
          <DatePicker {...control} name="to" max={today} value={to} onChange={setTo} />
        )}
      </Field>
      <p className={styles.muted}>
        Days are recalculated in the background. Locked periods are skipped only if you leave them
        out of the range.
      </p>
    </Dialog>
  );
}
