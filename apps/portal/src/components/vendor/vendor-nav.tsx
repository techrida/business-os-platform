'use client';

import type { VendorPortalCapability } from '@bos/contracts';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import styles from './vendor.module.css';

interface Area {
  label: string;
  href: string;
  /** Home owns `/vendor` only; the others own everything under them. */
  exact: boolean;
  /** Pages that write (RFQ answers, bank change): a read-only vendor does not see them. */
  fullOnly?: boolean;
  /** Other path bases the link is highlighted for (Account owns the bank-account and onboarding pages). */
  also?: readonly string[];
}

const AREAS: readonly Area[] = [
  { label: 'Home', href: '/vendor', exact: true },
  { label: 'RFQs', href: '/vendor/rfqs', exact: false, fullOnly: true },
  { label: 'Purchase orders', href: '/vendor/purchase-orders', exact: false },
  { label: 'Bills', href: '/vendor/bills', exact: false },
  { label: 'Deliveries', href: '/vendor/deliveries', exact: false, fullOnly: true },
  {
    label: 'Account',
    href: '/vendor/account',
    exact: false,
    fullOnly: true,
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
 * The vendor links in the top bar, by what the vendor may do. A vendor who can only onboard sees
 * Home and nothing that would answer 403; a read-only one sees the same minus the
 * full-only areas; a blocked one sees no links. A Client Component
 * only to know the current path, for the highlight and `aria-current`.
 */
export function VendorNav({ capability }: { capability: VendorPortalCapability }) {
  const pathname = usePathname();
  if (capability === 'none') return null;
  const areas =
    capability === 'onboarding_only'
      ? AREAS.slice(0, 1)
      : AREAS.filter((area) => capability === 'full' || !area.fullOnly);
  return (
    <nav className={styles.nav} aria-label="Vendor portal">
      {areas.map((area) => {
        const active = ownsVendorArea(area, pathname);
        return (
          <Link
            key={area.href}
            href={area.href}
            className={`${styles.link}${active ? ` ${styles.active}` : ''}`}
            aria-current={active ? 'page' : undefined}
          >
            {area.label}
          </Link>
        );
      })}
    </nav>
  );
}
