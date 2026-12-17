import type { StoreDeskView } from '@bos/contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';

import type { OverviewCardProps } from '@/app/(app)/_overview/types';
import { Panel } from '@/components/ui/panel';
import { StatCard } from '@/components/ui/stat-card';

import styles from './store-desk-card.module.css';

/** Overview card `supply.store-desk`: today's stock receipts, deliveries, reorder and count work. */
export async function StoreDeskCard({ session, can }: OverviewCardProps): Promise<ReactNode> {
  let desk: StoreDeskView;
  try {
    const { getStoreDesk } = await import('@/lib/api-inventory-reports');
    desk = await getStoreDesk(session);
  } catch {
    return null;
  }

  return (
    <Panel
      title="Store desk"
      actions={
        can('inventory.report.read') ? (
          <Link href="/inventory/reports">Inventory reports</Link>
        ) : undefined
      }
    >
      <div className={styles.grid}>
        <StatCard label="Receipts to confirm" value={desk.receiptsToConfirm} icon="file-text" />
        <StatCard
          label="Deliveries to dispatch today"
          value={desk.deliveriesToDispatchToday}
          icon="file-text"
        />
        <StatCard
          label="Deliveries on hold"
          value={desk.deliveriesHeld}
          icon="file-text"
          tone={desk.deliveriesHeld > 0 ? 'warning' : 'info'}
        />
        <StatCard
          label="Items below minimum"
          value={desk.itemsBelowReorder}
          icon="file-text"
          tone={desk.itemsBelowReorder > 0 ? 'warning' : 'info'}
        />
        <StatCard label="Counts due" value={desk.countsDue} icon="file-text" />
      </div>
    </Panel>
  );
}
