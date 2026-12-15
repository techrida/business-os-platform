import { NotificationsBell } from '@/app/(app)/notifications-bell';

import { BreadcrumbSlot } from './breadcrumb-slot';
import styles from './header.module.css';
import { GlobalSearch } from './global-search/global-search';
import { InstallPrompt } from './install-prompt';
import { SignOutForm } from './sign-out-form';
import { MenuButton } from './shell-state';

/** Workspace banner with the active breadcrumb and navigation search. */
export function Header() {
  return (
    <header className={styles.header} data-shell-header>
      <div className={styles.lead}>
        <MenuButton />
        <BreadcrumbSlot />
      </div>
      <div className={styles.tools}>
        <GlobalSearch className={styles.search} />
        <NotificationsBell />
        <div className={styles.who}>
          <InstallPrompt />
          <SignOutForm />
        </div>
      </div>
    </header>
  );
}
