import type { Session } from '@/lib/session';

import styles from '../overview.module.css';
import { visibleOverviewCards } from './cards';
import type { OverviewSlot } from './types';

/** The visible lane cards of one Overview slot, in order; nothing at all when none is visible. */
export function OverviewSlotCards({
  slot,
  session,
  can,
}: {
  slot: OverviewSlot;
  session: Session;
  can: (permission: string) => boolean;
}): React.JSX.Element | null {
  const cards = visibleOverviewCards(slot, can);
  if (cards.length === 0) return null;
  return (
    <div className={styles.widgets} data-overview-slot={slot}>
      {cards.map(({ id, Card }) => (
        <Card key={id} session={session} can={can} />
      ))}
    </div>
  );
}
