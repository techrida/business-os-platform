'use client';

import type { GlAccountDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { ExampleBadge } from '@/components/ui/example-badge';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

import { ACCOUNT_TYPE_LABELS, AccountDialog } from './account-dialog';

export interface AccountTreeProps {
  accounts: readonly GlAccountDto[];
  canWrite: boolean;
}

/** The chart as an indented table, in the API's tree order. Headings are bold; parents show their children's sum. */
export function AccountTree({ accounts, canWrite }: AccountTreeProps) {
  return (
    <Table caption="Chart of accounts">
      <thead>
        <tr>
          <Th>Code</Th>
          <Th>Name</Th>
          <Th>Type</Th>
          <Th align="end">Balance</Th>
          {canWrite ? (
            <Th>
              <span className="sr-only">Actions</span>
            </Th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {accounts.map((account) => (
          <tr key={account.id}>
            <Td nowrap>{account.code}</Td>
            <Td>
              <span style={{ paddingInlineStart: account.depth * 16 }}>
                {account.isPostable ? account.name : <strong>{account.name}</strong>}
              </span>{' '}
              <ExampleBadge reviewed={!account.isExample} />{' '}
              {account.status === 'retired' ? <Badge tone="neutral">Retired</Badge> : null}{' '}
              {account.isControl ? <Badge tone="neutral">Control</Badge> : null}
            </Td>
            <Td>{ACCOUNT_TYPE_LABELS[account.type]}</Td>
            <Td align="end" nowrap>
              {!account.isPostable && account.balanceNpr === '0.00'
                ? ''
                : money(account.balanceNpr)}
            </Td>
            {canWrite ? (
              <Td>
                <AccountDialog mode="edit" account={account} accounts={accounts} />
              </Td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
