import type { ReactNode } from 'react';
import type { Session } from '@/lib/session';

export type OverviewSlot = 'needs-you' | 'your-day' | 'your-numbers' | 'recent';

export interface OverviewCardProps {
  session: Session;
  /** The predicate the Overview page builds today: live grants first, role defaults as fallback. */
  can: (permission: string) => boolean;
}

export interface OverviewCardEntry {
  /** `<lane>.<kebab-name>`, unique across all lanes, for example `supply.store-desk`. */
  id: string;
  slot: OverviewSlot;
  /** Place inside the slot, ascending. Ties sort by `id`. */
  order: number;
  /** The card is rendered only when `can` grants this, or any one of a list. `null`: every staff member. */
  permission: string | readonly string[] | null;
  /** An async Server Component. It does its own read and returns `null` when the read fails or is refused. */
  Card: (props: OverviewCardProps) => Promise<ReactNode>;
}
