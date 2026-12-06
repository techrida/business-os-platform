import type { WorkSummaryDto } from '@bos/contracts';
import type { Metadata } from 'next';

import { MyTeamBlock } from '@/components/me/my-team-block';
import styles from '@/components/me/me.module.css';
import { WorkTile } from '@/components/me/work-tile';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { getPermissionCheck } from '@/lib/live-permissions';
import { getWorkSummary } from '@/lib/api-people-me';
import { requireStaffSession } from '@/lib/bff';

export const metadata: Metadata = { title: 'My work · Business OS' };
export const dynamic = 'force-dynamic';

export default async function MyWorkPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/me');
  const can = await getPermissionCheck(session);
  let summary: WorkSummaryDto;
  try {
    summary = await getWorkSummary(session);
  } catch {
    return (
      <HubLayout entryId="people.my-record" title="My work" activeHref="/me" can={can}>
        <Alert tone="error" role="alert">
          Could not load your work. Reload the page.
        </Alert>
      </HubLayout>
    );
  }
  return (
    <HubLayout entryId="people.my-record" title="My work" activeHref="/me" can={can}>
      {summary.employeeId === null ? (
        <EmptyState title="No employee record yet" icon="file-text">
          HR has not created your employee record. Your tasks and timesheets still work.
        </EmptyState>
      ) : null}
      {summary.team !== null ? <MyTeamBlock team={summary.team} /> : null}
      {summary.tiles.length > 0 ? (
        <div className={styles.tiles}>
          {summary.tiles.map((tile) => (
            <WorkTile tile={tile} key={tile.key} />
          ))}
        </div>
      ) : summary.employeeId !== null ? (
        <EmptyState title="Nothing here yet" />
      ) : null}
    </HubLayout>
  );
}
