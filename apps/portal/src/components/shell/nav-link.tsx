'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { Icon, type IconName } from '@/components/ui/icon';
import { Tooltip } from '@/components/ui/tooltip';
import { ownsPortalPath } from '@/lib/nav/owns';

import styles from './sidebar.module.css';
import { useShellControls } from './shell-state';

export interface SidebarLink {
  label: string;
  href: string;
  icon: IconName;
  /** Path bases the link is highlighted for. */
  owns: readonly string[];
  /** True when only the exact `owns` paths highlight the link (the vendor Home link). */
  exact?: boolean;
}

/** True when `pathname` belongs to the link: its exact paths or anything under them. */
export function ownsSidebarLink(
  link: Pick<SidebarLink, 'owns' | 'exact'>,
  pathname: string,
): boolean {
  if (link.exact) return link.owns.includes(pathname);
  return ownsPortalPath(link.owns, pathname);
}

/**
 * A built sidebar item. It is a client component only to know the current path (for the
 * highlight and `aria-current`) and to close the drawer after a tap.
 */
export function SidebarNavLink({ link }: { link: SidebarLink }) {
  const pathname = usePathname();
  const { closeDrawer } = useShellControls();
  const active = ownsSidebarLink(link, pathname);
  return (
    <Tooltip content={link.label}>
      <Link
        href={link.href}
        className={`${styles.item} ${styles.link}${active ? ` ${styles.active}` : ''}`}
        aria-current={active ? 'page' : undefined}
        onClick={closeDrawer}
      >
        <Icon name={link.icon} size={18} className={styles.icon} />
        <span className={styles.label}>{link.label}</span>
      </Link>
    </Tooltip>
  );
}
