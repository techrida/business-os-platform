/**
 * The Settings menu as data: groups, sections, route, icon, one-line description and the
 * permission that opens each section. Pure data with no React or server import, like nav.ts, so
 * the layout, the index page, the guards and the tests all read the same list.
 *
 * A section is shown only when it is `ready` (its page exists) and the person holds its
 * permission (deny by default). The pages and Server Actions check the permission again; the API
 * is still the authority. Flip `ready` to true in the same change that adds the section's page.
 * The sections live in the lane registry files (lib/registry/<lane>.ts).
 */
import type { LaneIconName } from '@/components/ui/icons/lanes';

import type { NavIconName } from './nav';
import { ALL_SETTINGS, buildSettingsGroups } from './registry/assemble';
import { SETTINGS_GROUP_DEFS } from './registry/groups';
import type { SettingsGroupId } from './registry/types';

/** Icons the Settings menu can draw. The drawings live in components/ui/icon.tsx. */
export type SettingsIconName =
  NavIconName | 'layout-template' | 'calendar-days' | 'bookmark' | 'hash' | 'mail';

/** The section ids that exist on main. A lane's section id is any other string. */
export type CoreSettingsSectionId =
  | 'company'
  | 'documents'
  | 'formats'
  | 'terms'
  | 'users'
  | 'departments'
  // The Access section keeps the id 'roles' so existing guards keep working; it is labelled Access.
  | 'roles'
  | 'workflows'
  | 'email-delivery'
  | 'currencies'
  | 'tax'
  | 'line-items'
  | 'numbering'
  | 'company-accounts'
  | 'cost-rates'
  | 'sales'
  | 'purchasing';

export type SettingsSectionId = CoreSettingsSectionId | (string & {});

export interface SettingsSection {
  id: SettingsSectionId;
  label: string;
  href: string;
  icon: SettingsIconName | LaneIconName;
  /** One line under the name on the index and the phone menu. */
  description: string;
  /** The permission, or any one of a list, that opens the section. */
  permission: string | readonly string[];
  /** False until the section's page exists: the menu never links to a missing page. */
  ready: boolean;
}

export type { SettingsGroupId } from './registry/types';

export interface SettingsGroup {
  id: SettingsGroupId;
  label: string;
  /** Addressable section index URL; redirects to the first sub-tab the person may open. */
  href: string;
  icon: SettingsIconName | LaneIconName;
  /** One line under the section name on the index and the phone menu. */
  description: string;
  /** Sub-tabs within this left-hand section. */
  sections: readonly SettingsSection[];
}

/** The Settings menu, assembled from the lane registries (lib/registry/). Every group of SETTINGS_GROUP_DEFS is listed, even an empty one. */
export const SETTINGS_GROUPS: readonly SettingsGroup[] = buildSettingsGroups(
  SETTINGS_GROUP_DEFS,
  ALL_SETTINGS,
);

export const SETTINGS_SECTIONS: readonly SettingsSection[] = SETTINGS_GROUPS.flatMap(
  (group) => group.sections,
);

const asList = (permission: string | readonly string[]): readonly string[] =>
  typeof permission === 'string' ? [permission] : permission;

const matchesHref = (pathname: string, href: string): boolean =>
  pathname === href || pathname.startsWith(`${href}/`);

/** True when `can` grants the section's permission, or any one of them. No predicate grants none. */
export function canOpenSection(
  section: SettingsSection,
  can: ((permission: string) => boolean) | undefined,
): boolean {
  return asList(section.permission).some((permission) => can?.(permission) === true);
}

/** Ready sub-tabs the person may open, grouped into sections; a section with none left is omitted. */
export function visibleSettingsGroups(
  can: ((permission: string) => boolean) | undefined,
): readonly SettingsGroup[] {
  return SETTINGS_GROUPS.map((group) => ({
    ...group,
    sections: group.sections.filter((section) => section.ready && canOpenSection(section, can)),
  })).filter((group) => group.sections.length > 0);
}

/** The sub-tab with this id. */
export function settingsSection(id: SettingsSectionId): SettingsSection {
  const found = SETTINGS_SECTIONS.find((section) => section.id === id);
  if (found === undefined) throw new Error(`Unknown settings section: ${id}`);
  return found;
}

/** The top-level section with this id. */
export function settingsGroup(id: SettingsGroupId): SettingsGroup {
  const found = SETTINGS_GROUPS.find((group) => group.id === id);
  if (found === undefined) throw new Error(`Unknown settings group: ${id}`);
  return found;
}

/** The first sub-tab the person may open: where a refused visitor is sent. Undefined when none. */
export function firstAllowedSection(
  can: ((permission: string) => boolean) | undefined,
): SettingsSection | undefined {
  return visibleSettingsGroups(can)[0]?.sections[0];
}

/** The first sub-tab inside `id` that the person may open, or undefined when none opens. */
export function firstAllowedInGroup(
  id: SettingsGroupId,
  can: ((permission: string) => boolean) | undefined,
): SettingsSection | undefined {
  return visibleSettingsGroups(can).find((group) => group.id === id)?.sections[0];
}

/** The sub-tab that owns a path (`/settings/users/new` belongs to Users), if any. */
export function sectionForPath(
  pathname: string,
  sections: readonly SettingsSection[] = SETTINGS_SECTIONS,
): SettingsSection | undefined {
  return sections.find((section) => matchesHref(pathname, section.href));
}

/** The top-level section that owns a path (its index URL or any sub-tab under it), if any. */
export function groupForPath(
  pathname: string,
  groups: readonly SettingsGroup[] = SETTINGS_GROUPS,
): SettingsGroup | undefined {
  return groups.find(
    (group) =>
      matchesHref(pathname, group.href) ||
      group.sections.some((section) => matchesHref(pathname, section.href)),
  );
}
