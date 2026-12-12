'use client';
import { defaultStatementPeriod, StatementQuerySchema } from '@bos/contracts';
import { useState } from 'react';
import { Field } from '@/components/portal/field';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { downloadFile } from '@/components/ui/download-file';
import { toast } from '@/components/ui/toast';
import styles from './statement-form.module.css';
export function StatementForm({ today }: { today: string }): React.JSX.Element {
  const initial = defaultStatementPeriod(today);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [busy, setBusy] = useState(false);
  const invalid = !StatementQuerySchema.safeParse({ from, to }).success;
  const download = async () => {
    if (busy || invalid) return;
    setBusy(true);
    try {
      const outcome = await downloadFile(
        '/statement/download?' + new URLSearchParams({ from, to }).toString(),
        `statement-${from}-${to}.pdf`,
        { expectType: 'application/pdf' },
      );
      if (!outcome.ok) toast.error(outcome.message, { id: 'statement-download' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.form}>
      <div className={styles.grid}>
        <Field label="From">
          {(control) => (
            <DatePicker
              {...control}
              name="from"
              value={from}
              onChange={setFrom}
              max={to || today}
            />
          )}
        </Field>
        <Field label="To">
          {(control) => (
            <DatePicker {...control} name="to" value={to} onChange={setTo} max={today} />
          )}
        </Field>
      </div>
      {invalid ? (
        <p role="alert">From must be on or before To, and the period at most one year.</p>
      ) : null}
      <div>
        <Button
          disabled={busy || invalid}
          aria-busy={busy || undefined}
          onClick={() => void download()}
        >
          Download statement
        </Button>
      </div>
    </div>
  );
}
