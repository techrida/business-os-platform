// The Overview "My follow-ups" card (US-132, unit C05): the caller's own planned follow-ups, by due day.
import type { ReactNode } from 'react';
import Link from 'next/link';

import type { ActivityDto } from '@bos/contracts';

import { listActivitiesPage } from '@/components/p2/crm/activities-api';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { kathmanduToday } from '@/components/p2/quotations/expiry';
import { getMeOrNull } from '@/lib/live-permissions';

import styles from './my-follow-ups-card.module.css';
import { addDays, FOLLOW_UP_READS, followUpCounts } from './my-follow-ups-model';
import type { OverviewCardProps } from './types';

const PAGE_SIZE = 200;
const MAX_PAGES = 5;

export async function MyFollowUpsCard({ session, can }: OverviewCardProps): Promise<ReactNode> {
  if (!FOLLOW_UP_READS.some((permission) => can(permission))) return null;
  const me = await getMeOrNull(session.accessToken);
  if (!me?.id) return null;

  const now = new Date();
  const today = kathmanduToday(now);
  const end = addDays(today, 7);

  const all: ActivityDto[] = [];
  try {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const offset = page * PAGE_SIZE;
      const read = await listActivitiesPage(session, {
        status: 'planned',
        dueTo: end,
        limit: PAGE_SIZE,
        offset,
      });
      all.push(...read.items);
      if (offset + PAGE_SIZE >= read.total) break;
    }
  } catch {
    return null;
  }

  const counts = followUpCounts(all, me.id, now);
  const nothing = counts.overdue === 0 && counts.dueToday === 0 && counts.next7 === 0;

  return (
    <Panel title="My follow-ups">
      {nothing ? (
        <EmptyState title="No follow-ups due." headingLevel={3} />
      ) : (
        <ul className={styles.rows}>
          <li>
            <Link href={`/activities?dueTo=${today}`}>
              <span>Overdue</span>
              <strong>{counts.overdue}</strong>
            </Link>
          </li>
          <li>
            <Link href={`/activities?dueFrom=${today}&dueTo=${today}`}>
              <span>Due today</span>
              <strong>{counts.dueToday}</strong>
            </Link>
          </li>
          <li>
            <Link href={`/activities?dueFrom=${addDays(today, 1)}&dueTo=${end}`}>
              <span>Next 7 days</span>
              <strong>{counts.next7}</strong>
            </Link>
          </li>
        </ul>
      )}
    </Panel>
  );
}
