import Link from 'next/link';
import type { ReactNode } from 'react';

import { StatCard } from '@/components/ui/stat-card';
import { listPayouts } from '@/lib/api-payouts';

import type { OverviewCardProps } from '../types';

/** How many recorded payments wait for a second person to confirm them (`payables.payout.confirm`). */
export async function PaymentsToConfirmCard(props: OverviewCardProps): Promise<ReactNode> {
  let total: number;
  try {
    total = (await listPayouts(props.session, { status: ['recorded'], limit: 1 })).total;
  } catch {
    return (
      <StatCard
        label="Payments to confirm"
        value="–"
        icon="banknote"
        tone="neutral"
        detail="Could not load payments."
      />
    );
  }
  return (
    <StatCard
      label="Payments to confirm"
      value={total}
      icon="banknote"
      tone={total === 0 ? 'neutral' : 'warning'}
      detail={
        total === 0 ? (
          'Nothing to confirm.'
        ) : (
          <Link href="/payables/payouts?status=recorded">Open payments</Link>
        )
      }
    />
  );
}
