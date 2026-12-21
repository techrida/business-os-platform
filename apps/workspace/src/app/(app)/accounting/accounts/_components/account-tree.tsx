'use client';

import Link from 'next/link';
import type { GlAccountDto } from '@bos/contracts';
import { formatMoney } from '@bos/locale';

import { Badge } from '@/components/ui/badge';
import { ExampleBadge } from '@/components/ui/example-badge';
import { useNumberSystems } from '@/components/ui/number-system-context';
import { Table, Td, Th } from '@/components/ui/table';

import { AccountDialog } from './account-dialog';
import styles from '../accounts.module.css';

export interface AccountTreeProps {
  accounts: readonly GlAccountDto[];
  canWrite: boolean;
  keySeed: string;
}
export function AccountTree({ accounts, canWrite, keySeed }: AccountTreeProps) {
  const numberSystems = useNumberSystems();
  return (
    <Table caption="Chart of accounts">
      <thead>
        <tr>
          <Th>Code</Th>
          <Th>Name</Th>
          <Th>Type</Th>
          <Th align="end">Balance</Th>
          {canWrite && (
            <Th>
              <span className="sr-only">Actions</span>
            </Th>
          )}
        </tr>
      </thead>
      <tbody>
        {accounts.map((account, index) => (
          <tr key={account.id}>
            <Td nowrap>
              <Link href={`/accounting/accounts/${account.id}`}>{account.code}</Link>
            </Td>
            <Td>
              <div className={styles.inline} style={{ paddingInlineStart: account.depth * 16 }}>
                {account.isPostable ? account.name : <strong>{account.name}</strong>}
                <ExampleBadge reviewed={!account.isExample} />
                {account.status === 'retired' && <Badge tone="neutral">Retired</Badge>}
                {account.isControl && <Badge tone="neutral">Control</Badge>}
              </div>
            </Td>
            <Td>{account.type.charAt(0).toUpperCase() + account.type.slice(1)}</Td>
            <Td align="end" nowrap>
              {!account.isPostable && account.balanceNpr === '0.00'
                ? ''
                : formatMoney(account.balanceNpr, 'NPR', { numberSystems })}
            </Td>
            {canWrite && (
              <Td>
                <AccountDialog
                  key={account.version}
                  mode="edit"
                  account={account}
                  accounts={accounts}
                  keySeed={`${keySeed}-${index}`}
                />
              </Td>
            )}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
