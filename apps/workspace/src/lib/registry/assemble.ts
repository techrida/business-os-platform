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

const byOrderThenId = <T extends { order: number; id: string }>(a: T, b: T) =>
  a.order - b.order || a.id.localeCompare(b.id);

/** A `string` permission is a one-element list; `can` must grant at least one element. */
const grantsAny = (permission: string | readonly string[], can: (permission: string) => boolean) =>
  (typeof permission === 'string' ? [permission] : permission).some((p) => can(p));

export function buildNavGroups(
  defs: readonly NavGroupDef[],
  entries: readonly NavEntry[],
  tabs: readonly NavTabEntry[],
): readonly NavGroup[] {
  const groups: NavGroup[] = [];
  for (const def of defs) {
    const items = entries
      .filter((entry) => entry.group === def.id)
      .sort(byOrderThenId)
      .map((item) => {
        const ready = tabs.filter((tab) => tab.entry === item.id && tab.ready).sort(byOrderThenId);
        return ready.length > 0 ? { ...item, owns: ready.map((tab) => tab.href) } : item;
      });
    const group = { id: def.id, label: def.label, items };
    groups.push(group);
  }
  return groups;
}

export function buildSettingsGroups(
  defs: readonly SettingsGroupDef[],
  entries: readonly SettingsEntry[],
): readonly SettingsGroup[] {
  const groups: SettingsGroup[] = [];
  for (const def of defs) {
    const sections = entries.filter((entry) => entry.group === def.id).sort(byOrderThenId);
    const group = {
      id: def.id,
      label: def.label,
      href: def.href,
      icon: def.icon,
      description: def.description,
      sections,
    };
    groups.push(group);
  }
  return groups;
}

/** The ready tabs of one hub the person may open, in `order`. */
export function visibleTabs(
  entryId: string,
  can: (permission: string) => boolean,
): readonly NavTabEntry[] {
  return ALL_NAV_TABS.filter(
    (tab) => tab.entry === entryId && tab.ready && grantsAny(tab.permission, can),
  ).sort(byOrderThenId);
}

/** Where the sidebar links an entry: the `href` of its first visible tab, else the entry's own `href`. */
export function entryHref(
  entry: NavEntry,
  can: (permission: string) => boolean,
): string | undefined {
  return visibleTabs(entry.id, can)[0]?.href ?? entry.href;
}
