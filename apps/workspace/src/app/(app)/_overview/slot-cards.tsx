import type { Session } from '@/lib/session';

import styles from '../overview.module.css';
import { visibleOverviewCards } from './cards';
import type { OverviewSlot } from './types';

export function OverviewSlotCards(props: {
  slot: OverviewSlot;
  session: Session;
  can: (permission: string) => boolean;
}): React.JSX.Element | null {
  throw new Error('not implemented');
}
