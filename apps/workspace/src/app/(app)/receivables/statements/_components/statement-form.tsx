'use client';
import { defaultStatementPeriod, StatementQuerySchema } from '@bos/contracts';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { DownloadButton } from '@/components/ui/download-button';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import styles from './statement-form.module.css';
export interface StatementFormProps {
  customerOptions: readonly { value: string; label: string }[] | null;
  customer: string;
  today: string;
}
export function StatementForm(props: StatementFormProps): React.JSX.Element {
  const [customer, setCustomer] = useState(props.customer);
  const initial = defaultStatementPeriod(props.today);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const valid = StatementQuerySchema.safeParse({ from, to }).success;
  return (
    <div className={styles.form}>
      <div className={styles.grid}>
        {props.customerOptions === null ? (
          <Alert tone="error">Customers could not be loaded. Reload the page.</Alert>
        ) : (
          <Field label="Customer">
            {(control) => (
              <Select
                {...control}
                name="customer"
                placeholder="Choose a customer"
                options={props.customerOptions ?? []}
                value={customer}
                onChange={(e) => setCustomer(e.target.value)}
              />
            )}
          </Field>
        )}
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
      <div>
        {customer === '' ? (
          <p>Pick a customer and a period.</p>
        ) : !valid ? (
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
    </div>
  );
}
