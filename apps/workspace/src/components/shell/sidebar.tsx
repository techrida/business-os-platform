import { Avatar } from '@/components/ui/avatar';
import { visibleGroups } from '@/lib/nav';
import { visibleSettingsGroups } from '@/lib/settings-nav';

import { Brand, type BrandProps } from './brand';
import { ProfileDialog } from './profile-dialog';
import { ShellNav, ShellNavSearch } from './shell-nav';
import { CollapseToggle, DrawerCloseButton } from './shell-state';
import styles from './sidebar.module.css';

export interface SidebarUser {
  name: string;
  detail: string;
  /**
   * The person's `app.users.id` (a guid): the initials colour and the owner of their picture. Without it the
   * card shows only and does not open the profile.
   */
  id?: string | null | undefined;
  /** Their current picture; null or absent shows initials. */
  imageDocumentId?: string | null | undefined;
}

/**
 * Expanded navigation on desktop, a rail on tablet and a drawer on mobile. `permissions` are the person's
 * effective grants (`getPermissions`): a gated item shows only when they hold its permission, and Settings
 * only when at least one settings section opens for them.
 */
export function Sidebar({
  user,
  permissions,
  counts = {},
  brand = {},
}: {
  user: SidebarUser;
  permissions: readonly string[];
  counts?: Readonly<Record<string, number>>;
  /** The company's name and logo address (R6Q20); absent or empty shows the product name. */
  brand?: Pick<BrandProps, 'name' | 'logoSrc'>;
}) {
  const held = new Set(permissions);
  const can = (permission: string) => held.has(permission);
  const avatarName = user.name.split(',')[0] ?? user.name;
  const imageDocumentId = user.imageDocumentId ?? null;
  const userText = (
    <span className={styles.userText}>
      <span className={styles.userName}>{user.name}</span>
      <span className={styles.userDetail}>{user.detail}</span>
    </span>
  );
  return (
    <div id="app-sidebar" className={styles.sidebar}>
      <div className={styles.top}>
        <Brand name={brand.name} logoSrc={brand.logoSrc} />
        <CollapseToggle />
        <DrawerCloseButton />
      </div>
      <ShellNavSearch className={styles.drawerSearch} />
      <ShellNav
        groups={visibleGroups(visibleSettingsGroups(can).length > 0, can)}
        counts={counts}
      />
      <div className={styles.footer}>
        {user.id ? (
          <ProfileDialog
            userId={user.id}
            name={avatarName}
            imageDocumentId={imageDocumentId}
            className={`${styles.userCard} ${styles.userCardButton}`}
          >
            {userText}
          </ProfileDialog>
        ) : (
          <div className={styles.userCard}>
            <Avatar name={avatarName} imageDocumentId={imageDocumentId} />
            {userText}
          </div>
        )}
        <a
          className={styles.sourceLink}
          href="https://github.com/techrida/business-os-platform"
          target="_blank"
          rel="noopener noreferrer"
        >
          Source code (AGPL-3.0)
        </a>
      </div>
    </div>
  );
}
