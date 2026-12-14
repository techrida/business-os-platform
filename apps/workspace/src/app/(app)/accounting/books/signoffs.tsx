'use client';

import { useActionState, useId } from 'react';
import type { AdviserSignoffDto } from '@bos/contracts';

import { ActionDialog, PendingLine } from '@/components/p2/quotations/action-dialog';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Textarea } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';

import { recordSignoffAction } from './actions';
import type { ActionState } from './action-state';

const AREA: Record<AdviserSignoffDto['area'], string> = {
  chart: 'Chart of accounts',
  posting_rules: 'Posting rules',
  vat: 'VAT',
  tds: 'TDS',
  fx: 'Exchange rates',
  depreciation: 'Depreciation',
  payroll: 'Payroll',
  statements: 'Statements',
  opening_balances: 'Opening balances',
};

export function SignoffList({
  signoffs,
  canRecord,
  keySeed,
}: {
  signoffs: readonly AdviserSignoffDto[];
  canRecord: boolean;
  keySeed: string;
}) {
  return (
    <Panel title="Sign-offs" actions={canRecord ? <SignoffDialog keySeed={keySeed} /> : null}>
      {signoffs.length === 0 ? (
        <p>No sign-offs yet.</p>
      ) : (
        <Table caption="Accountant sign-offs" minWidth={620}>
          <thead>
            <tr>
              <Th>Area</Th>
              <Th>Adviser</Th>
              <Th>Signed on</Th>
              <Th>Covers</Th>
            </tr>
          </thead>
          <tbody>
            {signoffs.map((row) => (
              <tr key={row.id}>
                <Td>{AREA[row.area]}</Td>
                <Td>{row.adviserName}</Td>
                <Td>{row.signedOn}</Td>
                <Td>{row.covers.reduce((n, cover) => n + cover.ids.length, 0)} rows</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}

export function SignoffDialog({ keySeed }: { keySeed: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(recordSignoffAction, {
    key: keySeed,
  });
  const formId = useId();
  return (
    <ActionDialog
      title="Record sign-off"
      intro="Attach the adviser's signed letter and record the reviewed area."
      triggerLabel="Record sign-off"
      formId={formId}
      submitLabel="Record"
      pending={pending}
      done={Boolean(state.done)}
      refreshOnDone
    >
      <form id={formId} action={action} noValidate style={{ display: 'grid', gap: 16 }}>
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <Field label="Area">
          {(control) => (
            <Select {...control} name="area" defaultValue="chart" required>
              <option value="">Choose an area</option>
              <option value="chart">Chart of accounts</option>
              <option value="posting_rules">Posting rules</option>
            </Select>
          )}
        </Field>
        <Field label="Adviser name">
          {(control) => <Input {...control} name="adviserName" required maxLength={160} />}
        </Field>
        <Field label="Firm" optional>
          {(control) => <Input {...control} name="firm" maxLength={160} />}
        </Field>
        <Field label="Signed on">
          {(control) => <DatePicker {...control} name="signedOn" required />}
        </Field>
        <Field
          label="Signed letter"
          hint="PDF, PNG or JPEG file; the letter is scanned before it can be viewed."
        >
          {(control) => (
            <Input
              {...control}
              type="file"
              name="letter"
              accept="application/pdf,image/png,image/jpeg"
              required
            />
          )}
        </Field>
        <Field label="Note" optional>
          {(control) => <Textarea {...control} name="note" maxLength={1000} rows={3} />}
        </Field>
        <p>
          Recording this clears the Example mark on every row of the chosen list that is still
          marked Example.
        </p>
        {state.error ? (
          <Alert
            tone="error"
            role="alert"
            actions={state.reload ? <a href="/accounting/books">Reload this page</a> : null}
          >
            {state.error}
          </Alert>
        ) : null}
        {state.done ? (
          <p role="status">{state.done}</p>
        ) : (
          <PendingLine pending={pending} words="Recording sign-off" />
        )}
      </form>
    </ActionDialog>
  );
}
