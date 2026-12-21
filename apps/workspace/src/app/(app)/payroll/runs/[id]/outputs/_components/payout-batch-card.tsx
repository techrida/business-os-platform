'use client';

import type { PayrollRunOutputsDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import Link from 'next/link';
import { useActionState, useState, type ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Select } from '@/components/ui/field';
import { FactList, Panel } from '@/components/ui/panel';
import { IDLE, type ActionState } from '../../../../../settings/action-state';
import { money } from '@/lib/kernel-format';

import { createPayoutBatchAction } from '../actions';
import { SalaryProofUpload } from './salary-proof-upload';

export interface PayoutBatchCardProps {
  outputs: PayrollRunOutputsDto;
  payrollAccounts: readonly { id: string; name: string }[];
  canCreate: boolean;
}

const BATCH_STATUS: Record<
  PayrollRunOutputsDto['batches'][number]['status'],
  { label: string; tone: 'neutral' | 'info' | 'success' | 'disabled' }
> = {
  draft: { label: 'Draft', tone: 'neutral' },
  exported: { label: 'Exported', tone: 'info' },
  confirmed: { label: 'Confirmed', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'disabled' },
};

export function PayoutBatchCard({
  outputs,
  payrollAccounts,
  canCreate,
}: PayoutBatchCardProps): ReactNode {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    createPayoutBatchAction,
    IDLE,
  );
  const [accountId, setAccountId] = useState(payrollAccounts[0]?.id ?? '');
  const [paidOn, setPaidOn] = useState(() => kathmanduDateString(new Date()));
  const fieldErrors = state.fieldErrors ?? {};

  return (
    <Panel title="Salary payments">
      <div style={{ display: 'grid', gap: 20 }}>
        <FactList
          facts={[
            { key: 'payslips', label: 'Payslips', value: outputs.payslipCount },
            {
              key: 'toPay',
              label: 'To pay',
              value: `${outputs.payableCount} · ${money(outputs.payableNet, 'NPR')}`,
            },
            {
              key: 'waiting',
              label: 'Waiting for confirmation',
              value: outputs.recordedCount,
            },
            { key: 'paid', label: 'Paid', value: outputs.paidCount },
          ]}
        />

        {outputs.payableCount > 0 && canCreate ? (
          payrollAccounts.length === 0 ? (
            <p>
              No bank account is marked as a payroll account. Mark one in{' '}
              <Link href="/settings/company-accounts">Settings &gt; Bank and expense accounts</Link>
              .
            </p>
          ) : (
            <form
              noValidate
              action={formAction}
              style={{ display: 'grid', gap: 12, maxWidth: 520 }}
            >
              <input type="hidden" name="runId" value={outputs.runId} />
              <input type="hidden" name="expectedVersion" value={outputs.version} />
              {state.status === 'ok' ? (
                <Alert tone="success" role="status">
                  {state.message}
                </Alert>
              ) : null}
              {state.status === 'error' ? (
                <Alert tone="error" role="alert">
                  {state.message}
                </Alert>
              ) : null}
              <Field label="Pay from" error={fieldErrors['fromBankAccountId']}>
                {(control) => (
                  <Select
                    {...control}
                    name="fromBankAccountId"
                    value={accountId}
                    onChange={(event) => setAccountId(event.target.value)}
                  >
                    {payrollAccounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Payment date" error={fieldErrors['paidOn']}>
                {(control) => (
                  <DatePicker
                    {...control}
                    name="paidOn"
                    required
                    value={paidOn}
                    onChange={setPaidOn}
                  />
                )}
              </Field>
              {fieldErrors['expectedVersion'] ? (
                <Alert tone="error" role="alert">
                  {fieldErrors['expectedVersion']}
                </Alert>
              ) : null}
              <div>
                <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
                  Create payout batch
                </Button>
              </div>
            </form>
          )
        ) : null}

        {outputs.withoutProofCount > 0 ? (
          <SalaryProofUpload runId={outputs.runId} recordedCount={outputs.recordedCount} />
        ) : null}

        {outputs.batches.length > 0 ? (
          <ul style={{ display: 'grid', gap: 8, listStyle: 'none', padding: 0, margin: 0 }}>
            {outputs.batches.map((batch) => {
              const badge = BATCH_STATUS[batch.status];
              return (
                <li
                  key={batch.id}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 8,
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                    <Link href={`/payables/batches/${batch.id}`}>{batch.number}</Link>
                    <Badge tone={badge.tone}>{badge.label}</Badge>
                  </span>
                  <span>
                    {money(batch.totalAmount, 'NPR')} · {batch.payoutCount} payments
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </Panel>
  );
}
