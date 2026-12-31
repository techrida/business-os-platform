import { InstallPrompt } from '@/components/portal/install-prompt';

import { MenuButton } from './shell-state';
import styles from './portal-header.module.css';

/** The portal's slim top bar: the mobile menu button, the portal context label and the install offer. */
export function PortalHeader({ label }: { label: string }) {
  return (
    <header className={styles.header} data-shell-header>
      <div className={styles.lead}>
        <MenuButton />
        <span className={styles.label}>{label}</span>
      </div>
      <div className={styles.tools}>
        <InstallPrompt />
      </div>
    </header>
  );
}
