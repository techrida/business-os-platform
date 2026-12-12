'use client';

import type { CompanyBankAccount, PayablesDueRowDto } from '@bos/contracts';
import Link from 'next/link';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Select } from '@/components/ui/field';
import { useNumberSystems } from '@/components/ui/number-system-context';
import { Tooltip } from '@/components/ui/tooltip';
import { Table, Td, Th } from '@/components/ui/table';
import { bankAccountOptions } from '@/lib/company-account-options';
import { money, when } from '@/lib/kernel-format';

import { selectionProblem } from '../_lib/payables-aging';
import { createPaymentRequestAction } from '../payment-requests/actions';
import styles from '../payables.module.css';

export function DueTable({
  rows,
  bankAccounts,
  mayRequest,
  idempotencyKey,
}: {
  rows: readonly PayablesDueRowDto[];
  bankAccounts: readonly CompanyBankAccount[];
  mayRequest: boolean;
  idempotencyKey: string;
}) {
  const numberSystems = useNumberSystems();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bank, setBank] = useState('');
  const [state, action, pending] = useActionState(createPaymentRequestAction, {
    key: idempotencyKey,
  });
  const chosen = rows.filter((r) => selected.has(r.openItemId));
  const currency = chosen[0]?.currency;
  const options = currency ? bankAccountOptions(bankAccounts, { currency }) : [];
  const account = options.some((o) => o.id === bank) ? bank : '';
  const problem = selectionProblem(chosen);
  const reason =
    problem ??
    (options.length === 0
      ? 'No company bank account in this currency.'
      : account === ''
        ? 'Choose the bank account to pay from.'
        : undefined);
  return (
    <>
      <Table caption="Bills due for payment" minWidth={1100}>
        <thead>
          <tr>
            {mayRequest ? (
              <Th>
                <span className="sr-only">Select</span>
              </Th>
            ) : null}
            <Th>Bill</Th>
            <Th>Vendor</Th>
            <Th>Due</Th>
            <Th align="end">Outstanding</Th>
            <Th align="end">Requested</Th>
            <Th align="end">Can be requested</Th>
            <Th>Status</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.openItemId}>
              {mayRequest ? (
                <Td>
                  <Checkbox
                    aria-label={`Select bill ${r.billNumber}`}
                    checked={selected.has(r.openItemId)}
                    onCheckedChange={(checked) => {
                      setSelected((old) => {
                        const next = new Set(old);
                        if (checked) next.add(r.openItemId);
                        else next.delete(r.openItemId);
                        return next;
                      });
                    }}
                  />
                </Td>
              ) : null}
              <Td>
                <Link href={`/payables/bills/${encodeURIComponent(r.billId)}`}>{r.billNumber}</Link>
              </Td>
              <Td>{r.vendor.name}</Td>
              <Td>{when(r.dueDate, 'date')}</Td>
              <Td align="end">{money(r.outstanding, r.currency, numberSystems)}</Td>
              <Td align="end">{money(r.requested, r.currency, numberSystems)}</Td>
              <Td align="end">{money(r.payable, r.currency, numberSystems)}</Td>
              <Td>
                {r.onHold ? (
                  <Tooltip content="An active vendor account in this entity and a verified bank account are required.">
                    <span tabIndex={0}>On hold</span>
                  </Tooltip>
                ) : null}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {mayRequest ? (
        <form
          noValidate
          action={action}
          className={styles.stack}
          onSubmit={(e) => {
            if (reason !== undefined || pending) e.preventDefault();
          }}
        >
          <input type="hidden" name="idempotencyKey" value={state.key} />
          <input type="hidden" name="vendorPartyId" value={chosen[0]?.vendor.id ?? ''} />
          <input type="hidden" name="currency" value={currency ?? ''} />
          <input type="hidden" name="lineCount" value={chosen.length} />
          {chosen.map((r, i) => (
            <div key={r.openItemId}>
              <input type="hidden" name={`allocation:${i}:openItemId`} value={r.openItemId} />
              <input type="hidden" name={`allocation:${i}:amount`} value={r.payable} />
            </div>
          ))}
          <Field label="Pay from" error={state.errors?.fromBankAccountId}>
            {(control) => (
              <Select
                {...control}
                name="fromBankAccountId"
                required
                value={account}
                onChange={(e) => setBank(e.target.value)}
              >
                <option value="">Choose the bank account to pay from</option>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {chosen.length > 0 && options.length === 0 ? (
            <p className={styles.note}>No company bank account in this currency.</p>
          ) : null}
          <div>
            <Button type="submit" disabled={pending} disabledReason={pending ? undefined : reason}>
              {pending ? 'Creating payment request' : 'Create payment request'}
            </Button>
          </div>
          {problem && chosen.length > 0 ? (
            <p role="status" className={styles.note}>
              {problem}
            </p>
          ) : null}
          {state.error || Object.keys(state.errors ?? {}).length > 0 ? (
            <Alert tone="error" role="alert">
              {state.error}
              {Object.entries(state.errors ?? {}).map(([k, v]) => (
                <p key={k}>{v}</p>
              ))}
            </Alert>
          ) : null}
        </form>
      ) : null}
    </>
  );
}
