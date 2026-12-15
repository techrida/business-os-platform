import Link from 'next/link';
import type { ReactNode } from 'react';

import type { BankAccountSummaryDto } from '@bos/contracts';
import { StatCard } from '@/components/ui/stat-card';
import { money } from '@/lib/kernel-format';

import type { OverviewCardProps } from '../types';

function totalNpr(accounts: readonly { bookBalanceNpr: string }[]): string {
  const cents = accounts.reduce((total, account) => {
    const [whole = '0', fraction = ''] = account.bookBalanceNpr.split('.');
    const negative = whole.startsWith('-');
    const absoluteWhole = negative ? whole.slice(1) : whole;
    const amount = BigInt(absoluteWhole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
    return total + (negative ? -amount : amount);
  }, 0n);
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

export async function CashPositionCard(props: OverviewCardProps): Promise<ReactNode> {
  let accounts: BankAccountSummaryDto[];
  try {
    const { listBankAccounts } = await import('@/lib/api-bank');
    accounts = await listBankAccounts(props.session);
  } catch {
    return null;
  }
  return (
    <StatCard
      label="Cash position"
      value={money(totalNpr(accounts), 'NPR')}
      icon="banknote"
      tone="neutral"
      detail={
        <>
          {accounts.length === 0 ? 'No bank or cash accounts yet.' : `${accounts.length} accounts`}{' '}
          <Link href="/accounting/bank">Open bank</Link>
        </>
      }
    />
  );
}
