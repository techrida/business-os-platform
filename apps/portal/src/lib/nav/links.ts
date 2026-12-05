import { COMMERCIAL_PORTAL_LINKS } from './commercial';
import { CORE_PORTAL_LINKS } from './core';
import type { PortalNavLink } from './types';

export const PORTAL_LINKS: readonly PortalNavLink[] = [
  ...CORE_PORTAL_LINKS,
  ...COMMERCIAL_PORTAL_LINKS,
];

/** The ready links this person may see, in bar order. */
export function visiblePortalLinks(who: {
  isAdmin: boolean;
  can: (permission: string) => boolean;
}): readonly PortalNavLink[] {
  return PORTAL_LINKS.filter(
    (link) =>
      link.ready &&
      (link.adminOnly !== true || who.isAdmin) &&
      (link.permission === undefined || who.can(link.permission)),
  ).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
