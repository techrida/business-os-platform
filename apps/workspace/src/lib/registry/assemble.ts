import type { NavGroup } from '@/lib/nav';
import type { SettingsGroup } from '@/lib/settings-nav';

import {
  COMMERCIAL_INBOX_TYPES,
  COMMERCIAL_NAV,
  COMMERCIAL_NAV_TABS,
  COMMERCIAL_QUICK_ACTIONS,
  COMMERCIAL_SETTINGS,
} from './commercial';
import {
  CORE_INBOX_TYPES,
  CORE_NAV,
  CORE_NAV_TABS,
  CORE_QUICK_ACTIONS,
  CORE_SETTINGS,
} from './core';
import {
  FINANCE_INBOX_TYPES,
  FINANCE_NAV,
  FINANCE_NAV_TABS,
  FINANCE_QUICK_ACTIONS,
  FINANCE_SETTINGS,
} from './finance';
import {
  PEOPLE_INBOX_TYPES,
  PEOPLE_NAV,
  PEOPLE_NAV_TABS,
  PEOPLE_QUICK_ACTIONS,
  PEOPLE_SETTINGS,
} from './people';
import {
  PLATFORM_INBOX_TYPES,
  PLATFORM_NAV,
  PLATFORM_NAV_TABS,
  PLATFORM_QUICK_ACTIONS,
  PLATFORM_SETTINGS,
} from './platform';
import {
  SUPPLY_INBOX_TYPES,
  SUPPLY_NAV,
  SUPPLY_NAV_TABS,
  SUPPLY_QUICK_ACTIONS,
  SUPPLY_SETTINGS,
} from './supply';
import type {
  InboxTypeEntry,
  NavEntry,
  NavGroupDef,
  NavTabEntry,
  QuickActionEntry,
  SettingsEntry,
  SettingsGroupDef,
} from './types';

export const ALL_NAV: readonly NavEntry[] = [
  ...CORE_NAV,
  ...PLATFORM_NAV,
  ...FINANCE_NAV,
  ...PEOPLE_NAV,
  ...SUPPLY_NAV,
  ...COMMERCIAL_NAV,
];

export const ALL_NAV_TABS: readonly NavTabEntry[] = [
  ...CORE_NAV_TABS,
  ...PLATFORM_NAV_TABS,
  ...FINANCE_NAV_TABS,
  ...PEOPLE_NAV_TABS,
  ...SUPPLY_NAV_TABS,
  ...COMMERCIAL_NAV_TABS,
];

export const ALL_SETTINGS: readonly SettingsEntry[] = [
  ...CORE_SETTINGS,
  ...PLATFORM_SETTINGS,
  ...FINANCE_SETTINGS,
  ...PEOPLE_SETTINGS,
  ...SUPPLY_SETTINGS,
  ...COMMERCIAL_SETTINGS,
];

export const ALL_QUICK_ACTIONS: readonly QuickActionEntry[] = [
  ...CORE_QUICK_ACTIONS,
  ...PLATFORM_QUICK_ACTIONS,
  ...FINANCE_QUICK_ACTIONS,
  ...PEOPLE_QUICK_ACTIONS,
  ...SUPPLY_QUICK_ACTIONS,
  ...COMMERCIAL_QUICK_ACTIONS,
];

export const ALL_INBOX_TYPES: readonly InboxTypeEntry[] = [
  ...CORE_INBOX_TYPES,
  ...PLATFORM_INBOX_TYPES,
  ...FINANCE_INBOX_TYPES,
  ...PEOPLE_INBOX_TYPES,
  ...SUPPLY_INBOX_TYPES,
  ...COMMERCIAL_INBOX_TYPES,
];

export function buildNavGroups(
  defs: readonly NavGroupDef[],
  entries: readonly NavEntry[],
  tabs: readonly NavTabEntry[],
): readonly NavGroup[] {
  throw new Error('not implemented');
}

export function buildSettingsGroups(
  defs: readonly SettingsGroupDef[],
  entries: readonly SettingsEntry[],
): readonly SettingsGroup[] {
  throw new Error('not implemented');
}

/** The ready tabs of one hub the person may open, in `order`. */
export function visibleTabs(
  entryId: string,
  can: (permission: string) => boolean,
): readonly NavTabEntry[] {
  throw new Error('not implemented');
}

/** Where the sidebar links an entry: the `href` of its first visible tab, else the entry's own `href`. */
export function entryHref(
  entry: NavEntry,
  can: (permission: string) => boolean,
): string | undefined {
  throw new Error('not implemented');
}
