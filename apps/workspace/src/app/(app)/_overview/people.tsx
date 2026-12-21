// People lane: Overview cards. Only People units edit this file.
import { MyDayCard } from './people-my-day';
import { OnLeaveTodayCard, TeamLeaveCard } from './people-leave';
import { PeopleDeskCard } from './people-desk';
import type { OverviewCardEntry } from './types';

export const PEOPLE_OVERVIEW_CARDS: readonly OverviewCardEntry[] = [
  {
    id: 'people.people-desk',
    slot: 'needs-you',
    order: 20,
    permission: 'people.structure.manage',
    Card: PeopleDeskCard,
  },
  { id: 'people.my-day', slot: 'your-day', order: 10, permission: null, Card: MyDayCard },
  {
    id: 'people.leave.today',
    slot: 'your-numbers',
    order: 20,
    permission: ['approvals.definitions.publish', 'leave.balance.adjust'],
    Card: OnLeaveTodayCard,
  },
  {
    id: 'people.leave.team',
    slot: 'your-numbers',
    order: 30,
    permission: 'project.write',
    Card: TeamLeaveCard,
  },
];
