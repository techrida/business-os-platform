'use client';

import { defaultStatementPeriod, StatementQuerySchema } from '@bos/contracts';
import { useState } from 'react';

import { Field } from '@/components/portal/field';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { downloadFile } from '@/components/ui/download-file';
import { toast } from '@/components/ui/toast';

import styles from '../statement.module.css';

/**
 * Pick a period and download the company's own statement PDF (P7 C26). The API takes the customer from the signed-in
 * user, so this form names no customer: the route it calls carries only the two dates.
 */
export function StatementForm({ today }: { today: string }): React.JSX.Element {
  const initial = defaultStatementPeriod(today);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [busy, setBusy] = useState(false);
  const invalid = from === '' || to === '' || !StatementQuerySchema.safeParse({ from, to }).success;

  const download = async () => {
    if (busy) return;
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
    <div>
      <div className={styles.row}>
        <Field label="From">
          {(control) => (
            <DatePicker
              {...control}
              name="from"
              max={to || today}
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
      </div>
      {invalid ? (
        <p role="alert">From must be on or before To, and the period at most one year.</p>
      ) : null}
      <Button disabled={busy || invalid} onClick={() => void download()}>
        Download statement
      </Button>
    </div>
  );
}
