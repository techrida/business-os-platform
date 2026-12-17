// Supply lane: Overview cards. Only Supply units edit this file.
import { BuyingDeskCard } from '@/components/supply/buying-desk-card';
import { StoreDeskCard } from '@/components/supply/store-desk-card';

import type { OverviewCardEntry } from './types';

export const SUPPLY_OVERVIEW_CARDS: readonly OverviewCardEntry[] = [
  {
    id: 'supply.buying-desk',
    slot: 'your-day',
    order: 40,
    permission: 'procurement.pr.read',
    Card: BuyingDeskCard,
  },
  {
    id: 'supply.store-desk',
    slot: 'your-day',
    order: 50,
    permission: 'inventory.stock.read',
    Card: StoreDeskCard,
  },
];
