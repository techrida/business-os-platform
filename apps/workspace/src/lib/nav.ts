/**
 * The sidebar as data. Groups and items follow the Figma sidebar (node 727:10457) and the P1
 * screen map. Pure data with no React import, so unit tests and client components (the
 * shell's navigation search and nav links) can use it anywhere.
 *
 * An item is "built" when it has an `href`: it renders as a link. Unbuilt items stay out of
 * navigation. `phase` and SHIPPED_PHASES are internal and never shown to users.
 * The items live in the lane registry files (lib/registry/<lane>.ts); an entry is declared early
 * with phase 'later' and gets phase 'P7' when its page ships. A hub is an entry with ready tabs
 * (lib/registry/assemble.ts): the sidebar shows it when one of its tabs is visible, links it to the
 * first visible tab and highlights it on every tab's address.
 *
 * Items with `audience: 'admin'` are shown only to people who can open at least one settings
 * section. The sidebar decides that from the live grants (`visibleSettingsGroups`, the same check
 * the Settings page makes before it redirects to denied) and passes the answer in:
 * this file stays free of server code because client components (shell-nav.tsx, nav-link.tsx)
 * import it.
 *
 * "Estimates" is left out on purpose: decision D3 merged it into Quotations. "Approvals" and
 * "User" are not listed: they are Work > Inbox and Settings > Organisation. Organisation items
 * (Users, Departments, Access, Approval workflows) live under Settings (settings-nav.ts).
 */

import type { LaneIconName } from '@/components/ui/icons/lanes';

import { ALL_NAV, ALL_NAV_TABS, buildNavGroups, visibleTabs } from './registry/assemble';
import { NAV_GROUP_DEFS } from './registry/groups';
import type { NavGroupId } from './registry/types';

export type Phase = 'P0' | 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P7' | 'later';

/** Icons the sidebar can show. The drawings live in components/ui/icon.tsx. */
export type NavIconName =
  | 'home'
  | 'layers'
  | 'users'
  | 'briefcase'
  | 'building'
  | 'target'
  | 'trending-up'
  | 'file-text'
  | 'list-checks'
  | 'kanban'
  | 'receipt'
  | 'repeat'
  | 'credit-card'
  | 'banknote'
  | 'settings'
  | 'help-circle'
  | 'inbox'
  | 'shield-check'
  | 'git-branch';

export interface NavItem {
  label: string;
  /** Present only on built items. */
  href?: string;
  icon: NavIconName | LaneIconName;
  /** Internal: the phase that builds this item. Never shown to users. */
  phase: Phase;
  /**
   * Optional number shown in a pill at the row's end (the Figma "Organizations 4"). Only built
   * items show it, and only when it is above zero. P0 has nothing to count, so no item sets it.
   */
  count?: number;
  /** `admin`: shown only to people who can see the admin screens. */
  audience?: 'admin';
  /**
   * The permission, or any one of a list, that lets a person see this item.
   * The server decides, as with `audience`, and passes the answer in as the predicate of
   * `visibleGroups`: this file stays free of runtime contract imports because client components
   * (shell-nav.tsx, nav-link.tsx) import it. With no predicate, a gated item stays hidden (deny by
   * default).
   * The pages and the API still enforce the permission themselves.
   */
  permission?: string | readonly string[];
  /** Registry id (`<lane>.<kebab-name>`). Set on every item of NAV_GROUPS. */
  id?: string;
  /** Hub only: the `href` of each ready tab. The sidebar highlights the item on these addresses too. */
  owns?: readonly string[];
}

export interface NavGroup {
  id: NavGroupId;
  label: string;
  items: readonly NavItem[];
}

/** Internal phases whose items may be built and linked. Never shown to users. */
export const SHIPPED_PHASES: readonly Phase[] = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P7'];

/** The sidebar, assembled from the lane registries (lib/registry/). Every group of NAV_GROUP_DEFS is listed, even an empty one. */
export const NAV_GROUPS: readonly NavGroup[] = buildNavGroups(
  NAV_GROUP_DEFS,
  ALL_NAV,
  ALL_NAV_TABS,
);

export const APP_NAME = 'Business OS';

/** True when the item is built and links somewhere. */
export function isBuilt(item: NavItem): item is NavItem & { href: string } {
  return item.href !== undefined && SHIPPED_PHASES.includes(item.phase);
}

/**
 * Keep built destinations the user can see and omit groups with no visible items. Admin-only
 * items need `showAdmin`; items with a `permission` need `can` to grant it (no `can` grants none).
 */
export function visibleGroups(
  showAdmin: boolean,
  can?: (permission: string) => boolean,
): readonly NavGroup[] {
  const grants = (permission: string) => can?.(permission) === true;
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.flatMap((item): NavItem[] => {
      if (!isBuilt(item)) return [];
      if (item.audience === 'admin' && !showAdmin) return [];
      if (item.owns !== undefined && item.id !== undefined) {
        // A hub: shown when one of its tabs is, linked to the first; its own permission is not asked.
        const tabs = visibleTabs(item.id, grants);
        if (tabs.length === 0) return [];
        // `owns` keeps only the tabs this person may open, so the menu search cannot find a hub by another tab.
        return [{ ...item, href: tabs[0]?.href ?? item.href, owns: tabs.map((tab) => tab.href) }];
      }
      const allowed =
        item.permission === undefined ||
        (typeof item.permission === 'string' ? [item.permission] : item.permission).some(grants);
      return allowed ? [item] : [];
    }),
  })).filter((group) => group.items.length > 0);
}

/** True when `pathname` is the item's page, one of its hub tabs, or a page under one of them, and no other item claims it with a longer address. */
export function ownsPath(href: string, pathname: string): boolean {
  // A tab address may carry a query string; only the path part is compared.
  const pathOf = (base: string) => base.split('?')[0] ?? base;
  const under = (base: string) => {
    const path = pathOf(base);
    return path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(`${path}/`);
  };
  const basesOf = (item: NavItem) => [
    ...(item.href === undefined ? [] : [item.href]),
    ...(item.owns ?? []),
  ];
  const built = NAV_GROUPS.flatMap((group) => group.items).filter(isBuilt);
  const owner = built.find((item) => item.href === href || (item.owns?.includes(href) ?? false));
  const bases = owner === undefined ? [href] : basesOf(owner);
  const matched = bases.filter(under).map((base) => pathOf(base).length);
  if (matched.length === 0) return false;
  const longest = Math.max(...matched);
  // A page that has its own item (the sales VAT register under /invoices) belongs to that item alone.
  return !built.some(
    (item) =>
      item !== owner && basesOf(item).some((base) => pathOf(base).length > longest && under(base)),
  );
}

/** The labels of a hub's tabs listed in its `owns` (after visibleGroups, the tabs the person may open). */
const tabLabels = (item: NavItem): string[] =>
  ALL_NAV_TABS.filter(
    (tab) => tab.entry === item.id && (item.owns?.includes(tab.href) ?? false),
  ).map((tab) => tab.label);

/** Filter already-authorized, built navigation by group, destination or hub tab name. A tab match returns its hub. */
export function searchNavGroups(groups: readonly NavGroup[], query: string): readonly NavGroup[] {
  const term = query.trim().toLowerCase();
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          isBuilt(item) &&
          (group.label.toLowerCase().includes(term) ||
            item.label.toLowerCase().includes(term) ||
            tabLabels(item).some((label) => label.toLowerCase().includes(term))),
      ),
    }))
    .filter((group) => group.items.length > 0);
}
