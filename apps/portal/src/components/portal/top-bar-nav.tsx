'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import type { PortalNavLink } from '@/lib/nav/types';

import styles from './top-bar.module.css';

/** True when `pathname` is the area's page or one under it (`/invoices` owns `/invoices/abc`). */
export function ownsPortalPath(owns: readonly string[], pathname: string): boolean {
  return owns.some((base) =>
    base === '/' ? pathname === '/' : pathname === base || pathname.startsWith(`${base}/`),
  );
}

/** Client component only to know the current path, for the highlight and `aria-current`. */
export function TopBarNav({
  links,
}: {
  links: readonly Pick<PortalNavLink, 'label' | 'href' | 'owns'>[];
}) {
  const pathname = usePathname();
  return (
    <nav className={styles.nav} aria-label="Customer portal">
      {links.map((link) => {
        const active = ownsPortalPath(link.owns, pathname);
        return (
          <Link
            key={link.href}
            href={link.href}
            className={`${styles.link}${active ? ` ${styles.active}` : ''}`}
            aria-current={active ? 'page' : undefined}
          >
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
