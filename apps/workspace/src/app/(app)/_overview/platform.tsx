// Platform lane: Overview cards. Only Platform units edit this file.
import { FinishSetupCard } from './finish-setup-card';
import type { OverviewCardEntry } from './types';

export const PLATFORM_OVERVIEW_CARDS: readonly OverviewCardEntry[] = [
  {
    id: 'platform.finish-setup',
    slot: 'needs-you',
    order: 10,
    permission: 'admin.settings.write',
    Card: FinishSetupCard,
  },
];
