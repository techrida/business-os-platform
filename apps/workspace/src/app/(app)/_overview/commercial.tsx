// Commercial lane: Overview cards. Only Commercial units edit this file.
import { MyFollowUpsCard } from './my-follow-ups-card';
import type { OverviewCardEntry } from './types';

export const COMMERCIAL_OVERVIEW_CARDS: readonly OverviewCardEntry[] = [
  {
    id: 'commercial.my-follow-ups',
    slot: 'your-day',
    order: 10,
    permission: null,
    Card: MyFollowUpsCard,
  },
];
