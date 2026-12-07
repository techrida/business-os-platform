import type { VendorPortalCapability } from '@bos/contracts';

import { ProfileDialog } from '@/components/profile/profile-dialog';
import { Brand, type BrandProps } from '@/components/shell/brand';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { VendorNav } from '@/components/vendor/vendor-nav';
import { PORTAL_LABEL } from '@/lib/brand';
import { visiblePortalLinks } from '@/lib/nav/links';
import type { PortalNavLink } from '@/lib/nav/types';
import type { PortalAccount } from '@/lib/portal-account';

import styles from './top-bar.module.css';
import { InstallPrompt } from './install-prompt';
import { TopBarNav } from './top-bar-nav';

/** Shown beside the name on the vendor side, so a vendor knows which portal this is. */
const VENDOR_PORTAL_LABEL = 'Vendor portal';

/**
 * The portal banner shows the brand, caller-specific navigation, the caller's account button (their own profile)
 * and a POST sign-out form. Customers keep quotation, invoice and payment links; vendor links follow live capability.
 */
export function TopBar({
  kind = 'customer',
  capability = 'none',
  links = visiblePortalLinks({ isAdmin: false, can: () => false }),
  brand = {},
  account,
}: {
  kind?: 'customer' | 'vendor';
  capability?: VendorPortalCapability;
  /** The customer bar's links; the layout passes them. Default: what every customer user sees. */
  links?: readonly Pick<PortalNavLink, 'label' | 'href' | 'owns'>[];
  /** The company's name and logo address (R6Q20); absent or empty shows the product name. */
  brand?: Pick<BrandProps, 'name' | 'logoSrc'>;
  /** The signed-in person; absent when it could not be read. */
  account?: PortalAccount | null | undefined;
}) {
  return (
    <header className={styles.bar}>
      <div className={styles.brand}>
        <Brand name={brand.name} logoSrc={brand.logoSrc} />
        <span className={styles.label}>
          {kind === 'vendor' ? VENDOR_PORTAL_LABEL : PORTAL_LABEL}
        </span>
      </div>
      {kind === 'vendor' ? <VendorNav capability={capability} /> : <TopBarNav links={links} />}
      <div className={styles.end}>
        <InstallPrompt />
        {account ? <AccountButton account={account} /> : null}
        {/* POST, not a link: signing out changes state, so a crawler or prefetch must not trigger it. */}
        <form noValidate method="post" action="/auth/logout">
          <Button type="submit" variant="secondary" size="small">
            Sign out
          </Button>
        </form>
      </div>
    </header>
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
