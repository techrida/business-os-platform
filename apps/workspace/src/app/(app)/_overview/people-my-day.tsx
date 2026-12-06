import type { WorkSummaryDto } from '@bos/contracts';

import { WorkTile } from '@/components/me/work-tile';
import { LinkButton } from '@/components/ui/button';
import { Panel } from '@/components/ui/panel';
import { getWorkSummary } from '@/lib/api-people-me';

import type { OverviewCardProps } from './types';

/** The tiles of "My work" that belong on the Overview's day, in this order. */
export const MY_DAY_TILE_KEYS = ['attendance', 'leave', 'timesheets', 'expenses'] as const;

/** Overview card `people.my-day`: today's attendance, leave, hours and claims. Nothing for a person without a record. */
export async function MyDayCard({ session }: OverviewCardProps): Promise<React.ReactNode> {
  let summary: WorkSummaryDto;
  try {
    summary = await getWorkSummary(session);
  } catch {
    return null;
  }
  if (summary.employeeId === null) return null;
  const tiles = MY_DAY_TILE_KEYS.flatMap((key) => summary.tiles.filter((t) => t.key === key));
  if (tiles.length === 0) return null;
  const attendance = tiles.find((t) => t.key === 'attendance');
  const checkIn = attendance?.links[0];
  return (
    <Panel title="My day">
      {checkIn ? <LinkButton href={checkIn.href}>{checkIn.label}</LinkButton> : null}
      {attendance && attendance.headline === null ? <p>Not checked in</p> : null}
      {tiles.map((tile) => (
        <WorkTile tile={tile} key={tile.key} />
      ))}
    </Panel>
  );
}
