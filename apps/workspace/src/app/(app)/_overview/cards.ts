import { COMMERCIAL_OVERVIEW_CARDS } from './commercial';
import { FINANCE_OVERVIEW_CARDS } from './finance';
import { PEOPLE_OVERVIEW_CARDS } from './people';
import { PLATFORM_OVERVIEW_CARDS } from './platform';
import { SUPPLY_OVERVIEW_CARDS } from './supply';
import type { OverviewCardEntry, OverviewSlot } from './types';

export const OVERVIEW_CARDS: readonly OverviewCardEntry[] = [
  ...PLATFORM_OVERVIEW_CARDS,
  ...FINANCE_OVERVIEW_CARDS,
  ...PEOPLE_OVERVIEW_CARDS,
  ...SUPPLY_OVERVIEW_CARDS,
  ...COMMERCIAL_OVERVIEW_CARDS,
];

export function visibleOverviewCards(
  slot: OverviewSlot,
  can: (permission: string) => boolean,
): readonly OverviewCardEntry[] {
  return OVERVIEW_CARDS.filter(
    (card) =>
      card.slot === slot &&
      (card.permission === null ||
        (typeof card.permission === 'string' ? [card.permission] : card.permission).some((p) =>
          can(p),
        )),
  ).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
