import { NotificationsBell } from '@/app/(app)/notifications-bell';
import { Button } from '@/components/ui/button';

import { accountLabel } from './account-label';
import styles from './header.module.css';
import { GlobalSearch } from './global-search/global-search';
import { InstallPrompt } from './install-prompt';
import { MenuButton } from './shell-state';
import { Tooltip } from '@/components/ui/tooltip';

/** Workspace banner with navigation search and the current account. */
export function Header({ roles, name }: { roles: readonly string[]; name: string | null }) {
  // The name tells apart two people who hold the same role.
  const accountText = name === null ? accountLabel(roles) : `${name} · ${accountLabel(roles)}`;
  return (
    <header className={styles.header}>
      <div className={styles.lead}>
        <MenuButton />
        <Tooltip content={accountText}>
          <p className={styles.roles}>{accountText}</p>
        </Tooltip>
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
