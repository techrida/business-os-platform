import type { BuyingDeskView } from '@bos/contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';

import type { OverviewCardProps } from '@/app/(app)/_overview/types';
import { Panel } from '@/components/ui/panel';
import { StatCard } from '@/components/ui/stat-card';

import styles from './buying-desk-card.module.css';

/** Overview card `supply.buying-desk`: the four counts a procurement desk works through today. */
export async function BuyingDeskCard({ session, can }: OverviewCardProps): Promise<ReactNode> {
  let desk: BuyingDeskView;
  try {
    // Loaded here, not at the top: the card registry is read by client-safe code and tests, and the API client is
    // server-only.
    const { getBuyingDesk } = await import('@/lib/api-procurement-reports');
    desk = await getBuyingDesk(session);
  } catch {
    return null;
  }
  return (
    <Panel
      title="Buying desk"
      actions={
        can('procurement.report.read') ? (
          <Link href="/procurement/reports">Procurement reports</Link>
        ) : undefined
      }
    >
      <div className={styles.grid}>
        <StatCard
          label="Requests awaiting sourcing"
          value={desk.prsAwaitingSourcing}
          icon="file-text"
        />
        <StatCard
          label="RFQs closing in 3 days"
          value={desk.rfqsClosingSoon}
          icon="search"
          tone={desk.rfqsClosingSoon > 0 ? 'warning' : 'info'}
        />
        <StatCard label="Orders awaiting receipt" value={desk.posAwaitingReceipt} icon="receipt" />
        <StatCard
          label="Emergency reviews due"
          value={desk.emergencyReviewsDue}
          icon="alert-triangle"
          tone={desk.emergencyReviewsDue > 0 ? 'error' : 'info'}
        />
      </div>
    </Panel>
  );
}
