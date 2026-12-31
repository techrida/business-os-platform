import type { VendorPortalCapability } from '@bos/contracts';

import type { SidebarLink } from '@/components/shell/nav-link';
import type { IconName } from '@/components/ui/icon';

interface Area {
  label: string;
  href: string;
  icon: IconName;
  /** Home owns `/vendor` only; the others own everything under them. */
  exact: boolean;
  /** Pages that write (RFQ answers, bank change): a read-only vendor does not see them. */
  fullOnly?: boolean;
  /** Other path bases the link is highlighted for (Account owns the bank-account and onboarding pages). */
  also?: readonly string[];
}

export const VENDOR_AREAS: readonly Area[] = [
  { label: 'Home', href: '/vendor', icon: 'home', exact: true },
  { label: 'RFQs', href: '/vendor/rfqs', icon: 'file-text', exact: false, fullOnly: true },
  { label: 'Purchase orders', href: '/vendor/purchase-orders', icon: 'briefcase', exact: false },
  { label: 'Bills', href: '/vendor/bills', icon: 'receipt', exact: false },
  { label: 'Deliveries', href: '/vendor/deliveries', icon: 'repeat', exact: false, fullOnly: true },
  {
    label: 'Account',
    href: '/vendor/account',
    icon: 'building',
    exact: false,
    also: ['/vendor/bank-account', '/vendor/onboarding'],
  },
];

/** True when `pathname` is the area's page or one under it (`/vendor/bills` owns `/vendor/bills/abc`), or under one of its `also` bases. */
export function ownsVendorArea(
  area: Pick<Area, 'href' | 'exact' | 'also'>,
  pathname: string,
): boolean {
  const base = area.exact
    ? pathname === area.href
    : pathname === area.href || pathname.startsWith(`${area.href}/`);
  return base || (area.also ?? []).some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * The vendor sidebar links, by what the vendor may do. A vendor who can only onboard sees Home and
 * nothing that would answer 403; a read-only one sees the same minus the full-only areas; a
 * blocked one sees no links.
 */
export function visibleVendorLinks(capability: VendorPortalCapability): readonly SidebarLink[] {
  if (capability === 'none') return [];
  const areas =
    capability === 'onboarding_only'
      ? VENDOR_AREAS.slice(0, 1)
      : VENDOR_AREAS.filter((area) => capability === 'full' || !area.fullOnly);
  return areas.map((area) => ({
    label: area.label,
    href: area.href,
    icon: area.icon,
    owns: [area.href, ...(area.also ?? [])],
    ...(area.exact ? { exact: true } : {}),
  }));
}
