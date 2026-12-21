import type { ActivityDto } from '@bos/contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { listActivitiesPage } from '@/components/p2/crm/activities-api';
import { kathmanduToday } from '@/components/p2/quotations/expiry';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { getMeOrNull } from '@/lib/live-permissions';
import { addDays, FOLLOW_UP_READS, followUpCounts } from './my-follow-ups-model';
import type { OverviewCardProps } from './types';
import styles from './my-follow-ups-card.module.css';

export async function MyFollowUpsCard({ session, can }: OverviewCardProps): Promise<ReactNode> {
  if (!FOLLOW_UP_READS.some((p) => can(p))) return null;
  const now = new Date();
  const today = kathmanduToday(now);
  const end = addDays(today, 7);
  let counts: ReturnType<typeof followUpCounts>;
  try {
    const me = await getMeOrNull(session.accessToken);
    if (!me?.id) return null;
    const items: ActivityDto[] = [];
    for (let offset = 0; offset < 1000; offset += 200) {
      const page = await listActivitiesPage(session, {
        status: 'planned',
        dueTo: end,
        limit: 200,
        offset,
      });
      items.push(...page.items);
      if (offset + 200 >= page.total) break;
    }
    counts = followUpCounts(items, me.id, now);
  } catch {
    return null;
  }
  const rows = [
    { label: 'Overdue', count: counts.overdue, href: `/activities?dueTo=${today}` },
    {
      label: 'Due today',
      count: counts.dueToday,
      href: `/activities?dueFrom=${today}&dueTo=${today}`,
    },
    {
      label: 'Next 7 days',
      count: counts.next7,
      href: `/activities?dueFrom=${addDays(today, 1)}&dueTo=${end}`,
    },
  ];
  return (
    <Panel title="My follow-ups">
      {rows.every((r) => r.count === 0) ? (
        <EmptyState title="No follow-ups due." headingLevel={3} />
      ) : (
        <ul className={styles.rows}>
          {rows.map((r) => (
            <li key={r.label}>
              <Link href={r.href}>
                {r.label}
                <strong>{r.count}</strong>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
