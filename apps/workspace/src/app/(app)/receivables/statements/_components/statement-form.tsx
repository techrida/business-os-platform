'use client';

import { defaultStatementPeriod, StatementQuerySchema } from '@bos/contracts';
import { useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { DownloadButton } from '@/components/ui/download-button';
import { Field, Select } from '@/components/ui/field';

import styles from '../statements.module.css';

export interface StatementFormProps {
  customerOptions: readonly { value: string; label: string }[] | null;
  /** Preselected customer id, or ''. */
  customer: string;
  /** Kathmandu today, YYYY-MM-DD. */
  today: string;
}

/**
 * Pick a customer and a period, then download that customer's statement PDF (P7 C26). The two fields the form submits
 * are the download button's URL, so the page stays as it is: the button fetches the route and shows its refusal.
 */
export function StatementForm(props: StatementFormProps): React.JSX.Element {
  const [customer, setCustomer] = useState(props.customer);
  const initial = defaultStatementPeriod(props.today);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const periodValid =
    from !== '' && to !== '' && StatementQuerySchema.safeParse({ from, to }).success;

  return (
    <div>
      <div className={styles.row}>
        <Field label="Customer">
          {(control) =>
            props.customerOptions === null ? (
              <Alert tone="error">Customers could not be loaded. Reload the page.</Alert>
            ) : (
              <Select
                {...control}
                name="customer"
                placeholder="Choose a customer"
                options={props.customerOptions}
                value={customer}
                onChange={(event) => setCustomer(event.target.value)}
              />
            )
          }
        </Field>
        <Field label="From">
          {(control) => (
            <DatePicker
              {...control}
              name="from"
              max={to || props.today}
              value={from}
              onChange={setFrom}
            />
          )}
        </Field>
        <Field label="To">
          {(control) => (
            <DatePicker {...control} name="to" max={props.today} value={to} onChange={setTo} />
          )}
        </Field>
      </div>
      {customer === '' ? (
        <p>Pick a customer and a period.</p>
      ) : !periodValid ? (
        <p role="alert">From must be on or before To, and the period at most one year.</p>
      ) : (
        <DownloadButton
          url={
            '/receivables/statements/download?' +
            new URLSearchParams({ customer, from, to }).toString()
          }
          name={`statement-${from}-${to}.pdf`}
          expectType="application/pdf"
          variant="primary"
        >
          Download statement
        </DownloadButton>
      )}
    </div>
  );
}
