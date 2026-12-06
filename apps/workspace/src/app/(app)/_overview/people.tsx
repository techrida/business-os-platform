// People lane: Overview cards. Only People units edit this file.
import { MyDayCard } from './people-my-day';
import type { OverviewCardEntry } from './types';

export const PEOPLE_OVERVIEW_CARDS: readonly OverviewCardEntry[] = [
  { id: 'people.my-day', slot: 'your-day', order: 10, permission: null, Card: MyDayCard },
];
