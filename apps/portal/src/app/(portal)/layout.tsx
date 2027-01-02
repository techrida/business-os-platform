import type { Permission } from '@bos/contracts';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';

import { ActivityProvider } from '@/components/activity-provider';
import { SessionWatch } from '@/components/portal/session-watch';
import { PortalHeader } from '@/components/shell/portal-header';
import { PortalSidebar } from '@/components/shell/sidebar';
import { ShellFrame, ShellMain } from '@/components/shell/shell-state';
import { TutorialSidebar } from '@/components/tutorial/tutorial-sidebar';
import { getBranding, logoSrc } from '@/lib/api-branding';
import { PORTAL_LABEL } from '@/lib/brand';
import { getEnv } from '@/lib/env';
import { visiblePortalLinks } from '@/lib/nav/links';
import { getAccount } from '@/lib/portal-account';
import { portalGrantCheck } from '@/lib/portal-grants';
import { REQUESTED_PATH_HEADER } from '@/lib/requested-path';
import { getSession, signInPath } from '@/lib/session';

import styles from './layout.module.css';

/**
 * Signed-in customer pages. getSession() returns a session only for a customer or vendor user with
 * a party (session.ts enforces it on every read). Anything but a customer session goes to the
 * vendor screens, whose layout refuses anything but a vendor, so neither kind sees the other's
 * pages. Without a session, the visitor signs in and comes back to the page they asked for, which
 * the proxy hands this layout because a server layout cannot see the URL.
 */
export default async function PortalLayout({ children }: { children: ReactNode }) {
  const session = await getSession();
  if (!session) redirect(signInPath((await headers()).get(REQUESTED_PATH_HEADER)));
  if (session.orgKind !== 'customer') redirect('/vendor');

  // Independent reads, so none waits for another; none throws (null when unreadable).
  const [branding, account, check] = await Promise.all([
    getBranding(session),
    getAccount(session),
    portalGrantCheck(session),
  ]);

  let activityEnabled = false;
  try {
    const diagMode = getEnv().DIAG_ACTIVITY_MODE;
    activityEnabled = diagMode === 'structured' || diagMode === 'synthetic';
  } catch {
    activityEnabled = false;
  }

  return (
    <ShellFrame>
      <SessionWatch />
      <Suspense fallback={null}>
        {activityEnabled ? <ActivityProvider enabled={activityEnabled} surface="portal" /> : null}
      </Suspense>
      <PortalSidebar
        kind="customer"
        /* Users needs the role (the user actions still check it) and, when /v1/me sends them, the live grant. */
        links={visiblePortalLinks({
          isAdmin:
            session.roles.includes('customer_admin') &&
            (check === null || check('portal.users.manage')),
          // The link registry types its keys as strings (links.ts); each one is a permission key.
          can: check === null ? () => false : (permission) => check(permission as Permission),
        })}
        brand={{ name: branding?.displayName ?? null, logoSrc: logoSrc(branding) }}
        account={account}
      />
      <ShellMain>
        <PortalHeader label={PORTAL_LABEL} />
        <div className={styles.contentRow}>
          <div className={styles.content}>{children}</div>
          <Suspense fallback={null}>
            <TutorialSidebar app="portal" />
          </Suspense>
        </div>
      </ShellMain>
    </ShellFrame>
  );
}
