'use client';

import { type CompanyBankAccount, type PayablesDueRowDto } from '@bos/contracts';
import Link from 'next/link';
import { Fragment, useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { useNumberSystems } from '@/components/ui/number-system-context';
import { Select } from '@/components/ui/select';
import { Table, Td, Th } from '@/components/ui/table';
import { bankAccountOptions } from '@/lib/company-account-options';
import { money, when } from '@/lib/kernel-format';

import type { ActionState } from '../../procurement/orders/_lib/state';
import { selectionProblem } from '../_lib/payables-aging';
import { createPaymentRequestAction } from '../payment-requests/actions';

/**
 * The due list: approved bills with a balance left, and, for a reader who may request payments, the one-step draft
 * request built from the chosen bills of one vendor. The form posts the existing create action with its hidden
 * fields, so the request screen's rules (one vendor, one currency, an account to pay from) hold here too.
 */
export function DueTable({
  rows,
  bankAccounts,
  mayRequest,
  idempotencyKey,
}: {
  rows: readonly PayablesDueRowDto[];
  bankAccounts: readonly CompanyBankAccount[];
  /** True when the reader holds payables.payment.request: rows get checkboxes and the create form shows. */
  mayRequest: boolean;
  idempotencyKey: string;
}) {
  const numberSystems = useNumberSystems();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [state, action, pending] = useActionState<ActionState, FormData>(
    createPaymentRequestAction,
    { key: idempotencyKey },
  );
  const [fromBankAccountId, setFromBankAccountId] = useState('');
  const toggle = (openItemId: string, next: boolean) =>
    setSelected((current) => {
      const updated = new Set(current);
      if (next) updated.add(openItemId);
      else updated.delete(openItemId);
      return updated;
    });

  const chosen = rows.filter((row) => selected.has(row.openItemId));
  const problem = selectionProblem(chosen);
  const currency = chosen[0]?.currency;
  const bankOptions =
    currency === undefined ? [] : bankAccountOptions(bankAccounts, { currency });
  const noAccount = currency !== undefined && bankOptions.length === 0;
  const errors = state.errors === undefined ? [] : Object.values(state.errors);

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
          {rows.map((row) => (
            <tr key={row.openItemId}>
              {mayRequest ? (
                <Td>
                  <Checkbox
                    aria-label={`Select bill ${row.billNumber}`}
                    checked={selected.has(row.openItemId)}
                    onCheckedChange={(next) => toggle(row.openItemId, next)}
                  />
                </Td>
              ) : null}
              <Td>
                <Link href={`/payables/bills/${encodeURIComponent(row.billId)}`}>
                  {row.billNumber}
                </Link>
              </Td>
              <Td>{row.vendor.name}</Td>
              <Td nowrap>{when(row.dueDate, 'date')}</Td>
              <Td align="end" nowrap>
                {money(row.outstanding, row.currency, numberSystems)}
              </Td>
              <Td align="end" nowrap>
                {money(row.requested, row.currency, numberSystems)}
              </Td>
              <Td align="end" nowrap>
                {money(row.payable, row.currency, numberSystems)}
              </Td>
              <Td>{row.onHold ? 'On hold: no verified bank account' : null}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {mayRequest ? (
        <form noValidate action={action}>
          <input type="hidden" name="idempotencyKey" value={state.key} />
          {chosen[0] === undefined ? null : (
            <input type="hidden" name="vendorPartyId" value={chosen[0].vendor.id} />
          )}
          {currency === undefined ? null : (
            <input type="hidden" name="currency" value={currency} />
          )}
          <input type="hidden" name="lineCount" value={chosen.length} />
          {chosen.map((row, index) => (
            <Fragment key={row.openItemId}>
              <input
                type="hidden"
                name={`allocation:${index}:openItemId`}
                value={row.openItemId}
              />
              <input type="hidden" name={`allocation:${index}:amount`} value={row.payable} />
            </Fragment>
          ))}
          <Field label="Pay from">
            {(control) => (
              <Select
                name="fromBankAccountId"
                required
                options={bankOptions.map((option) => ({
                  value: option.id,
                  label: option.label,
                }))}
                value={fromBankAccountId}
                onChange={(event) => setFromBankAccountId(event.target.value)}
                placeholder="Choose the bank account to pay from"
                {...control}
              />
            )}
          </Field>
          <Button
            type="submit"
            disabled={problem !== null || pending || fromBankAccountId === ''}
          >
            Create payment request
          </Button>
          {noAccount ? <p>No company bank account in this currency.</p> : null}
          {problem !== null && chosen.length > 0 ? <p role="status">{problem}</p> : null}
          {state.error === undefined && errors.length === 0 ? null : (
            <Alert tone="error" role="alert">
              {state.error === undefined ? null : <p>{state.error}</p>}
              {errors.map((message) => (
                <p key={message}>{message}</p>
              ))}
            </Alert>
          )}
        </form>
      ) : null}
    </>
  );
}
