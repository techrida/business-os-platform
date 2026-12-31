'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { ownsPortalPath } from '@/lib/nav/owns';

import styles from './portal-tabs.module.css';

export interface PortalTab {
  label: string;
  href: string;
  owns: readonly string[];
}

/**
 * A row of tabs under a page head; the tab whose `owns` covers the current path is marked. Takes
 * plain arrays only: a Client Component cannot receive a function from the server.
 */
export function PortalTabs({
  label,
  tabs,
}: {
  label: string;
  tabs: readonly PortalTab[];
}): React.JSX.Element {
  const pathname = usePathname();
  return (
    <nav aria-label={label} className={styles.tabs}>
      {tabs.map((tab) => {
        const active = ownsPortalPath(tab.owns, pathname);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            prefetch={false}
            className={`${styles.tab}${active ? ` ${styles.active}` : ''}`}
            aria-current={active ? 'page' : undefined}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
