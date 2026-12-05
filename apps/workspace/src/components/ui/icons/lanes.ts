import type { ReactNode } from 'react';

import { COMMERCIAL_ICONS, type CommercialIconName } from './commercial';
import { FINANCE_ICONS, type FinanceIconName } from './finance';
import { PEOPLE_ICONS, type PeopleIconName } from './people';
import { PLATFORM_ICONS, type PlatformIconName } from './platform';
import { SUPPLY_ICONS, type SupplyIconName } from './supply';

export type LaneIconName =
  | PlatformIconName
  | FinanceIconName
  | PeopleIconName
  | SupplyIconName
  | CommercialIconName;

export const LANE_ICONS: Record<LaneIconName, ReactNode> = {
  ...PLATFORM_ICONS,
  ...FINANCE_ICONS,
  ...PEOPLE_ICONS,
  ...SUPPLY_ICONS,
  ...COMMERCIAL_ICONS,
};
