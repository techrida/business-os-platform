import type { Permission } from '@bos/contracts';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';

import { PortalFooter } from '@/components/portal/portal-footer';
import { SessionWatch } from '@/components/portal/session-watch';
import { TopBar } from '@/components/portal/top-bar';
import { TutorialSidebar } from '@/components/tutorial/tutorial-sidebar';
import { getBranding, logoSrc } from '@/lib/api-branding';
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

  return (
    <div className={styles.shell}>
      <SessionWatch />
      <TopBar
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
      <div className={styles.contentRow}>
        <div className={styles.content}>{children}</div>
        <Suspense fallback={null}>
          <TutorialSidebar app="portal" />
        </Suspense>
      </div>
      <PortalFooter />
    </div>
  );
}
