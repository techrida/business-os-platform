import type { BrandProps } from '@/components/shell/brand';
import { ProfileDialog } from '@/components/profile/profile-dialog';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { PORTAL_LABEL, VENDOR_PORTAL_LABEL } from '@/lib/brand';
import type { PortalAccount } from '@/lib/portal-account';

import { SidebarNavLink, type SidebarLink } from './nav-link';
import { DrawerCloseButton } from './shell-state';
import { SidebarBrand } from './sidebar-brand';
import styles from './sidebar.module.css';

/**
 * The portal's collapsible navigation sidebar, shared by the customer and vendor portals. The
 * top brand block collapses to the rail; the account card opens the person's profile, and sign
 * out posts (so a crawler or prefetch cannot trigger it).
 */
export function PortalSidebar({
  kind,
  links,
  brand = {},
  account,
}: {
  kind: 'customer' | 'vendor';
  /** The ready links this person may see, in order. */
  links: readonly SidebarLink[];
  /** The company's name and logo address (R6Q20); absent or empty shows the product name. */
  brand?: Pick<BrandProps, 'name' | 'logoSrc'>;
  /** The signed-in person; absent when it could not be read. */
  account?: PortalAccount | null | undefined;
}) {
  const label = kind === 'vendor' ? VENDOR_PORTAL_LABEL : PORTAL_LABEL;
  return (
    <div id="app-sidebar" className={styles.sidebar}>
      <div className={styles.top}>
        <SidebarBrand name={brand.name} logoSrc={brand.logoSrc} />
        <DrawerCloseButton />
      </div>
      <nav id="app-navigation" aria-label={label} className={styles.nav}>
        <ul className={styles.items}>
          {links.map((link) => (
            <li key={link.href}>
              <SidebarNavLink link={link} />
            </li>
          ))}
        </ul>
      </nav>
      <div className={styles.footer}>
        {account ? <AccountButton account={account} /> : null}
        <form noValidate method="post" action="/auth/logout" className={styles.signOutForm}>
          <Button type="submit" variant="secondary" size="small" className={styles.signOutButton}>
            <Icon name="log-out" size={16} className={styles.signOutIcon} />
            <span className={styles.signOutLabel}>Sign out</span>
          </Button>
        </form>
      </div>
    </div>
  );
}

function AccountButton({ account }: { account: PortalAccount }) {
  const name = <span className={styles.accountName}>{account.name}</span>;
  if (account.id === null) {
    return (
      <div className={styles.account}>
        <Avatar name={account.name} imageDocumentId={account.imageDocumentId} />
        {name}
      </div>
    );
  }
  return (
    <ProfileDialog
      userId={account.id}
      name={account.name}
      imageDocumentId={account.imageDocumentId}
      canSetPicture={account.canSetPicture}
      className={`${styles.account} ${styles.accountButton}`}
    >
      {name}
    </ProfileDialog>
  );
}
