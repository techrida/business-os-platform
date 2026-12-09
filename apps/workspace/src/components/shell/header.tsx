import { NotificationsBell } from '@/app/(app)/notifications-bell';
import { Button } from '@/components/ui/button';

import { BreadcrumbSlot } from './breadcrumb-slot';
import styles from './header.module.css';
import { GlobalSearch } from './global-search/global-search';
import { InstallPrompt } from './install-prompt';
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
          {/* POST, not a link: signing out changes state, so a crawler or prefetch must not trigger it. */}
          <form noValidate method="post" action="/auth/logout">
            <Button type="submit" variant="secondary" size="small">
              Sign out
            </Button>
          </form>
        </div>
      </div>
    </header>
  );
}
