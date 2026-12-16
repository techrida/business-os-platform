import type { ReactNode } from 'react';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import type { BankAccountSummaryDto } from '@bos/contracts';
import { money } from '@/lib/kernel-format';

export function BankAccountTable(props: { accounts: readonly BankAccountSummaryDto[] }): ReactNode {
  if (props.accounts.length === 0) {
    return (
      <EmptyState
        title="No bank or cash accounts yet"
        action={
          <Link href="/settings/company-accounts">Open bank and expense account settings</Link>
        }
      >
        Add bank accounts and cash accounts in Settings &gt; Bank and expense accounts.
      </EmptyState>
    );
  }
  return (
    <Table caption="Bank and cash accounts" minWidth={560}>
      <thead>
        <tr>
          <Th>Account</Th>
          <Th>Currency</Th>
          <Th align="end">Book balance</Th>
          <Th>Last reconciled</Th>
        </tr>
      </thead>
      <tbody>
        {props.accounts.map((account) => (
          <tr key={`${account.kind}:${account.id}`}>
            <Th scope="row">
              <div>
                <Link
                  href={`/accounting/bank/${encodeURIComponent(account.id)}?kind=${account.kind}`}
                >
                  {account.name}
                </Link>
                <div>
                  {account.kind === 'cash' ? <Badge tone="neutral">Cash</Badge> : null}{' '}
                  {account.isPayrollAccount ? <Badge tone="info">Payroll account</Badge> : null}
                </div>
                {!account.linked ? <small>Not linked to a ledger account</small> : null}
              </div>
            </Th>
            <Td>{account.currency}</Td>
            <Td align="end" nowrap>
              {money(account.bookBalance, account.currency)}
            </Td>
            <Td>{account.lastReconciledOn ?? 'Never'}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
